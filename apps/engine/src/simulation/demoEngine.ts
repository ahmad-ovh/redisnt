import {
  buildRoomBlueprint,
  type CapacitySnapshot,
  type ContainerSnapshot,
  type ServerToClientMessage
} from '@redisnt/shared';
import { RedisDatabase } from '../redis/databaseInstance.js';
import { SimulatedWorkerPool, type WorldContents } from './simulatedWorkerPool.js';

/**
 * Demo mode: the whole engine inside one browser. Mirrors the HTTP + WebSocket gateway
 * (same responses, error codes and event stream) without any network access.
 * Each visitor gets their own private simulation.
 */

export const DEMO_MAX_DATABASES = 64;
const WORKERS_PER_DB = 3;
const DB_TTL_MS = 24 * 3600 * 1000;
const COMMAND_LIMIT = 60;
const COMMAND_WINDOW_MS = 60_000;
const SESSION_ID = 'demo-visitor';

export interface DemoStorage {
  load(): string | null;
  save(value: string): void;
  clear(): void;
}

interface SavedDemo {
  v: 1;
  dbId: string;
  regionIndex: number;
  createdAt: number;
  expiresAt: number;
  built: boolean;
  world: WorldContents;
}

export class DemoEngineError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = 'DemoEngineError';
  }
}

export class DemoEngine {
  private readonly pool: SimulatedWorkerPool;
  private readonly storage: DemoStorage;
  private readonly subscribers = new Set<{ dbId: string; send: (raw: string) => void }>();
  private db: RedisDatabase | null = null;
  private built = false;
  private activeOps = 0;
  private commandTimes: number[] = [];
  /** The current restore; every request waits for it. */
  private ready: Promise<void>;

  constructor(opts: { storage: DemoStorage; speed?: number }) {
    this.storage = opts.storage;
    this.pool = new SimulatedWorkerPool({
      maxWorkers: DEMO_MAX_DATABASES * WORKERS_PER_DB,
      workersPerDb: WORKERS_PER_DB,
      speed: opts.speed ?? 1
    });
    this.pool.onWorkerUpdate((dbId, worker) => this.send(dbId, { type: 'worker_update', payload: worker }));
    this.ready = this.restore();
  }

  // ---------------------------------------------------------------- HTTP API

  async session() {
    await this.ready;
    this.dropIfExpired();
    return clone({
      hasDatabase: Boolean(this.db),
      dbId: this.db?.dbId ?? null,
      snapshot: this.db?.getSnapshot() ?? null,
      allowRecovery: false,
      capacity: this.capacity()
    });
  }

  async provision() {
    await this.ready;
    this.dropIfExpired();
    let db = this.db;
    if (!db) {
      const now = Date.now();
      db = this.createDatabase({
        dbId: `db-${crypto.randomUUID().slice(0, 8)}`,
        regionIndex: Math.floor(Math.random() * DEMO_MAX_DATABASES),
        createdAt: now,
        expiresAt: now + DB_TTL_MS
      });
      this.startBuild(db);
    }
    return clone({ dbId: db.dbId, snapshot: db.getSnapshot(), capacity: this.capacity() });
  }

  async command(dbId: string, command: string) {
    const db = await this.requireDatabase(dbId);
    this.enforceCommandLimit();
    this.requireReady(db);
    return this.track(async () => {
      const outcome = await db.executeCli(command, SESSION_ID);
      if (this.db === db) this.save();
      return clone({
        ok: outcome.trace.ok,
        formatted: outcome.trace.formattedResult,
        trace: outcome.trace,
        keys: db.getKeySummaries()
      });
    });
  }

  async inspect(dbId: string, containerId: string): Promise<ContainerSnapshot> {
    const db = await this.requireDatabase(dbId);
    this.enforceCommandLimit();
    this.requireReady(db);
    return this.track(async () => clone(await db.inspectContainer(containerId)));
  }

  async reconstruct(dbId: string) {
    const db = await this.requireDatabase(dbId);
    this.enforceCommandLimit();
    this.requireReady(db);
    return this.track(async () => {
      const summary = await db.reconstructFromMinecraft();
      return clone({ ...summary, snapshot: db.getSnapshot() });
    });
  }

  async export(dbId: string, format: 'json' | 'resp'): Promise<string> {
    const db = await this.requireDatabase(dbId);
    this.requireReady(db);
    return this.track(() => db.exportData(format));
  }

  async destroy(dbId: string) {
    await this.requireDatabase(dbId);
    this.drop();
    this.storage.clear();
    return { deleted: true, capacity: this.capacity() };
  }

  // ---------------------------------------------------------------- WebSocket stream

  /** Streams the same JSON frames as `/ws?dbId=`, starting with a snapshot. */
  async subscribe(dbId: string, send: (raw: string) => void): Promise<() => void> {
    await this.ready;
    const sub = { dbId, send };
    this.subscribers.add(sub);
    if (this.db?.dbId === dbId) {
      send(JSON.stringify({ type: 'snapshot', payload: this.db.getSnapshot() }));
    }
    return () => this.subscribers.delete(sub);
  }

  /** Call when another tab changed the shared storage. */
  async syncFromStorage(): Promise<void> {
    await this.ready;
    // A busy tab saves its own state when it finishes, so there is nothing to pick up.
    if (this.activeOps > 0 || (this.db && !this.built)) return;
    const saved = parseSaved(this.storage.load());
    // The other tab is still building; its next save carries the finished room.
    if (saved && !saved.built) return;
    this.ready = this.restore();
    await this.ready;
    if (this.db) this.send(this.db.dbId, { type: 'snapshot', payload: this.db.getSnapshot() });
  }

  // ---------------------------------------------------------------- internals

  private capacity(): CapacitySnapshot {
    const pool = this.pool.getPoolCapacity();
    const activeDatabases = this.db ? 1 : 0;
    return {
      activeDatabases,
      maxDatabases: DEMO_MAX_DATABASES,
      availableSlots: DEMO_MAX_DATABASES - activeDatabases,
      busyWorkers: pool.busyWorkers,
      maxWorkers: pool.maxWorkers,
      atCapacity: false
    };
  }

  private createDatabase(
    rec: Pick<SavedDemo, 'dbId' | 'regionIndex' | 'createdAt' | 'expiresAt'>
  ): RedisDatabase {
    this.db = new RedisDatabase({
      dbId: rec.dbId,
      regionIndex: rec.regionIndex,
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      blueprint: buildRoomBlueprint(rec.regionIndex),
      driver: this.pool
    });
    this.built = false;
    return this.db;
  }

  private attachListeners(db: RedisDatabase): void {
    const send = (msg: ServerToClientMessage) => this.send(db.dbId, msg);
    db.addListener({
      onEvent: (event) => send({ type: 'operation_event', payload: event }),
      onTrace: (trace) => send({ type: 'command_trace', payload: trace }),
      onBlockPlaced: (block, placed, total) =>
        send({ type: 'block_placed', payload: { block, placed, total } }),
      onContainerUpdate: (snap) => send({ type: 'container_update', payload: snap }),
      onKeysUpdate: (keys) => send({ type: 'keys_update', payload: keys }),
      onStatusUpdate: (status, buildProgress) =>
        send({ type: 'status_update', payload: { status, buildProgress } })
    });
  }

  private startBuild(db: RedisDatabase): void {
    this.attachListeners(db);
    this.save();
    db.provision().then(
      () => {
        if (this.db !== db) return;
        this.built = true;
        this.save();
      },
      () => {
        // A simulated build only fails when the visitor resets the room while it is running.
        db.status = 'error';
      }
    );
  }

  private async restore(): Promise<void> {
    this.drop();
    const saved = parseSaved(this.storage.load());
    if (!saved || Date.now() >= saved.expiresAt) return;
    try {
      const db = this.createDatabase(saved);
      if (!saved.built) {
        this.startBuild(db);
        return;
      }
      this.pool.importWorld(saved.dbId, saved.world);
      await this.pool.withoutDelays(db.dbId, db.blueprint, () => db.reconstructFromMinecraft());
      this.built = true;
      this.attachListeners(db);
    } catch {
      // Unreadable save: start clean instead of trapping the visitor on an error.
      this.drop();
      this.storage.clear();
    }
  }

  private save(): void {
    if (!this.db) return;
    const { dbId, regionIndex, createdAt, expiresAt } = this.db;
    const world = this.built ? this.pool.exportWorld(dbId) : {};
    const saved: SavedDemo = { v: 1, dbId, regionIndex, createdAt, expiresAt, built: this.built, world };
    this.storage.save(JSON.stringify(saved));
  }

  private drop(): void {
    if (!this.db) return;
    this.db.status = 'expired';
    void this.pool.reclaimRegion(this.db.dbId);
    this.db = null;
    this.built = false;
  }

  private dropIfExpired(): void {
    if (this.db && Date.now() >= this.db.expiresAt) {
      this.drop();
      this.storage.clear();
    }
  }

  private async requireDatabase(dbId: string): Promise<RedisDatabase> {
    await this.ready;
    this.dropIfExpired();
    if (this.db?.dbId !== dbId) throw new DemoEngineError('Database not found', 404, 'NOT_FOUND');
    return this.db;
  }

  private requireReady(db: RedisDatabase): void {
    if (db.status !== 'ready') {
      throw new DemoEngineError(`Database is currently ${db.status}`, 409, 'NOT_READY');
    }
  }

  private enforceCommandLimit(): void {
    const now = Date.now();
    this.commandTimes = this.commandTimes.filter((t) => t > now - COMMAND_WINDOW_MS);
    if (this.commandTimes.length >= COMMAND_LIMIT) {
      const retry = Math.max(1, Math.ceil((this.commandTimes[0] + COMMAND_WINDOW_MS - now) / 1000));
      throw new DemoEngineError(
        `Too many commands — slow down and retry in ${retry}s.`,
        429,
        'RATE_LIMITED',
        retry
      );
    }
    this.commandTimes.push(now);
  }

  private async track<T>(fn: () => Promise<T>): Promise<T> {
    this.activeOps++;
    try {
      return await fn();
    } finally {
      this.activeOps--;
    }
  }

  private send(dbId: string, msg: ServerToClientMessage): void {
    if (this.subscribers.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const sub of this.subscribers) if (sub.dbId === dbId) sub.send(raw);
  }
}

/** Same isolation a JSON response gives: callers never share live engine objects. */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function parseSaved(raw: string | null): SavedDemo | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as SavedDemo;
    const valid =
      saved?.v === 1 &&
      typeof saved.dbId === 'string' &&
      Number.isInteger(saved.regionIndex) &&
      saved.regionIndex >= 0 &&
      typeof saved.world === 'object';
    return valid ? saved : null;
  } catch {
    return null;
  }
}
