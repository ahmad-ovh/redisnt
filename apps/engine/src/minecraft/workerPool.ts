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
import { CapacityError } from '../server/security.js';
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
  reservedTile: { x: number; z: number } | null;
  idleReturnTimer: NodeJS.Timeout | null;
  lastActiveAt: number;
  opReady: boolean;
  connectingPromise: Promise<Bot> | null;
  busyQueue: Promise<void>;
  /** Container operations assigned but not finished, including ones waiting for a lock. */
  pendingOps: number;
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
        reservedTile: null,
        idleReturnTimer: null,
        lastActiveAt: 0,
        opReady: username === config.mcSeedOpUser,
        connectingPromise: null,
        busyQueue: Promise.resolve(),
        pendingOps: 0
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

  getPoolCapacity(): { busyWorkers: number; maxWorkers: number; availableWorkers: number } {
    const busyWorkers = this.workers.filter((w) => w.assignedDbId !== null).length;
    const maxWorkers = this.workers.length;
    return {
      busyWorkers,
      maxWorkers,
      availableWorkers: Math.max(0, maxWorkers - busyWorkers)
    };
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
        if (w.idleReturnTimer) {
          clearTimeout(w.idleReturnTimer);
          w.idleReturnTimer = null;
        }
        w.assignedDbId = null;
        w.currentTask = null;
        w.targetContainerId = null;
        w.reservedTile = null;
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
      if (w.idleReturnTimer) {
        clearTimeout(w.idleReturnTimer);
        w.idleReturnTimer = null;
      }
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
      // Only claim unassigned workers (never steal workers from another active visitor's database)
      const candidate =
        this.workers.find((w) => w.assignedDbId === null && w.username === this.config.mcSeedOpUser) ??
        this.workers.find((w) => w.assignedDbId === null);

      if (!candidate) break;
      candidate.assignedDbId = dbId;
      leased.push(candidate);
    }

    if (leased.length < desired) {
      // Roll back partial lease if we couldn't secure a full crew for this database
      for (const w of leased) {
        if (w.status === 'disconnected') {
          w.assignedDbId = null;
        }
      }
      throw new CapacityError();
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

      // Track live physical movement at 20 Hz (50ms) for smooth 3D walking animation
      let lastEmit = 0;
      bot.on('move', () => {
        if (!bot.entity) return;
        w.pos = {
          x: Number(bot.entity.position.x.toFixed(3)),
          y: Number(bot.entity.position.y.toFixed(3)),
          z: Number(bot.entity.position.z.toFixed(3))
        };
        w.yaw = bot.entity.yaw;
        w.pitch = bot.entity.pitch;
        const now = Date.now();
        if (now - lastEmit >= 50) {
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

      // Put worker in Creative mode & enable flight before teleporting so bots never fall
      // into empty airspace when entering a brand-new unbuilt warehouse region!
      bot.chat(`/gamemode creative ${w.username}`);
      await sleep(180);

      const curPos = bot.entity?.position;
      if (
        !curPos ||
        dist3({ x: curPos.x, y: curPos.y, z: curPos.z }, spawnTarget) > 16
      ) {
        try {
          bot.creative.startFlying();
        } catch {
          // ignore
        }
        bot.chat(`/tp ${w.username} ${spawnTarget.x} ${spawnTarget.y + 0.5} ${spawnTarget.z}`);
        await sleep(320);
        try {
          // Only drop out of flight if solid floor already exists directly underneath
          const below = bot.blockAt(new Vec3(Math.floor(spawnTarget.x), Math.floor(spawnTarget.y) - 1, Math.floor(spawnTarget.z)));
          if (below && below.name !== 'air' && below.name !== 'cave_air' && below.name !== 'void_air') {
            bot.creative.stopFlying();
          } else {
            bot.creative.startFlying();
          }
        } catch {
          // ignore
        }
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
   * Computes a collision-free waypoint path on the warehouse interior floor using A*
   * while routing around containers and other active Mineflayer workers.
   */
  private planCollisionFreeWaypoints(
    worker: PooledWorker,
    blueprint: RoomBlueprint,
    startPos: SharedVec3,
    goalPos: SharedVec3
  ): Array<{ x: number; z: number }> {
    const { origin, width, depth } = blueprint;
    const minX = origin.x + 1;
    const maxX = origin.x + width - 2;
    const minZ = origin.z + 1;
    const maxZ = origin.z + depth - 2;

    const clampX = (x: number) => Math.max(minX, Math.min(maxX, Math.floor(x)));
    const clampZ = (z: number) => Math.max(minZ, Math.min(maxZ, Math.floor(z)));

    const sx = clampX(startPos.x);
    const sz = clampZ(startPos.z);
    const gx = clampX(goalPos.x);
    const gz = clampZ(goalPos.z);

    if (sx === gx && sz === gz) return [{ x: gx, z: gz }];

    const blocked = new Set<string>();
    for (const c of blueprint.containers) {
      blocked.add(`${c.pos.x},${c.pos.z}`);
    }

    // Soft-avoid tiles occupied or reserved by peer workers in the same room
    const peerPenalty = new Map<string, number>();
    for (const peer of this.workers) {
      if (peer.id === worker.id || peer.assignedDbId !== worker.assignedDbId || !peer.bot?.entity) continue;
      const px = Math.floor(peer.bot.entity.position.x);
      const pz = Math.floor(peer.bot.entity.position.z);
      peerPenalty.set(`${px},${pz}`, 18);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nk = `${px + dx},${pz + dz}`;
        peerPenalty.set(nk, Math.max(peerPenalty.get(nk) ?? 0, 5));
      }
      if (peer.reservedTile) {
        const rk = `${peer.reservedTile.x},${peer.reservedTile.z}`;
        peerPenalty.set(rk, Math.max(peerPenalty.get(rk) ?? 0, 14));
      }
    }

    const key = (x: number, z: number) => `${x},${z}`;
    const startKey = key(sx, sz);
    const goalKey = key(gx, gz);

    const gScore = new Map<string, number>([[startKey, 0]]);
    const fScore = new Map<string, number>([[startKey, Math.abs(gx - sx) + Math.abs(gz - sz)]]);
    const cameFrom = new Map<string, string>();
    const open = new Set<string>([startKey]);
    const closed = new Set<string>();

    const dirs: Array<[number, number, number]> = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1]
    ];

    let found = false;
    while (open.size > 0) {
      let currentKey = '';
      let bestF = Infinity;
      for (const k of open) {
        const f = fScore.get(k) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          currentKey = k;
        }
      }
      if (currentKey === goalKey) {
        found = true;
        break;
      }

      open.delete(currentKey);
      closed.add(currentKey);

      const [cx, cz] = currentKey.split(',').map(Number);
      const curG = gScore.get(currentKey) ?? Infinity;

      for (const [dx, dz, stepCost] of dirs) {
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < minX || nx > maxX || nz < minZ || nz > maxZ) continue;
        const nk = key(nx, nz);
        if (closed.has(nk)) continue;
        if (blocked.has(nk) && nk !== goalKey) continue;

        const extra = nk === goalKey ? 0 : (peerPenalty.get(nk) ?? 0);
        const tentativeG = curG + stepCost + extra;
        if (tentativeG < (gScore.get(nk) ?? Infinity)) {
          cameFrom.set(nk, currentKey);
          gScore.set(nk, tentativeG);
          fScore.set(nk, tentativeG + Math.abs(gx - nx) + Math.abs(gz - nz));
          open.add(nk);
        }
      }
    }

    if (!found) {
      return [{ x: gx, z: gz }];
    }

    // Reconstruct tile path and simplify collinear segments into clean corner waypoints
    const rawPath: Array<{ x: number; z: number }> = [];
    let cur: string | undefined = goalKey;
    while (cur && cur !== startKey) {
      const [x, z] = cur.split(',').map(Number);
      rawPath.push({ x, z });
      cur = cameFrom.get(cur);
    }
    rawPath.reverse();
    if (rawPath.length <= 2) return rawPath;

    const simplified: Array<{ x: number; z: number }> = [];
    let prevX = sx;
    let prevZ = sz;
    for (let i = 0; i < rawPath.length; i++) {
      const pt = rawPath[i];
      const next = rawPath[i + 1];
      if (!next) {
        simplified.push(pt);
        break;
      }
      const d1x = pt.x - prevX;
      const d1z = pt.z - prevZ;
      const d2x = next.x - pt.x;
      const d2z = next.z - pt.z;
      if (d1x !== d2x || d1z !== d2z) {
        simplified.push(pt);
      }
      prevX = pt.x;
      prevZ = pt.z;
    }
    return simplified;
  }

  /**
   * Smoothly glides a Creative-mode worker in flight to `(x, y, z)` without falling
   * or teleporting — used during Stage 1 (floor construction) and vertical recovery.
   */
  private async flyWorkerTo(worker: PooledWorker, target: SharedVec3): Promise<void> {
    const bot = worker.bot;
    if (!bot || !bot.entity) return;

    worker.status = 'moving';
    this.broadcastWorker(worker);

    try {
      bot.creative.startFlying();
      await Promise.race([
        bot.creative.flyTo(new Vec3(target.x, target.y, target.z)),
        sleep(3500)
      ]);
    } catch {
      // ignore interrupted creative flight
    }

    if (bot.entity) {
      worker.pos = {
        x: Number(bot.entity.position.x.toFixed(3)),
        y: Number(bot.entity.position.y.toFixed(3)),
        z: Number(bot.entity.position.z.toFixed(3))
      };
      worker.yaw = bot.entity.yaw;
      this.broadcastWorker(worker);
    }
  }

  /**
   * Walks a worker physically across the warehouse floor from A to B using real
   * Minecraft WASD steering (`forward` + `sprint` + `look`) along our collision-free
   * A* floor waypoints. NEVER teleports inside the room, stays safely inside room bounds,
   * and recovers via Creative flight if ever below floor height.
   */
  private async moveWorkerTo(
    worker: PooledWorker,
    target: SharedVec3,
    blueprint?: RoomBlueprint,
    reachTolerance = 0.65
  ): Promise<number> {
    const bot = worker.bot;
    if (!bot || !bot.entity) throw new Error(`Worker ${worker.username} disconnected`);

    if (worker.idleReturnTimer) {
      clearTimeout(worker.idleReturnTimer);
      worker.idleReturnTimer = null;
    }

    // Clamp target safely inside the solid floor (well clear of the open South rim!)
    const safeTarget: SharedVec3 = blueprint
      ? {
          x: Math.max(blueprint.origin.x + 1, Math.min(blueprint.origin.x + blueprint.width - 2, Math.floor(target.x))),
          y: target.y,
          z: Math.max(blueprint.origin.z + 1, Math.min(blueprint.origin.z + blueprint.depth - 3, Math.floor(target.z)))
        }
      : target;

    const start = Date.now();
    const targetCenter = new Vec3(safeTarget.x + 0.5, safeTarget.y, safeTarget.z + 0.5);
    const flatDist = (a: { x: number; z: number }, b: { x: number; z: number }) =>
      Math.hypot(a.x - b.x, a.z - b.z);

    // Anti-fall recovery: if somehow below floor height, fly smoothly back up onto the floor!
    if (bot.entity.position.y < safeTarget.y - 0.8) {
      await this.flyWorkerTo(worker, {
        x: safeTarget.x + 0.5,
        y: safeTarget.y + 0.4,
        z: safeTarget.z + 0.5
      });
    }

    if (flatDist(bot.entity.position, targetCenter) <= reachTolerance && bot.entity.position.y >= safeTarget.y - 0.5) {
      try {
        bot.creative.stopFlying();
      } catch {
        // ignore
      }
      return Date.now() - start;
    }

    worker.status = 'moving';
    worker.reservedTile = { x: Math.floor(safeTarget.x), z: Math.floor(safeTarget.z) };
    this.broadcastWorker(worker);

    // Ensure bot is grounded on the solid floor before walking
    try {
      const below = bot.blockAt(
        new Vec3(Math.floor(bot.entity.position.x), Math.floor(safeTarget.y) - 1, Math.floor(bot.entity.position.z))
      );
      if (below && below.name !== 'air' && below.name !== 'cave_air' && below.name !== 'void_air') {
        bot.creative.stopFlying();
      }
    } catch {
      // ignore
    }
    try {
      bot.pathfinder.stop();
    } catch {
      // ignore
    }
    bot.clearControlStates();

    const waypoints = blueprint
      ? this.planCollisionFreeWaypoints(
          worker,
          blueprint,
          {
            x: bot.entity.position.x,
            y: bot.entity.position.y,
            z: bot.entity.position.z
          },
          safeTarget
        )
      : [{ x: Math.floor(safeTarget.x), z: Math.floor(safeTarget.z) }];

    const maxWalkDeadline = Date.now() + 12_000;

    try {
      for (let i = 0; i < waypoints.length; i++) {
        const wp = waypoints[i];
        const isFinal = i === waypoints.length - 1;
        const wpTarget = { x: wp.x + 0.5, z: wp.z + 0.5 };
        const tol = isFinal ? reachTolerance : 0.65;
        const wpDeadline = Math.min(maxWalkDeadline, Date.now() + 4500);

        while (Date.now() < wpDeadline && bot.entity) {
          const pos = bot.entity.position;

          // Mid-walk anti-fall guardrail: never let a bot drop off the edge
          if (pos.y < safeTarget.y - 0.8) {
            bot.clearControlStates();
            await this.flyWorkerTo(worker, { x: wpTarget.x, y: safeTarget.y + 0.4, z: wpTarget.z });
            try {
              bot.creative.stopFlying();
            } catch {
              // ignore
            }
            continue;
          }

          let dx = wpTarget.x - pos.x;
          let dz = wpTarget.z - pos.z;
          const dist = Math.hypot(dx, dz);

          if (dist <= tol) break;

          // Real-time soft peer separation ONLY while cruising en route
          if (dist > 1.8) {
            for (const peer of this.workers) {
              if (
                peer.id === worker.id ||
                peer.assignedDbId !== worker.assignedDbId ||
                !peer.bot?.entity
              ) {
                continue;
              }
              const pPos = peer.bot.entity.position;
              const pdx = pos.x - pPos.x;
              const pdz = pos.z - pPos.z;
              const pDist = Math.hypot(pdx, pdz);
              if (pDist > 0.01 && pDist < 1.25) {
                const push = (1.25 - pDist) * 0.75;
                dx += (pdx / pDist) * push;
                dz += (pdz / pDist) * push;
              }
            }
          }

          // Keep steering away from the open South edge
          if (blueprint && pos.z > blueprint.origin.z + blueprint.depth - 2.3 && dz > 0) {
            dz = Math.min(dz, -0.35);
          }

          const desiredYaw = Math.atan2(-dx, -dz);
          await bot.look(desiredYaw, 0, true);

          bot.setControlState('forward', true);
          bot.setControlState('sprint', dist > 1.35);
          bot.setControlState('sneak', false);
          bot.setControlState('jump', pos.y < safeTarget.y - 0.15);

          await sleep(45);
        }
      }
    } finally {
      bot.clearControlStates();
    }

    await sleep(75);

    if (bot.entity) {
      worker.pos = {
        x: Number(bot.entity.position.x.toFixed(3)),
        y: Number(bot.entity.position.y.toFixed(3)),
        z: Number(bot.entity.position.z.toFixed(3))
      };
      worker.yaw = bot.entity.yaw;
      this.broadcastWorker(worker);
    }
    return Date.now() - start;
  }

  /**
   * Schedules a graceful walk back to the worker's open-floor rest bay after finishing
   * a container task so aisles stay clear and workers never block chests.
   */
  private scheduleIdleBayReturn(worker: PooledWorker, blueprint: RoomBlueprint): void {
    if (worker.idleReturnTimer) {
      clearTimeout(worker.idleReturnTimer);
    }
    const dbId = worker.assignedDbId;
    worker.idleReturnTimer = setTimeout(() => {
      worker.idleReturnTimer = null;
      if (!worker.bot || worker.status !== 'idle' || worker.assignedDbId !== dbId) return;
      const bay = blueprint.workerSpawns[worker.slotIndex % blueprint.workerSpawns.length];
      if (!bay) return;
      const dist = dist3(worker.pos, bay);
      if (dist < 1.5) return;

      void this.runOnWorker(worker, async () => {
        if (!worker.bot || worker.status !== 'idle' || worker.assignedDbId !== dbId) return;
        worker.currentTask = 'Returning to floor bay';
        await this.moveWorkerTo(worker, { x: Math.floor(bay.x), y: bay.y, z: Math.floor(bay.z) }, blueprint, 1.2);
        // Face south toward Point X camera cleanly when resting
        try {
          await worker.bot.look(Math.PI, 0, true);
        } catch {
          // ignore
        }
        worker.status = 'idle';
        worker.currentTask = null;
        worker.reservedTile = null;
        this.broadcastWorker(worker);
      }).catch(() => {});
    }, 1400);
    worker.idleReturnTimer.unref();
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

        // If outside comfortable interaction reach (> 3.4 blocks), walk closer physically
        if (bot.entity && bot.entity.position.distanceTo(targetVec.offset(0.5, 0.5, 0.5)) > 3.4) {
          await this.moveWorkerTo(worker, { x: pos.x, y: pos.y, z: pos.z }, undefined, 1.8);
        }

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
    await sleep(300);

    // Enable Creative flight on all 3 workers BEFORE laying the floor so NOBODY falls into thin air!
    await Promise.all(
      workers.map(async (w, idx) => {
        const sp = blueprint.workerSpawns[idx % blueprint.workerSpawns.length];
        w.status = 'building';
        w.currentTask = 'Laying warehouse foundation';
        try {
          w.bot!.creative.startFlying();
        } catch {
          // ignore
        }
        if (!w.bot?.entity || dist3(w.pos, sp) > 12 || w.pos.y < origin.y) {
          w.bot!.chat(`/tp ${w.username} ${sp.x} ${origin.y + 1.6} ${sp.z}`);
        }
        this.broadcastWorker(w);
      })
    );
    await sleep(300);

    // Split construction cleanly into 2 stages:
    // Stage 1: Entire solid floor (y === origin.y) laid while Creative-flying overhead (zero falling!)
    // Stage 2: Touch down on the finished solid floor & physically WALK to build walls + containers!
    const floorBlocks = blocks
      .filter((b) => b.pos.y === origin.y)
      .sort((a, b) => (a.pos.z !== b.pos.z ? a.pos.z - b.pos.z : a.pos.x - b.pos.x));

    const upperBlocks = blocks
      .filter((b) => b.pos.y > origin.y)
      .sort((a, b) => {
        if (a.role === 'container' && b.role !== 'container') return 1;
        if (a.role !== 'container' && b.role === 'container') return -1;
        if (a.pos.y !== b.pos.y) return a.pos.y - b.pos.y;
        if (a.pos.z !== b.pos.z) return a.pos.z - b.pos.z;
        return a.pos.x - b.pos.x;
      });

    const total = floorBlocks.length + upperBlocks.length;
    let placedCount = 0;
    const traceId = `build-${dbId}`;

    const partitionByX = <T extends { pos: SharedVec3 }>(list: T[]): T[][] => {
      const slices: T[][] = workers.map(() => []);
      for (const item of list) {
        const relX = item.pos.x - origin.x;
        const idx = Math.min(workers.length - 1, Math.floor((relX / width) * workers.length));
        slices[idx].push(item);
      }
      return slices;
    };

    const placeOneBlock = async (
      worker: PooledWorker,
      plan: (typeof blocks)[number]
    ) => {
      const bot = worker.bot!;
      worker.status = 'building';
      worker.heldItem = plan.block;
      worker.currentTask =
        plan.role === 'container'
          ? `Installing ${plan.block} (${plan.containerId})`
          : plan.pos.y === origin.y
            ? 'Laying warehouse floor'
            : `Building ${plan.block}`;

      await bot.lookAt(new Vec3(plan.pos.x + 0.5, plan.pos.y + 0.5, plan.pos.z + 0.5), true);
      bot.swingArm('right');

      const blockState = plan.facing
        ? `minecraft:${plan.block}[facing=${plan.facing}]`
        : `minecraft:${plan.block}`;

      bot.chat(`/setblock ${plan.pos.x} ${plan.pos.y} ${plan.pos.z} ${blockState}`);
      await sleep(plan.role === 'container' ? 50 : 20);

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
              ? `${worker.username} installed ${plan.block} ${plan.containerId}`
              : `${worker.username} built ${placedCount}/${total} blocks`
        });
        this.broadcastWorker(worker);
      }
    };

    // --- STAGE 1: Lay entire 15x11 solid floor while smoothly hovering in Creative flight ---
    const floorSlices = partitionByX(floorBlocks);
    await Promise.all(
      workers.map((worker, wIdx) =>
        this.runOnWorker(worker, async () => {
          const bot = worker.bot!;
          try {
            bot.creative.startFlying();
          } catch {
            // ignore
          }
          for (const plan of floorSlices[wIdx]) {
            const hoverTarget: SharedVec3 = {
              x: Math.max(origin.x + 1.5, Math.min(origin.x + width - 1.5, plan.pos.x + 0.5)),
              y: origin.y + 1.6,
              z: Math.max(origin.z + 1.5, Math.min(origin.z + depth - 2.2, plan.pos.z + 0.5))
            };
            if (bot.entity && dist3(
              { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
              hoverTarget
            ) > 4.2) {
              await this.flyWorkerTo(worker, hoverTarget);
            }
            await placeOneBlock(worker, plan);
          }
        })
      )
    );

    // Brief pause for PaperMC to flush solid floor blocks, then land all 3 workers onto the floor!
    await sleep(250);
    await Promise.all(
      workers.map(async (w, idx) => {
        const sp = blueprint.workerSpawns[idx % blueprint.workerSpawns.length];
        await this.flyWorkerTo(w, { x: sp.x, y: origin.y + 1.1, z: sp.z });
        try {
          w.bot?.creative.stopFlying();
        } catch {
          // ignore
        }
      })
    );
    await sleep(180);

    // --- STAGE 2: Walk physically on the solid floor to build 3 walls, lights & 14 containers ---
    const upperSlices = partitionByX(upperBlocks);
    await Promise.all(
      workers.map((worker, wIdx) =>
        this.runOnWorker(worker, async () => {
          const bot = worker.bot!;
          for (const plan of upperSlices[wIdx]) {
            const vantage: SharedVec3 =
              plan.role === 'container'
                ? blueprint.containers.find((c) => c.id === plan.containerId)?.standPos ?? {
                    x: plan.pos.x,
                    y: origin.y + 1,
                    z: Math.min(origin.z + depth - 3, plan.pos.z + 1)
                  }
                : {
                    x: Math.max(origin.x + 1, Math.min(origin.x + width - 2, plan.pos.x)),
                    y: origin.y + 1,
                    z: Math.max(origin.z + 2, Math.min(origin.z + depth - 3, plan.pos.z))
                  };

            if (bot.entity && dist3(
              { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
              vantage
            ) > 4.4) {
              await this.moveWorkerTo(worker, vantage, blueprint, 2.0);
            }
            await placeOneBlock(worker, plan);
          }

          worker.heldItem = null;
          worker.currentTask = null;
          worker.status = 'idle';
          this.broadcastWorker(worker);
          this.scheduleIdleBayReturn(worker, blueprint);
        })
      )
    );

    // Wait briefly for containers to settle before writing meta-0 manifest
    await sleep(250);
  }

  /** Takes the container lock for `worker`, counting the operation as assigned while it waits. */
  private async withAssignedLock<T>(
    worker: PooledWorker,
    dbId: string,
    containerId: string,
    fn: (queueMs: number) => Promise<T>
  ): Promise<T> {
    worker.pendingOps++;
    try {
      return await this.locks.withLock(dbId, containerId, worker.id, fn);
    } finally {
      worker.pendingOps--;
    }
  }

  private pickWorker(workers: PooledWorker[], preferredIndex?: number): PooledWorker {
    if (typeof preferredIndex === 'number' && workers.length > 0) {
      return workers[preferredIndex % workers.length];
    }
    // Count assigned work, not just status: commands sent together are all assigned before
    // the first worker starts moving, and must not pile onto the same one.
    const fewest = Math.min(...workers.map((w) => w.pendingOps));
    const leastBusy = workers.filter((w) => w.pendingOps === fewest);
    return leastBusy.find((w) => w.status === 'idle') ?? leastBusy[0];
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

    return this.withAssignedLock(worker, ctx.dbId, containerId, async (queueMs) => {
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
        const travelMs = await this.moveWorkerTo(worker, spec.standPos, ctx.blueprint, 1.15);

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
        worker.reservedTile = null;
        this.broadcastWorker(worker);
        this.scheduleIdleBayReturn(worker, ctx.blueprint);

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

    return this.withAssignedLock(worker, ctx.dbId, containerId, async (queueMs) => {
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
        const travelMs = await this.moveWorkerTo(worker, spec.standPos, ctx.blueprint, 1.15);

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
        worker.reservedTile = null;
        this.broadcastWorker(worker);
        this.scheduleIdleBayReturn(worker, ctx.blueprint);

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
