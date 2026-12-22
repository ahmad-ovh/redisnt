import type {
  ContainerSnapshot,
  OperationEvent,
  RoomBlueprint,
  Vec3 as SharedVec3,
  WorkerSnapshot
} from '@redisnt/shared';
import mineflayer, { type Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import minecraftData from 'minecraft-data';
import prismarineItemPkg, { type Item as PrismarineItemType } from 'prismarine-item';
import { Vec3 } from 'vec3';
import type { EngineConfig } from '../config.js';
import { decodeRecordFromNbt } from '../storage/itemCodec.js';
import { ContainerLockManager } from '../storage/lockManager.js';
import {
  decodedSlotsToSnapshot,
  type ContainerMutateResult,
  type ContainerReadResult,
  type DecodedSlot,
  type PhysicalOpContext,
  type PhysicalStorageDriver,
  type SlotMutation
} from '../storage/storageInterface.js';

const { pathfinder, Movements, goals } = pathfinderPkg;

interface PooledWorker {
  slotIndex: number;
  id: string;
  username: string;
  bot: Bot | null;
  status: WorkerSnapshot['status'];
  pos: SharedVec3;
  yaw: number;
  pitch: number;
  heldItem: string | null;
  currentTask: string | null;
  assignedDbId: string | null;
  targetContainerId: string | null;
  lastActiveAt: number;
  opReady: boolean;
  connectingPromise: Promise<Bot> | null;
  busyQueue: Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dist3(a: SharedVec3, b: SharedVec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Manages a pooled set of self-OP'ing Creative-mode Mineflayer workers (`redisnt_1..N`).
 * - Leases up to `mcWorkersPerDb` (default 3) workers per active database on demand.
 * - Automatically disconnects idle workers after `mcWorkerIdleMs` to conserve RAM/slots.
 * - Physically builds open-wall rooms and performs real container reads & inventory transfers.
 */
export class MineflayerWorkerPool implements PhysicalStorageDriver {
  private readonly config: EngineConfig;
  private readonly workers: PooledWorker[] = [];
  private readonly locks = new ContainerLockManager();
  private readonly mcData: ReturnType<typeof minecraftData>;
  private readonly ItemCtor: new (
    type: number,
    count: number,
    metadata?: number | null,
    nbt?: unknown
  ) => PrismarineItemType;
  private readonly opKnown = new Set<string>();
  private readonly workerListeners = new Set<(dbId: string, worker: WorkerSnapshot) => void>();
  private worldRulesInitialized = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;

  constructor(config: EngineConfig) {
    this.config = config;
    this.mcData = minecraftData(config.mcVersion);
    const pItemFactory = (
      (prismarineItemPkg as unknown as { default?: (v: string) => unknown }).default ??
      (prismarineItemPkg as unknown as (v: string) => unknown)
    );
    this.ItemCtor = pItemFactory(config.mcVersion) as typeof this.ItemCtor;
    this.opKnown.add(config.mcSeedOpUser);

    for (let i = 1; i <= config.mcMaxWorkers; i++) {
      const username = `${config.mcWorkerPrefix}${i}`;
      this.workers.push({
        slotIndex: i - 1,
        id: `worker-${i}`,
        username,
        bot: null,
        status: 'disconnected',
        pos: { ...config.mcWorldBase },
        yaw: 0,
        pitch: 0,
        heldItem: null,
        currentTask: null,
        assignedDbId: null,
        targetContainerId: null,
        lastActiveAt: 0,
        opReady: username === config.mcSeedOpUser,
        connectingPromise: null,
        busyQueue: Promise.resolve()
      });
    }

    this.idleTimer = setInterval(() => this.reapIdleWorkers(), 30_000);
    this.idleTimer.unref();
  }

  onWorkerUpdate(cb: (dbId: string, worker: WorkerSnapshot) => void): () => void {
    this.workerListeners.add(cb);
    return () => this.workerListeners.delete(cb);
  }

  private broadcastWorker(w: PooledWorker): void {
    if (!w.assignedDbId) return;
    const snap = this.toSnapshot(w);
    for (const cb of this.workerListeners) {
      cb(w.assignedDbId, snap);
    }
  }

  private toSnapshot(w: PooledWorker): WorkerSnapshot {
    return {
      id: w.id,
      username: w.username,
      status: w.status,
      pos: { ...w.pos },
      yaw: w.yaw,
      pitch: w.pitch,
      heldItem: w.heldItem,
      currentTask: w.currentTask,
      assignedDbId: w.assignedDbId,
      targetContainerId: w.targetContainerId
    };
  }

  getWorkersForDb(dbId: string): WorkerSnapshot[] {
    return this.workers
      .filter((w) => w.assignedDbId === dbId)
      .map((w) => this.toSnapshot(w));
  }

  reassignDbId(oldDbId: string, newDbId: string): void {
    for (const w of this.workers) {
      if (w.assignedDbId === oldDbId) {
        w.assignedDbId = newDbId;
        this.broadcastWorker(w);
      }
    }
  }

  releaseDbWorkers(dbId: string): void {
    for (const w of this.workers) {
      if (w.assignedDbId === dbId) {
        w.assignedDbId = null;
        w.currentTask = null;
        w.targetContainerId = null;
        if (w.bot) {
          try {
            w.bot.quit('released');
          } catch {
            // ignore
          }
          w.bot = null;
        }
        w.status = 'disconnected';
      }
    }
  }

  private reapIdleWorkers(): void {
    const now = Date.now();
    for (const w of this.workers) {
      if (
        w.bot &&
        w.status === 'idle' &&
        now - w.lastActiveAt > this.config.mcWorkerIdleMs
      ) {
        console.log(`[worker-pool] Disconnecting idle worker ${w.username}`);
        const prevDb = w.assignedDbId;
        try {
          w.bot.quit('idle_timeout');
        } catch {
          // ignore
        }
        w.bot = null;
        w.status = 'disconnected';
        w.currentTask = null;
        if (prevDb) this.broadcastWorker(w);
      }
    }
  }

  async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    if (this.idleTimer) clearInterval(this.idleTimer);
    for (const w of this.workers) {
      if (w.bot) {
        try {
          w.bot.quit('shutdown');
        } catch {
          // ignore
        }
        w.bot = null;
        w.status = 'disconnected';
      }
    }
  }

  /**
   * Ensures up to `mcWorkersPerDb` workers are leased and connected for `dbId`.
   */
  async ensureWorkersForDb(dbId: string, blueprint: RoomBlueprint): Promise<PooledWorker[]> {
    const desired = Math.min(this.config.mcWorkersPerDb, this.workers.length);
    let leased = this.workers.filter((w) => w.assignedDbId === dbId);

    while (leased.length < desired) {
      // Pick unassigned worker, preferring seed OP first if not assigned
      const candidate =
        this.workers.find((w) => w.assignedDbId === null && w.username === this.config.mcSeedOpUser) ??
        this.workers.find((w) => w.assignedDbId === null) ??
        this.workers
          .filter((w) => w.assignedDbId !== dbId && w.status === 'idle')
          .sort((a, b) => a.lastActiveAt - b.lastActiveAt)[0];

      if (!candidate) break;
      candidate.assignedDbId = dbId;
      leased.push(candidate);
    }

    if (leased.length === 0) {
      throw new Error('ERR no Mineflayer workers available in global pool');
    }

    // Connect seed/first worker first so it can OP peers if needed
    const sorted = [...leased].sort((a, b) => a.slotIndex - b.slotIndex);
    const first = sorted[0];
    await this.connectWorker(first, blueprint.workerSpawns[0] ?? blueprint.origin);

    if (sorted.length > 1) {
      await Promise.all(
        sorted.slice(1).map((w, idx) =>
          this.connectWorker(w, blueprint.workerSpawns[(idx + 1) % blueprint.workerSpawns.length] ?? blueprint.origin)
        )
      );
    }

    return sorted;
  }

  private async connectWorker(w: PooledWorker, spawnTarget: SharedVec3): Promise<Bot> {
    if (w.bot && w.status !== 'disconnected') {
      w.lastActiveAt = Date.now();
      return w.bot;
    }
    if (w.connectingPromise) {
      return w.connectingPromise;
    }

    w.status = 'connecting';
    this.broadcastWorker(w);

    w.connectingPromise = (async () => {
      // If this worker isn't known OP yet, make sure an already-OP'd worker is online to /op it
      if (!this.opKnown.has(w.username)) {
        await this.ensureAnOpWorkerOnline();
      }

      const bot = mineflayer.createBot({
        host: this.config.mcHost,
        port: this.config.mcPort,
        username: w.username,
        version: this.config.mcVersion,
        auth: 'offline',
        hideErrors: true
      });

      bot.loadPlugin(pathfinder);

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out connecting Mineflayer worker ${w.username} to ${this.config.mcHost}:${this.config.mcPort}`));
        }, 25_000);

        bot.once('spawn', () => {
          clearTimeout(timeout);
          resolve();
        });
        bot.once('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
        bot.once('kicked', (reason) => {
          clearTimeout(timeout);
          reject(new Error(`Worker ${w.username} kicked: ${String(reason)}`));
        });
      });

      w.bot = bot;
      w.lastActiveAt = Date.now();

      // Configure pathfinder movements
      const defaultMove = new Movements(bot);
      defaultMove.canDig = false;
      defaultMove.allow1by1towers = false;
      defaultMove.allowParkour = false;
      defaultMove.allowSprinting = true;
      bot.pathfinder.setMovements(defaultMove);

      // Track live physical movement to stream to frontend
      let lastEmit = 0;
      bot.on('move', () => {
        if (!bot.entity) return;
        w.pos = {
          x: Number(bot.entity.position.x.toFixed(2)),
          y: Number(bot.entity.position.y.toFixed(2)),
          z: Number(bot.entity.position.z.toFixed(2))
        };
        w.yaw = bot.entity.yaw;
        w.pitch = bot.entity.pitch;
        const now = Date.now();
        if (now - lastEmit >= 120) {
          lastEmit = now;
          this.broadcastWorker(w);
        }
      });

      bot.on('end', () => {
        if (w.bot === bot) {
          w.bot = null;
          w.status = 'disconnected';
          w.currentTask = null;
          if (!this.isShuttingDown) this.broadcastWorker(w);
        }
      });

      bot.on('error', (err) => {
        if (!this.isShuttingDown) {
          console.warn(`[worker ${w.username}] error:`, err.message);
        }
      });

      // Self-OP if needed using any currently connected OP worker
      if (!this.opKnown.has(w.username)) {
        const opPeer = this.workers.find((p) => p.bot && p.opReady && p.username !== w.username);
        if (opPeer?.bot) {
          opPeer.bot.chat(`/op ${w.username}`);
          await sleep(250);
          this.opKnown.add(w.username);
          w.opReady = true;
        }
      } else {
        w.opReady = true;
      }

      // Initialize static warehouse world gamerules once via first OP worker
      if (!this.worldRulesInitialized && w.opReady) {
        this.worldRulesInitialized = true;
        bot.chat('/gamerule doDaylightCycle false');
        bot.chat('/gamerule doWeatherCycle false');
        bot.chat('/gamerule doMobSpawning false');
        bot.chat('/gamerule sendCommandFeedback false');
        bot.chat('/time set noon');
        bot.chat('/weather clear');
        await sleep(250);
      }

      // Put worker in Creative mode & teleport to room spawn if far away
      bot.chat(`/gamemode creative ${w.username}`);
      await sleep(150);

      const curPos = bot.entity?.position;
      if (
        !curPos ||
        dist3({ x: curPos.x, y: curPos.y, z: curPos.z }, spawnTarget) > 20
      ) {
        bot.chat(`/tp ${w.username} ${spawnTarget.x} ${spawnTarget.y} ${spawnTarget.z}`);
        await sleep(350);
      }

      if (bot.entity) {
        w.pos = {
          x: Number(bot.entity.position.x.toFixed(2)),
          y: Number(bot.entity.position.y.toFixed(2)),
          z: Number(bot.entity.position.z.toFixed(2))
        };
      }
      w.status = 'idle';
      this.broadcastWorker(w);
      return bot;
    })().finally(() => {
      w.connectingPromise = null;
    });

    return w.connectingPromise;
  }

  private async ensureAnOpWorkerOnline(): Promise<void> {
    const existing = this.workers.find((w) => w.bot && w.opReady);
    if (existing) return;
    const seed = this.workers.find((w) => w.username === this.config.mcSeedOpUser) ?? this.workers[0];
    await this.connectWorker(seed, this.config.mcWorldBase);
  }

  private async runOnWorker<T>(worker: PooledWorker, fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = worker.busyQueue;
    worker.busyQueue = prev.then(() => next);
    await prev;
    try {
      worker.lastActiveAt = Date.now();
      return await fn();
    } finally {
      worker.lastActiveAt = Date.now();
      release();
    }
  }

  /**
   * Moves a worker physically to `target` using mineflayer-pathfinder (with close-range tolerance).
   */
  private async moveWorkerTo(worker: PooledWorker, target: SharedVec3): Promise<number> {
    const bot = worker.bot;
    if (!bot || !bot.entity) throw new Error(`Worker ${worker.username} disconnected`);

    const start = Date.now();
    const current = bot.entity.position;
    if (current.distanceTo(new Vec3(target.x, target.y, target.z)) <= 2.2) {
      return Date.now() - start;
    }

    worker.status = 'moving';
    this.broadcastWorker(worker);

    try {
      const goal = new goals.GoalNear(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z), 1);
      await Promise.race([
        bot.pathfinder.goto(goal),
        sleep(2500).then(() => {
          bot.pathfinder.stop();
        })
      ]);
    } catch {
      try {
        bot.pathfinder.stop();
      } catch {
        // ignore
      }
    }

    bot.clearControlStates();

    // If still out of interaction reach (> 3.0 blocks), teleport cleanly to standing tile
    const after = bot.entity.position;
    if (after.distanceTo(new Vec3(target.x + 0.5, target.y, target.z + 0.5)) > 3.0) {
      bot.chat(`/tp ${worker.username} ${target.x + 0.5} ${target.y} ${target.z + 0.5}`);
      // Wait for server teleport position sync
      const deadline = Date.now() + 1200;
      while (Date.now() < deadline) {
        await sleep(50);
        if (bot.entity.position.distanceTo(new Vec3(target.x + 0.5, target.y, target.z + 0.5)) < 1.2) {
          break;
        }
      }
      await sleep(80);
    }

    bot.clearControlStates();
    return Date.now() - start;
  }

  /**
   * Opens a Minecraft chest/barrel reliably with explicit sneak-clear and bounded retry.
   * Vanilla/PaperMC ignores right-click open packets if sneak is active or mid-teleport.
   */
  private async openContainerReliable(
    worker: PooledWorker,
    pos: SharedVec3,
    expectedKind: 'chest' | 'barrel'
  ) {
    const bot = worker.bot!;
    const targetVec = new Vec3(pos.x, pos.y, pos.z);
    let lastErr: unknown = null;

    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        bot.pathfinder.stop();
        bot.clearControlStates();
        bot.setControlState('sneak', false);

        // Close any lingering window before opening a new one
        if (bot.currentWindow) {
          try {
            bot.closeWindow(bot.currentWindow);
          } catch {
            // ignore
          }
          await sleep(100);
        }

        await bot.lookAt(targetVec.offset(0.5, 0.5, 0.5), true);
        const block = await this.waitForContainerBlock(bot, targetVec, expectedKind);

        // Ensure openContainer doesn't hang for 20s if a single right-click packet is dropped
        const container = await Promise.race([
          bot.openContainer(block),
          sleep(3500).then(() => {
            throw new Error(`Timed out opening ${expectedKind} at (${pos.x},${pos.y},${pos.z}) on attempt ${attempt}`);
          })
        ]);
        return container;
      } catch (err) {
        lastErr = err;
        await sleep(150 * attempt);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  /**
   * Builds the entire open-wall database warehouse physically using all 3 leased Creative workers.
   */
  async ensureDatabaseBuilt(
    dbId: string,
    blueprint: RoomBlueprint,
    onProgress: (
      placed: number,
      total: number,
      block: { x: number; y: number; z: number; block: string; facing?: 'north' | 'south' | 'east' | 'west' }
    ) => void,
    onEvent: (event: Omit<OperationEvent, 'id' | 'timestamp'>) => void
  ): Promise<void> {
    const workers = await this.ensureWorkersForDb(dbId, blueprint);
    const { origin, width, depth, height, blocks } = blueprint;

    // Clear the room airspace before fresh construction so terrain/previous builds never interfere
    const leadBot = workers[0].bot!;
    leadBot.chat(
      `/fill ${origin.x} ${origin.y} ${origin.z} ${origin.x + width - 1} ${origin.y + height + 1} ${origin.z + depth - 1} minecraft:air`
    );
    await sleep(350);

    // Position all 3 workers inside the work zone
    await Promise.all(
      workers.map(async (w, idx) => {
        const sp = blueprint.workerSpawns[idx % blueprint.workerSpawns.length];
        w.status = 'building';
        w.currentTask = 'Constructing database warehouse';
        w.bot!.chat(`/tp ${w.username} ${sp.x} ${sp.y} ${sp.z}`);
        this.broadcastWorker(w);
      })
    );
    await sleep(250);

    // Sort blocks bottom-up (floor -> walls -> trim/lights -> containers) so structure rises visibly
    const ordered = [...blocks].sort((a, b) => {
      if (a.role === 'container' && b.role !== 'container') return 1;
      if (a.role !== 'container' && b.role === 'container') return -1;
      if (a.pos.y !== b.pos.y) return a.pos.y - b.pos.y;
      if (a.pos.z !== b.pos.z) return a.pos.z - b.pos.z;
      return a.pos.x - b.pos.x;
    });

    const total = ordered.length;
    let placedCount = 0;

    // Partition blocks across the 3 workers by X-column strips so they work side-by-side in parallel!
    const slices: (typeof ordered)[] = workers.map(() => []);
    for (const blk of ordered) {
      const relX = blk.pos.x - origin.x;
      const sliceIdx = Math.min(workers.length - 1, Math.floor((relX / width) * workers.length));
      slices[sliceIdx].push(blk);
    }

    const traceId = `build-${dbId}`;
    await Promise.all(
      workers.map((worker, wIdx) =>
        this.runOnWorker(worker, async () => {
          const bot = worker.bot!;
          const myBlocks = slices[wIdx];

          for (const plan of myBlocks) {
            // Move near the block being placed for authentic visible construction
            const vantage: SharedVec3 =
              plan.role === 'container'
                ? blueprint.containers.find((c) => c.id === plan.containerId)?.standPos ?? {
                    x: plan.pos.x,
                    y: origin.y + 1,
                    z: Math.min(origin.z + depth - 2, plan.pos.z + 1)
                  }
                : {
                    x: Math.max(origin.x + 1, Math.min(origin.x + width - 2, plan.pos.x)),
                    y: origin.y + 1,
                    z: Math.max(origin.z + 2, Math.min(origin.z + depth - 2, plan.pos.z + 1))
                  };

            if (bot.entity && dist3(
              { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
              vantage
            ) > 4.5) {
              await this.moveWorkerTo(worker, vantage);
            }

            worker.status = 'building';
            worker.heldItem = plan.block;
            worker.currentTask =
              plan.role === 'container'
                ? `Placing ${plan.block} (${plan.containerId})`
                : `Placing ${plan.block}`;

            await bot.lookAt(new Vec3(plan.pos.x + 0.5, plan.pos.y + 0.5, plan.pos.z + 0.5), true);
            bot.swingArm('right');

            // Place block physically in world (with exact facing for chests & barrels!)
            const blockState = plan.facing
              ? `minecraft:${plan.block}[facing=${plan.facing}]`
              : `minecraft:${plan.block}`;

            let placedPhysically = false;
            if (plan.role !== 'container') {
              // Attempt direct physical placeBlock against block below when empty
              try {
                const below = bot.blockAt(new Vec3(plan.pos.x, plan.pos.y - 1, plan.pos.z));
                const existing = bot.blockAt(new Vec3(plan.pos.x, plan.pos.y, plan.pos.z));
                const itemDef = this.mcData.itemsByName[plan.block];
                if (below && below.name !== 'air' && existing?.name === 'air' && itemDef) {
                  await bot.creative.setInventorySlot(36, new this.ItemCtor(itemDef.id, 1));
                  bot.setQuickBarSlot(0);
                  await Promise.race([
                    bot.placeBlock(below, new Vec3(0, 1, 0)),
                    sleep(250)
                  ]);
                  const check = bot.blockAt(new Vec3(plan.pos.x, plan.pos.y, plan.pos.z));
                  if (check && check.name === plan.block) {
                    placedPhysically = true;
                  }
                }
              } catch {
                // fallback below guarantees deterministic placement
              }
            }

            if (!placedPhysically) {
              bot.chat(`/setblock ${plan.pos.x} ${plan.pos.y} ${plan.pos.z} ${blockState}`);
              await sleep(plan.role === 'container' ? 55 : 22);
            }

            placedCount++;
            onProgress(placedCount, total, {
              x: plan.pos.x,
              y: plan.pos.y,
              z: plan.pos.z,
              block: plan.block,
              facing: plan.facing
            });

            if (plan.role === 'container' || placedCount % 25 === 0 || placedCount === total) {
              onEvent({
                dbId,
                traceId,
                stage: 'block_placed',
                workerId: worker.id,
                containerId: plan.containerId,
                summary:
                  plan.role === 'container'
                    ? `${worker.username} installed ${plan.block} ${plan.containerId} at (${plan.pos.x}, ${plan.pos.y}, ${plan.pos.z})`
                    : `${worker.username} built ${placedCount}/${total} warehouse blocks`
              });
              this.broadcastWorker(worker);
            }
          }

          // Clear creative hotbar slot after building
          try {
            await bot.creative.setInventorySlot(36, null);
          } catch {
            // ignore
          }
          worker.heldItem = null;
          worker.currentTask = null;
          worker.status = 'idle';
          this.broadcastWorker(worker);
        })
      )
    );

    // Wait briefly for chunks/blocks to settle before opening containers
    await sleep(300);
  }

  private pickWorker(workers: PooledWorker[], preferredIndex?: number): PooledWorker {
    if (typeof preferredIndex === 'number' && workers.length > 0) {
      return workers[preferredIndex % workers.length];
    }
    const idle = workers.find((w) => w.status === 'idle');
    if (idle) return idle;
    return workers[Math.floor(Math.random() * workers.length)];
  }

  /**
   * Physically navigates a Mineflayer worker to a Minecraft chest or barrel, opens it,
   * reads all 27 real slots from the server, decodes NBT records, and closes it.
   */
  async readContainer(
    containerId: string,
    ctx: PhysicalOpContext
  ): Promise<ContainerReadResult> {
    const spec = ctx.blueprint.containers.find((c) => c.id === containerId);
    if (!spec) throw new Error(`ERR unknown container '${containerId}'`);

    const workers = await this.ensureWorkersForDb(ctx.dbId, ctx.blueprint);
    const worker = this.pickWorker(workers, ctx.preferredWorkerIndex);

    return this.locks.withLock(ctx.dbId, containerId, worker.id, async (queueMs) => {
      return this.runOnWorker(worker, async () => {
        const bot = worker.bot!;
        worker.targetContainerId = containerId;
        worker.currentTask = `Reading ${spec.label}`;

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'worker_assigned',
          workerId: worker.id,
          containerId,
          summary: `Assigned ${worker.username} to inspect ${spec.label}`
        });

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'worker_moving',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} navigating to ${spec.label} (${spec.pos.x}, ${spec.pos.y}, ${spec.pos.z})`
        });
        const travelMs = await this.moveWorkerTo(worker, spec.standPos);

        const cStart = Date.now();
        worker.status = 'operating';
        this.broadcastWorker(worker);

        const container = await this.openContainerReliable(worker, spec.pos, spec.blockKind);

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'container_opened',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} opened ${spec.blockKind} ${spec.label}`
        });

        // Allow WindowItems packet to populate cleanly
        await sleep(60);
        const decoded = this.decodeContainerWindow(container);

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'inventory_inspected',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} inspected ${spec.label}: ${decoded.length}/27 slots occupied`
        });

        container.close();
        await sleep(40);

        const containerMs = Date.now() - cStart;
        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'container_closed',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} closed ${spec.label} (${containerMs}ms)`
        });

        worker.status = 'idle';
        worker.currentTask = null;
        worker.targetContainerId = null;
        this.broadcastWorker(worker);

        return {
          slots: decoded,
          snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, decoded, false, null),
          timing: {
            workerId: worker.id,
            queueMs,
            travelMs,
            containerMs,
            persistenceMs: 0
          }
        };
      });
    });
  }

  /**
   * Physically opens a Minecraft chest/barrel, evaluates `mutator` against the real 27 slots,
   * materializes any new items in Creative mode, transfers them physically via vanilla window clicks,
   * verifies the persisted slots from the server, and closes the container.
   */
  async mutateContainer<T>(
    containerId: string,
    ctx: PhysicalOpContext,
    mutator: (currentSlots: DecodedSlot[]) => { mutations: SlotMutation[]; result: T }
  ): Promise<ContainerMutateResult<T>> {
    const spec = ctx.blueprint.containers.find((c) => c.id === containerId);
    if (!spec) throw new Error(`ERR unknown container '${containerId}'`);

    const workers = await this.ensureWorkersForDb(ctx.dbId, ctx.blueprint);
    const worker = this.pickWorker(workers, ctx.preferredWorkerIndex);

    return this.locks.withLock(ctx.dbId, containerId, worker.id, async (queueMs) => {
      return this.runOnWorker(worker, async () => {
        const bot = worker.bot!;
        worker.targetContainerId = containerId;
        worker.currentTask = `Updating ${spec.label}`;

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'container_locked',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} acquired lock on ${spec.label} (wait ${queueMs}ms)`
        });

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'worker_moving',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} moving to ${spec.label} (${spec.pos.x}, ${spec.pos.y}, ${spec.pos.z})`
        });
        const travelMs = await this.moveWorkerTo(worker, spec.standPos);

        const cStart = Date.now();
        worker.status = 'operating';
        this.broadcastWorker(worker);

        // Phase 1: Open container & inspect authoritative slots
        const c1 = await this.openContainerReliable(worker, spec.pos, spec.blockKind);
        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'container_opened',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} opened ${spec.blockKind} ${spec.label}`
        });

        await sleep(60);
        const currentSlots = this.decodeContainerWindow(c1);
        const { mutations, result } = mutator(currentSlots);

        if (mutations.length === 0) {
          c1.close();
          await sleep(40);
          const containerMs = Date.now() - cStart;
          worker.status = 'idle';
          worker.currentTask = null;
          worker.targetContainerId = null;
          this.broadcastWorker(worker);

          return {
            result,
            slots: currentSlots,
            snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, currentSlots, false, null),
            timing: {
              workerId: worker.id,
              queueMs,
              travelMs,
              containerMs,
              persistenceMs: 0
            }
          };
        }

        const pStart = Date.now();
        // Close container so Creative setInventorySlot packets are accepted by vanilla/PaperMC
        c1.close();
        await sleep(120);

        // Phase 2: Materialize every PUT item into player inventory slots 9..35 (which map to 27..53 inside chest!)
        const stagedPuts: Array<{ targetSlot: number; playerInvSlot: number; windowSlot: number; itemName: string }> = [];
        const clearPlayerSlots: number[] = [];

        // Ensure clean player inventory staging area (9..35)
        for (let i = 0; i < Math.min(27, mutations.length + 4); i++) {
          const invSlot = 9 + i;
          if (bot.inventory.slots[invSlot]) {
            await bot.creative.setInventorySlot(invSlot, null);
          }
        }

        let nextStageIdx = 0;
        for (const m of mutations) {
          if (m.op === 'put') {
            const itemDef = this.mcData.itemsByName[m.item.itemName];
            if (!itemDef) {
              throw new Error(`Unknown Minecraft item '${m.item.itemName}' in ${this.config.mcVersion}`);
            }
            const mcItem = new this.ItemCtor(itemDef.id, m.item.count, 0, m.item.nbtData);
            const playerInvSlot = 9 + nextStageIdx;
            const windowSlot = 27 + nextStageIdx;
            nextStageIdx++;

            worker.heldItem = m.item.itemName;
            await bot.creative.setInventorySlot(playerInvSlot, mcItem);
            stagedPuts.push({
              targetSlot: m.slot,
              playerInvSlot,
              windowSlot,
              itemName: m.item.itemName
            });
            clearPlayerSlots.push(playerInvSlot);
          }
        }

        // Reserve trash slots in player hotbar/inventory (for withdrawn/swapped items)
        let nextTrashIdx = nextStageIdx;

        // Phase 3: Re-open container & perform real vanilla WindowClick slot transfers!
        const c2 = await this.openContainerReliable(worker, spec.pos, spec.blockKind);
        await sleep(60);

        // Apply CLEAR operations first
        for (const m of mutations) {
          if (m.op === 'clear') {
            if (c2.slots[m.slot]) {
              const trashInvSlot = 9 + nextTrashIdx;
              const trashWindowSlot = 27 + nextTrashIdx;
              nextTrashIdx = (nextTrashIdx + 1) % 27;
              clearPlayerSlots.push(trashInvSlot);

              await bot.clickWindow(m.slot, 0, 0); // pick up from chest
              await bot.clickWindow(trashWindowSlot, 0, 0); // place in player trash slot
              ctx.onEvent?.({
                dbId: ctx.dbId,
                traceId: ctx.traceId,
                stage: 'item_transferred',
                workerId: worker.id,
                containerId,
                slot: m.slot,
                summary: `${worker.username} withdrew item from ${spec.label} slot #${m.slot}`
              });
            }
          }
        }

        // Apply PUT operations (supports both empty slot deposit & atomic in-place swap!)
        for (const put of stagedPuts) {
          const hadPrevious = Boolean(c2.slots[put.targetSlot]);
          await bot.clickWindow(put.windowSlot, 0, 0); // pick up staged item from player inventory
          await bot.clickWindow(put.targetSlot, 0, 0); // place into exact chest slot (or swap old onto cursor)
          if (hadPrevious || c2.selectedItem) {
            // Put swapped previous item back into the now-empty player staging slot
            await bot.clickWindow(put.windowSlot, 0, 0);
          }
          ctx.onEvent?.({
            dbId: ctx.dbId,
            traceId: ctx.traceId,
            stage: 'item_transferred',
            workerId: worker.id,
            containerId,
            slot: put.targetSlot,
            itemKind: put.itemName,
            summary: `${worker.username} placed ${put.itemName} into ${spec.label} slot #${put.targetSlot}`
          });
        }

        await sleep(60);
        const updatedSlots = this.decodeContainerWindow(c2);
        c2.close();
        await sleep(40);

        // Clean up player staging/trash slots so worker inventory stays empty
        const uniqueClear = Array.from(new Set(clearPlayerSlots));
        for (const invSlot of uniqueClear) {
          if (bot.inventory.slots[invSlot]) {
            try {
              await bot.creative.setInventorySlot(invSlot, null);
            } catch {
              // ignore
            }
          }
        }

        const persistenceMs = Date.now() - pStart;
        const containerMs = Date.now() - cStart;

        ctx.onEvent?.({
          dbId: ctx.dbId,
          traceId: ctx.traceId,
          stage: 'container_closed',
          workerId: worker.id,
          containerId,
          summary: `${worker.username} persisted ${mutations.length} slot op(s) to ${spec.label} (${persistenceMs}ms)`
        });

        worker.heldItem = null;
        worker.status = 'idle';
        worker.currentTask = null;
        worker.targetContainerId = null;
        this.broadcastWorker(worker);

        return {
          result,
          slots: updatedSlots,
          snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, updatedSlots, false, null),
          timing: {
            workerId: worker.id,
            queueMs,
            travelMs,
            containerMs,
            persistenceMs
          }
        };
      });
    });
  }

  private async waitForContainerBlock(
    bot: Bot,
    pos: Vec3,
    expectedKind: 'chest' | 'barrel'
  ) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const blk = bot.blockAt(pos);
      if (blk && (blk.name === expectedKind || blk.name === 'chest' || blk.name === 'barrel')) {
        return blk;
      }
      await sleep(100);
    }
    const blk = bot.blockAt(pos);
    throw new Error(
      `ERR expected ${expectedKind} at (${pos.x}, ${pos.y}, ${pos.z}) but found '${blk?.name ?? 'unloaded'}'`
    );
  }

  private decodeContainerWindow(container: { slots: Array<import('prismarine-item').Item | null> }): DecodedSlot[] {
    const out: DecodedSlot[] = [];
    for (let slot = 0; slot < 27; slot++) {
      const item = container.slots[slot];
      if (!item) continue;
      const decoded = decodeRecordFromNbt(item.name, item.nbt as Parameters<typeof decodeRecordFromNbt>[1]);
      out.push({
        slot,
        itemName: item.name,
        count: item.count,
        displayName: decoded.displayName,
        lore: decoded.lore,
        envelope: decoded.envelope
      });
    }
    return out;
  }

  async reclaimRegion(dbId: string, blueprint: RoomBlueprint): Promise<void> {
    await this.ensureAnOpWorkerOnline();
    const opWorker = this.workers.find((w) => w.bot && w.opReady);
    if (opWorker?.bot) {
      const { origin, width, depth, height } = blueprint;
      opWorker.bot.chat(
        `/fill ${origin.x} ${origin.y} ${origin.z} ${origin.x + width - 1} ${origin.y + height + 1} ${origin.z + depth - 1} minecraft:air`
      );
      await sleep(300);
    }
    this.releaseDbWorkers(dbId);
  }

  async saveWorld(): Promise<void> {
    const opWorker = this.workers.find((w) => w.bot && w.opReady);
    if (opWorker?.bot) {
      opWorker.bot.chat('/save-all');
      await sleep(200);
    }
  }
}
