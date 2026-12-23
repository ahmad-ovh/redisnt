import type { OperationEvent, RoomBlueprint, Vec3, WorkerSnapshot } from '@redisnt/shared';
import {
  decodeRecordFromNbt,
  encodeRecordToItem,
  type EncodedMinecraftItem,
  type StoredRecordEnvelope
} from '../storage/itemCodec.js';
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

/**
 * In-memory stand-in for `MineflayerWorkerPool` + PaperMC, used by demo mode.
 *
 * It implements the same `PhysicalStorageDriver` contract, so the real `RedisDatabase`,
 * item codec and lock manager run unchanged on top of it. Bots walk with vanilla player
 * physics, and container timings are calibrated against traces from a real server.
 * Must stay browser-safe: no Node built-ins, no Mineflayer.
 */

const TICK_MS = 50;
const EYE_HEIGHT = 1.62;
// Vanilla ground movement: accelerate each tick, then apply block friction.
const WALK_ACCEL = 0.098;
const SPRINT_ACCEL = 0.1274;
const GROUND_FRICTION = 0.546;
const FLY_STEP = 0.5;
const MAX_WALK_TICKS = 240;
const IDLE_RETURN_MS = 1400;

export interface SimulatedWorkerPoolOptions {
  maxWorkers: number;
  workersPerDb: number;
  workerPrefix: string;
  workerIdleMs: number;
  /** Playback speed. 1 = real server pace; Infinity = no waiting (restores and tests). */
  speed: number;
}

/** Contents of one room: `[slot, record]` pairs for every container that holds something. */
export type WorldContents = Record<string, Array<[number, StoredRecordEnvelope]>>;

interface SimWorker {
  slotIndex: number;
  id: string;
  username: string;
  dbId: string;
  status: WorkerSnapshot['status'];
  pos: Vec3;
  vel: { x: number; z: number };
  yaw: number;
  pitch: number;
  heldItem: string | null;
  currentTask: string | null;
  targetContainerId: string | null;
  reservedTile: { x: number; z: number } | null;
  released: boolean;
  busyQueue: Promise<void>;
  pendingOps: number;
  connecting: Promise<void> | null;
  bayTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

type EmitEvent = (event: Omit<OperationEvent, 'id' | 'timestamp'>) => void;

const round3 = (n: number) => Number(n.toFixed(3));
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/**
 * Drift-free scheduler: waits are measured from the previous deadline, so work catches up
 * after a browser throttles timers in a background tab.
 */
class SimClock {
  private next = Date.now();

  constructor(
    private readonly worker: SimWorker,
    private readonly speed: () => number
  ) {}

  async wait(ms: number): Promise<void> {
    this.next += ms / this.speed();
    const delay = this.next - Date.now();
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    if (this.worker.released) throw new Error(`Worker ${this.worker.username} disconnected`);
  }
}

export class SimulatedWorkerPool implements PhysicalStorageDriver {
  readonly backendLabel = 'minecraft_1.20.4_in_browser';

  private readonly opts: SimulatedWorkerPoolOptions;
  private readonly locks = new ContainerLockManager();
  private readonly crews = new Map<string, SimWorker[]>();
  private readonly world = new Map<string, Map<string, Map<number, EncodedMinecraftItem>>>();
  private readonly workerListeners = new Set<(dbId: string, worker: WorkerSnapshot) => void>();

  constructor(opts: Partial<SimulatedWorkerPoolOptions> = {}) {
    this.opts = {
      maxWorkers: 192,
      workersPerDb: 3,
      workerPrefix: 'redisnt_',
      workerIdleMs: 300_000,
      speed: 1,
      ...opts
    };
  }

  // ---------------------------------------------------------------- pool state

  onWorkerUpdate(cb: (dbId: string, worker: WorkerSnapshot) => void): () => void {
    this.workerListeners.add(cb);
    return () => this.workerListeners.delete(cb);
  }

  getWorkersForDb(dbId: string): WorkerSnapshot[] {
    return (this.crews.get(dbId) ?? []).map((w) => this.toSnapshot(w));
  }

  getPoolCapacity(): { busyWorkers: number; maxWorkers: number; availableWorkers: number } {
    const busyWorkers = this.crews.size * this.opts.workersPerDb;
    const { maxWorkers } = this.opts;
    return { busyWorkers, maxWorkers, availableWorkers: Math.max(0, maxWorkers - busyWorkers) };
  }

  releaseDbWorkers(dbId: string): void {
    for (const w of this.crews.get(dbId) ?? []) {
      w.released = true;
      w.status = 'disconnected';
      if (w.bayTimer) clearTimeout(w.bayTimer);
      if (w.idleTimer) clearTimeout(w.idleTimer);
    }
    this.crews.delete(dbId);
  }

  async reclaimRegion(dbId: string): Promise<void> {
    this.world.delete(dbId);
    this.releaseDbWorkers(dbId);
  }

  async saveWorld(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 200 / this.opts.speed));
  }

  exportWorld(dbId: string): WorldContents {
    const out: WorldContents = {};
    for (const [containerId, slots] of this.world.get(dbId) ?? []) {
      const records: Array<[number, StoredRecordEnvelope]> = [];
      for (const [slot, item] of slots) {
        const { envelope } = decodeRecordFromNbt(item.itemName, item.nbtData);
        if (envelope) records.push([slot, envelope]);
      }
      if (records.length > 0) out[containerId] = records;
    }
    return out;
  }

  importWorld(dbId: string, contents: WorldContents): void {
    const room = new Map<string, Map<number, EncodedMinecraftItem>>();
    for (const [containerId, records] of Object.entries(contents)) {
      room.set(containerId, new Map(records.map(([slot, env]) => [slot, encodeRecordToItem(env)])));
    }
    this.world.set(dbId, room);
  }

  /** Runs `fn` without any waiting, then parks the crew in its rest bays. */
  async withoutDelays<T>(dbId: string, blueprint: RoomBlueprint, fn: () => Promise<T>): Promise<T> {
    const previous = this.opts.speed;
    this.opts.speed = Infinity;
    try {
      return await fn();
    } finally {
      this.opts.speed = previous;
      for (const w of this.crews.get(dbId) ?? []) {
        w.pos = { ...this.bayFor(w, blueprint) };
        w.vel = { x: 0, z: 0 };
        w.yaw = Math.PI;
        w.pitch = 0;
      }
    }
  }

  private toSnapshot(w: SimWorker): WorkerSnapshot {
    return {
      id: w.id,
      username: w.username,
      status: w.status,
      pos: { x: round3(w.pos.x), y: round3(w.pos.y), z: round3(w.pos.z) },
      yaw: w.yaw,
      pitch: w.pitch,
      heldItem: w.heldItem,
      currentTask: w.currentTask,
      assignedDbId: w.dbId,
      targetContainerId: w.targetContainerId
    };
  }

  private broadcast(w: SimWorker): void {
    if (w.released) return;
    const snap = this.toSnapshot(w);
    for (const cb of this.workerListeners) cb(w.dbId, snap);
  }

  private bayFor(w: SimWorker, blueprint: RoomBlueprint): Vec3 {
    return blueprint.workerSpawns[w.slotIndex % blueprint.workerSpawns.length];
  }

  // ---------------------------------------------------------------- crew lifecycle

  private async ensureCrew(dbId: string, blueprint: RoomBlueprint): Promise<SimWorker[]> {
    let crew = this.crews.get(dbId);
    if (!crew) {
      crew = Array.from({ length: this.opts.workersPerDb }, (_, i) => this.createWorker(dbId, blueprint, i));
      this.crews.set(dbId, crew);
    }
    // The first bot joins alone (it OPs the others), then the rest join together.
    await this.connect(crew[0], blueprint);
    await Promise.all(crew.slice(1).map((w) => this.connect(w, blueprint)));
    return crew;
  }

  private createWorker(dbId: string, blueprint: RoomBlueprint, index: number): SimWorker {
    const slotIndex = blueprint.regionIndex * this.opts.workersPerDb + index;
    return {
      slotIndex,
      id: `worker-${slotIndex + 1}`,
      username: `${this.opts.workerPrefix}${slotIndex + 1}`,
      dbId,
      status: 'disconnected',
      pos: { ...blueprint.workerSpawns[slotIndex % blueprint.workerSpawns.length] },
      vel: { x: 0, z: 0 },
      yaw: Math.PI,
      pitch: 0,
      heldItem: null,
      currentTask: null,
      targetContainerId: null,
      reservedTile: null,
      released: false,
      busyQueue: Promise.resolve(),
      pendingOps: 0,
      connecting: null,
      bayTimer: null,
      idleTimer: null
    };
  }

  private connect(w: SimWorker, blueprint: RoomBlueprint): Promise<void> {
    if (w.connecting) return w.connecting;
    if (w.status !== 'disconnected') return Promise.resolve();
    w.connecting = (async () => {
      w.status = 'connecting';
      this.broadcast(w);
      await this.clock(w).wait(650 + Math.random() * 250);
      w.pos = { ...this.bayFor(w, blueprint) };
      w.status = 'idle';
      this.broadcast(w);
    })().finally(() => {
      w.connecting = null;
    });
    return w.connecting;
  }

  private clock(w: SimWorker): SimClock {
    return new SimClock(w, () => this.opts.speed);
  }

  private async runOnWorker<T>(w: SimWorker, fn: (clock: SimClock) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = w.busyQueue;
    w.busyQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    if (w.bayTimer) clearTimeout(w.bayTimer);
    if (w.idleTimer) clearTimeout(w.idleTimer);
    try {
      return await fn(this.clock(w));
    } finally {
      release();
      this.scheduleIdleDisconnect(w);
    }
  }

  private scheduleIdleDisconnect(w: SimWorker): void {
    if (w.released || !Number.isFinite(this.opts.speed)) return;
    if (w.idleTimer) clearTimeout(w.idleTimer);
    w.idleTimer = setTimeout(() => {
      if (w.released || w.status !== 'idle') return;
      w.status = 'disconnected';
      w.currentTask = null;
      this.broadcast(w);
    }, this.opts.workerIdleMs);
    unref(w.idleTimer);
  }

  private finishTask(w: SimWorker, blueprint: RoomBlueprint): void {
    if (w.released) return;
    w.heldItem = null;
    w.status = 'idle';
    w.currentTask = null;
    w.targetContainerId = null;
    w.reservedTile = null;
    this.broadcast(w);
    this.scheduleBayReturn(w, blueprint);
  }

  /** Finished bots stroll back to their rest bay so the aisles stay clear. */
  private scheduleBayReturn(w: SimWorker, blueprint: RoomBlueprint): void {
    if (w.bayTimer) clearTimeout(w.bayTimer);
    if (!Number.isFinite(this.opts.speed)) return;
    w.bayTimer = setTimeout(() => {
      w.bayTimer = null;
      const bay = this.bayFor(w, blueprint);
      if (w.released || w.status !== 'idle') return;
      if (Math.hypot(w.pos.x - bay.x, w.pos.z - bay.z) < 1.5) return;
      void this.runOnWorker(w, async (clock) => {
        w.currentTask = 'Returning to floor bay';
        await this.walkTo(w, clock, bay, blueprint, 1.2);
        w.yaw = Math.PI;
        w.pitch = 0;
        w.status = 'idle';
        w.currentTask = null;
        w.reservedTile = null;
        this.broadcast(w);
      }).catch(() => {
        // Room was reset while the bot was walking.
      });
    }, IDLE_RETURN_MS / this.opts.speed);
    unref(w.bayTimer);
  }

  // ---------------------------------------------------------------- movement

  /** Grid A* around containers, with a soft penalty for tiles near other bots. */
  private planPath(
    w: SimWorker,
    blueprint: RoomBlueprint,
    goal: { x: number; z: number }
  ): Array<{ x: number; z: number }> {
    interface PathNode {
      x: number;
      z: number;
      g: number;
      f: number;
      from: PathNode | null;
    }
    const { origin, width, depth } = blueprint;
    const minX = origin.x + 1;
    const maxX = origin.x + width - 2;
    const minZ = origin.z + 1;
    const maxZ = origin.z + depth - 2;
    const key = (x: number, z: number) => `${x},${z}`;
    const neighbours = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    const blocked = new Set(blueprint.containers.map((c) => key(c.pos.x, c.pos.z)));
    const penalty = new Map<string, number>();
    const addPenalty = (x: number, z: number, cost: number) =>
      penalty.set(key(x, z), Math.max(penalty.get(key(x, z)) ?? 0, cost));
    for (const peer of this.crews.get(w.dbId) ?? []) {
      if (peer === w) continue;
      const px = Math.floor(peer.pos.x);
      const pz = Math.floor(peer.pos.z);
      addPenalty(px, pz, 18);
      for (const [dx, dz] of neighbours) addPenalty(px + dx, pz + dz, 5);
      if (peer.reservedTile) addPenalty(peer.reservedTile.x, peer.reservedTile.z, 14);
    }

    const heuristic = (x: number, z: number) => Math.abs(goal.x - x) + Math.abs(goal.z - z);
    const sx = clamp(Math.floor(w.pos.x), minX, maxX);
    const sz = clamp(Math.floor(w.pos.z), minZ, maxZ);
    const open: PathNode[] = [{ x: sx, z: sz, g: 0, f: heuristic(sx, sz), from: null }];
    const closed = new Set<string>();

    while (open.length > 0) {
      let best = 0;
      for (let i = 1; i < open.length; i++) if (open[i].f < open[best].f) best = i;
      const node = open.splice(best, 1)[0];
      if (node.x === goal.x && node.z === goal.z) return cornersOf(node, { x: sx, z: sz });
      if (closed.has(key(node.x, node.z))) continue;
      closed.add(key(node.x, node.z));
      for (const [dx, dz] of neighbours) {
        const x = node.x + dx;
        const z = node.z + dz;
        if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
        if (closed.has(key(x, z)) || blocked.has(key(x, z))) continue;
        const isGoal = x === goal.x && z === goal.z;
        const g = node.g + 1 + (isGoal ? 0 : penalty.get(key(x, z)) ?? 0);
        open.push({ x, z, g, f: g + heuristic(x, z), from: node });
      }
    }
    return [goal];
  }

  /** Walks to `target` and returns the travel time in ms. */
  private async walkTo(
    w: SimWorker,
    clock: SimClock,
    target: Vec3,
    blueprint: RoomBlueprint,
    tolerance: number
  ): Promise<number> {
    const started = Date.now();
    const { origin, width, depth } = blueprint;
    const goal = {
      x: clamp(Math.floor(target.x), origin.x + 1, origin.x + width - 2),
      z: clamp(Math.floor(target.z), origin.z + 1, origin.z + depth - 3)
    };
    w.pos.y = origin.y + 1;
    if (Math.hypot(w.pos.x - goal.x - 0.5, w.pos.z - goal.z - 0.5) <= tolerance) {
      return Date.now() - started;
    }

    w.status = 'moving';
    w.reservedTile = goal;
    w.pitch = 0;
    this.broadcast(w);

    const path = this.planPath(w, blueprint, goal);
    const peers = (this.crews.get(w.dbId) ?? []).filter((p) => p !== w);
    let ticks = 0;
    for (let i = 0; i < path.length; i++) {
      const wp = { x: path[i].x + 0.5, z: path[i].z + 0.5 };
      const reach = i === path.length - 1 ? tolerance : 0.65;
      while (ticks++ < MAX_WALK_TICKS) {
        let dx = wp.x - w.pos.x;
        let dz = wp.z - w.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= reach) break;
        if (dist > 1.8) {
          // Sidestep other bots while cruising.
          for (const peer of peers) {
            const px = w.pos.x - peer.pos.x;
            const pz = w.pos.z - peer.pos.z;
            const gap = Math.hypot(px, pz);
            if (gap > 0.01 && gap < 1.25) {
              dx += (px / gap) * (1.25 - gap) * 0.75;
              dz += (pz / gap) * (1.25 - gap) * 0.75;
            }
          }
        }
        const heading = Math.hypot(dx, dz) || 1;
        const accel = dist > 1.35 ? SPRINT_ACCEL : WALK_ACCEL;
        w.vel.x += (dx / heading) * accel;
        w.vel.z += (dz / heading) * accel;
        w.pos.x = clamp(w.pos.x + w.vel.x, origin.x + 1.3, origin.x + width - 1.3);
        w.pos.z = clamp(w.pos.z + w.vel.z, origin.z + 1.3, origin.z + depth - 1.3);
        w.vel.x *= GROUND_FRICTION;
        w.vel.z *= GROUND_FRICTION;
        w.yaw = Math.atan2(-dx, -dz);
        this.broadcast(w);
        await clock.wait(TICK_MS);
      }
    }
    w.vel = { x: 0, z: 0 };
    await clock.wait(75);
    this.broadcast(w);
    return Date.now() - started;
  }

  private async flyTo(w: SimWorker, clock: SimClock, target: Vec3): Promise<void> {
    w.status = 'moving';
    for (;;) {
      const dx = target.x - w.pos.x;
      const dy = target.y - w.pos.y;
      const dz = target.z - w.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= FLY_STEP) break;
      w.pos.x += (dx / dist) * FLY_STEP;
      w.pos.y += (dy / dist) * FLY_STEP;
      w.pos.z += (dz / dist) * FLY_STEP;
      if (Math.hypot(dx, dz) > 0.2) w.yaw = Math.atan2(-dx, -dz);
      this.broadcast(w);
      await clock.wait(TICK_MS);
    }
    w.pos = { ...target };
    this.broadcast(w);
  }

  private lookAt(w: SimWorker, block: Vec3): void {
    const dx = block.x + 0.5 - w.pos.x;
    const dy = block.y + 0.5 - (w.pos.y + EYE_HEIGHT);
    const dz = block.z + 0.5 - w.pos.z;
    w.yaw = Math.atan2(-dx, -dz);
    w.pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }

  // ---------------------------------------------------------------- construction

  async ensureDatabaseBuilt(
    dbId: string,
    blueprint: RoomBlueprint,
    onProgress: Parameters<PhysicalStorageDriver['ensureDatabaseBuilt']>[2],
    onEvent: EmitEvent
  ): Promise<void> {
    const crew = await this.ensureCrew(dbId, blueprint);
    this.world.set(dbId, new Map());
    const { origin, width, depth, blocks } = blueprint;
    type Plan = (typeof blocks)[number];

    for (const w of crew) {
      w.status = 'building';
      w.currentTask = 'Laying warehouse foundation';
      w.pos.y = origin.y + 1.6;
      this.broadcast(w);
    }
    await this.clock(crew[0]).wait(600);

    const byPosition = (a: Plan, b: Plan) =>
      a.pos.y - b.pos.y || a.pos.z - b.pos.z || a.pos.x - b.pos.x;
    const floor = blocks.filter((b) => b.pos.y === origin.y).sort(byPosition);
    const upper = blocks
      .filter((b) => b.pos.y > origin.y)
      .sort(
        (a, b) => Number(a.role === 'container') - Number(b.role === 'container') || byPosition(a, b)
      );

    const total = floor.length + upper.length;
    const traceId = `build-${dbId}`;
    let placed = 0;

    // Each bot works its own third of the room.
    const sliceFor = (list: Plan[], index: number) =>
      list.filter((b) => {
        const third = Math.floor(((b.pos.x - origin.x) / width) * crew.length);
        return Math.min(crew.length - 1, third) === index;
      });

    const place = async (w: SimWorker, clock: SimClock, plan: Plan) => {
      const isContainer = plan.role === 'container';
      w.status = 'building';
      w.heldItem = plan.block;
      w.currentTask = isContainer
        ? `Installing ${plan.block} (${plan.containerId})`
        : plan.pos.y === origin.y
          ? 'Laying warehouse floor'
          : `Building ${plan.block}`;
      this.lookAt(w, plan.pos);
      await clock.wait(isContainer ? 150 : 115);

      placed++;
      onProgress(placed, total, { ...plan.pos, block: plan.block, facing: plan.facing });
      if (isContainer || placed % 25 === 0 || placed === total) {
        onEvent({
          dbId,
          traceId,
          stage: 'block_placed',
          workerId: w.id,
          containerId: plan.containerId,
          summary: isContainer
            ? `${w.username} installed ${plan.block} ${plan.containerId}`
            : `${w.username} built ${placed}/${total} blocks`
        });
        this.broadcast(w);
      }
    };

    // Stage 1: lay the floor while hovering, then land.
    await Promise.all(
      crew.map((w, i) =>
        this.runOnWorker(w, async (clock) => {
          for (const plan of sliceFor(floor, i)) {
            const hover: Vec3 = {
              x: clamp(plan.pos.x + 0.5, origin.x + 1.5, origin.x + width - 1.5),
              y: origin.y + 1.6,
              z: clamp(plan.pos.z + 0.5, origin.z + 1.5, origin.z + depth - 2.2)
            };
            if (Math.hypot(w.pos.x - hover.x, w.pos.z - hover.z) > 4.2) await this.flyTo(w, clock, hover);
            await place(w, clock, plan);
          }
          const bay = this.bayFor(w, blueprint);
          await clock.wait(250);
          await this.flyTo(w, clock, { x: bay.x, y: origin.y + 1, z: bay.z });
          await clock.wait(180);
        })
      )
    );

    // Stage 2: walk the finished floor to raise the walls and install containers.
    await Promise.all(
      crew.map((w, i) =>
        this.runOnWorker(w, async (clock) => {
          for (const plan of sliceFor(upper, i)) {
            const spec = blueprint.containers.find((c) => c.id === plan.containerId);
            const vantage: Vec3 = spec?.standPos ?? {
              x: clamp(plan.pos.x, origin.x + 1, origin.x + width - 2),
              y: origin.y + 1,
              z: clamp(plan.pos.z, origin.z + 2, origin.z + depth - 3)
            };
            if (Math.hypot(w.pos.x - vantage.x, w.pos.z - vantage.z) > 4.4) {
              await this.walkTo(w, clock, vantage, blueprint, 2);
            }
            await place(w, clock, plan);
          }
          this.finishTask(w, blueprint);
        })
      )
    );
    await this.clock(crew[0]).wait(250);
  }

  // ---------------------------------------------------------------- container access

  private readSlots(dbId: string, containerId: string): DecodedSlot[] {
    const slots = this.world.get(dbId)?.get(containerId);
    if (!slots) return [];
    return [...slots]
      .sort(([a], [b]) => a - b)
      .map(([slot, item]) => ({
        slot,
        itemName: item.itemName,
        count: item.count,
        ...decodeRecordFromNbt(item.itemName, item.nbtData)
      }));
  }

  /** Picks a bot, takes the container lock, walks over and opens the lid, then runs `fn`. */
  private async withContainer<T>(
    containerId: string,
    ctx: PhysicalOpContext,
    task: 'read' | 'write',
    fn: (io: {
      w: SimWorker;
      clock: SimClock;
      label: string;
      openedAt: number;
      emit: (stage: OperationEvent['stage'], summary: string, extra?: Partial<OperationEvent>) => void;
      timing: { workerId: string; queueMs: number; travelMs: number };
    }) => Promise<T>
  ): Promise<T> {
    const { blueprint } = ctx;
    const spec = blueprint.containers.find((c) => c.id === containerId);
    if (!spec) throw new Error(`ERR unknown container '${containerId}'`);
    const crew = await this.ensureCrew(ctx.dbId, blueprint);
    const fewest = Math.min(...crew.map((c) => c.pendingOps));
    const leastBusy = crew.filter((c) => c.pendingOps === fewest);
    const w =
      typeof ctx.preferredWorkerIndex === 'number'
        ? crew[ctx.preferredWorkerIndex % crew.length]
        : leastBusy.find((c) => c.status === 'idle') ?? leastBusy[0];

    w.pendingOps++;
    const operation = this.locks.withLock(ctx.dbId, containerId, w.id, (queueMs) =>
      this.runOnWorker(w, async (clock) => {
        const { label } = spec;
        const at = `(${spec.pos.x}, ${spec.pos.y}, ${spec.pos.z})`;
        const emit = (stage: OperationEvent['stage'], summary: string, extra?: Partial<OperationEvent>) =>
          ctx.onEvent?.({
            dbId: ctx.dbId,
            traceId: ctx.traceId,
            stage,
            workerId: w.id,
            containerId,
            summary,
            ...extra
          });

        w.targetContainerId = containerId;
        if (task === 'read') {
          w.currentTask = `Reading ${label}`;
          emit('worker_assigned', `Assigned ${w.username} to inspect ${label}`);
          emit('worker_moving', `${w.username} navigating to ${label} ${at}`);
        } else {
          w.currentTask = `Updating ${label}`;
          emit('container_locked', `${w.username} acquired lock on ${label} (wait ${queueMs}ms)`);
          emit('worker_moving', `${w.username} moving to ${label} ${at}`);
        }
        try {
          const travelMs = await this.walkTo(w, clock, spec.standPos, blueprint, 1.15);
          const openedAt = Date.now();
          this.lookAt(w, spec.pos);
          w.status = 'operating';
          this.broadcast(w);
          await clock.wait(4);
          emit('container_opened', `${w.username} opened ${spec.blockKind} ${label}`);
          return await fn({ w, clock, label, openedAt, emit, timing: { workerId: w.id, queueMs, travelMs } });
        } finally {
          this.finishTask(w, blueprint);
        }
      })
    );
    return operation.finally(() => {
      w.pendingOps--;
    });
  }

  async readContainer(containerId: string, ctx: PhysicalOpContext): Promise<ContainerReadResult> {
    return this.withContainer(containerId, ctx, 'read', async ({ w, clock, label, openedAt, emit, timing }) => {
      await clock.wait(62 + Math.random() * 14);
      const slots = this.readSlots(ctx.dbId, containerId);
      emit('inventory_inspected', `${w.username} inspected ${label}: ${slots.length}/27 slots occupied`);
      await clock.wait(43);
      const containerMs = Date.now() - openedAt;
      emit('container_closed', `${w.username} closed ${label} (${containerMs}ms)`);
      return {
        slots,
        snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, slots, false, null),
        timing: { ...timing, containerMs, persistenceMs: 0 }
      };
    });
  }

  async mutateContainer<T>(
    containerId: string,
    ctx: PhysicalOpContext,
    mutator: (currentSlots: DecodedSlot[]) => { mutations: SlotMutation[]; result: T }
  ): Promise<ContainerMutateResult<T>> {
    return this.withContainer(containerId, ctx, 'write', async ({ w, clock, label, openedAt, emit, timing }) => {
      await clock.wait(62);
      const { mutations, result } = mutator(this.readSlots(ctx.dbId, containerId));
      const finish = (persistenceMs: number): ContainerMutateResult<T> => {
        const slots = this.readSlots(ctx.dbId, containerId);
        return {
          result,
          slots,
          snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, slots, false, null),
          timing: { ...timing, containerMs: Date.now() - openedAt, persistenceMs }
        };
      };

      if (mutations.length === 0) {
        await clock.wait(40);
        emit('container_closed', `${w.username} closed ${label} (${Date.now() - openedAt}ms)`);
        return finish(0);
      }

      // Like the real bots: close, materialize new items in the inventory, reopen, transfer.
      const persistStart = Date.now();
      const puts = mutations.filter((m) => m.op === 'put');
      await clock.wait(120 + puts.length * 22 + Math.random() * 20);
      if (puts.length > 0) {
        w.heldItem = puts[0].item.itemName;
        this.broadcast(w);
      }
      await clock.wait(62);

      const chest = this.chestFor(ctx.dbId, containerId);
      for (const m of mutations) {
        if (m.op === 'clear') {
          if (!chest.delete(m.slot)) continue;
          emit('item_transferred', `${w.username} withdrew item from ${label} slot #${m.slot}`, { slot: m.slot });
          await clock.wait(8);
          continue;
        }
        chest.set(m.slot, m.item);
        emit('item_transferred', `${w.username} placed ${m.item.itemName} into ${label} slot #${m.slot}`, {
          slot: m.slot,
          itemKind: m.item.itemName
        });
        await clock.wait(8);
      }

      await clock.wait(100 + Math.random() * 20);
      const persistenceMs = Date.now() - persistStart;
      emit(
        'container_closed',
        `${w.username} persisted ${mutations.length} slot op(s) to ${label} (${persistenceMs}ms)`
      );
      return finish(persistenceMs);
    });
  }

  private chestFor(dbId: string, containerId: string): Map<number, EncodedMinecraftItem> {
    let room = this.world.get(dbId);
    if (!room) this.world.set(dbId, (room = new Map()));
    let chest = room.get(containerId);
    if (!chest) room.set(containerId, (chest = new Map()));
    return chest;
  }
}

/** Turns a linked A* result into its corner points, dropping tiles on straight runs. */
function cornersOf(
  end: { x: number; z: number; from: unknown },
  start: { x: number; z: number }
): Array<{ x: number; z: number }> {
  const tiles: Array<{ x: number; z: number }> = [];
  type Linked = { x: number; z: number; from: Linked | null };
  for (let n: Linked | null = end as Linked; n?.from; n = n.from) tiles.unshift({ x: n.x, z: n.z });
  return tiles.filter((tile, i) => {
    const next = tiles[i + 1];
    if (!next) return true;
    const prev = tiles[i - 1] ?? start;
    return tile.x - prev.x !== next.x - tile.x || tile.z - prev.z !== next.z - tile.z;
  });
}

/** Node timers keep the process alive; browser timers are plain numbers with no `unref`. */
function unref(timer: unknown): void {
  (timer as { unref?: () => void }).unref?.();
}
