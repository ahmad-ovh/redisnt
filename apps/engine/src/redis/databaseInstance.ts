import type {
  CommandTrace,
  ContainerSnapshot,
  DatabaseStateSnapshot,
  DatabaseStatus,
  ExecutionTiming,
  ItemVisualKind,
  KeyRecordSummary,
  OperationEvent,
  PlacedBlockSnapshot,
  RedisDataType,
  RoomBlueprint
} from '@redisnt/shared';
import { encodeResp, encodeRespCommand, formatRespForHuman, parseCliCommand, respError, type RespValue } from '../resp/codec.js';
import { readJournal, removeBooks } from '../storage/journal.js';
import { encodeRecordToItem, type StoredRecordEnvelope } from '../storage/itemCodec.js';
import { CHEST_SLOTS, toMoves, unpackBoxes } from '../storage/boxes.js';
import { elementsOf, type Chunk } from '../storage/placement.js';
import type { DecodedSlot, PhysicalOpContext, PhysicalOpTiming, PhysicalStorageDriver } from '../storage/storageInterface.js';
import { toBytes, toText } from './bytes.js';
import { Directory } from './directory.js';
import { RedisEngine } from './engine.js';
import { exportDatabase } from './exporter.js';
import { Session } from './session.js';
import type { TransactionTrace } from './transaction.js';
import { fromElements } from './values.js';

export interface DatabaseListener {
  onEvent(event: OperationEvent): void;
  onTrace(trace: CommandTrace): void;
  onBlockPlaced(block: PlacedBlockSnapshot, placed: number, total: number): void;
  onContainerUpdate(snapshot: ContainerSnapshot): void;
  onKeysUpdate(keys: KeyRecordSummary[]): void;
  onStatusUpdate(status: DatabaseStatus, buildProgress: { placed: number; total: number }): void;
}

function previewText(text: string, max = 64): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + '…';
}

export class RedisDatabase {
  public dbId: string;
  public readonly regionIndex: number;
  public readonly blueprint: RoomBlueprint;
  public createdAt: number;
  public expiresAt: number;
  public status: DatabaseStatus = 'provisioning';

  private readonly driver: PhysicalStorageDriver;
  readonly engine: RedisEngine;
  private readonly directory = new Directory();
  /** The web API has no connections, so each of its clients gets a session kept here. */
  private readonly webSessions = new Map<string, Session>();
  private readonly containerCache = new Map<string, ContainerSnapshot>();
  private readonly placedBlocksMap = new Map<string, PlacedBlockSnapshot>();
  private readonly recentTraces: CommandTrace[] = [];
  private readonly recentEvents: OperationEvent[] = [];
  private readonly listeners = new Set<DatabaseListener>();

  private buildPlaced = 0;
  private buildTotal: number;

  constructor(opts: {
    dbId: string;
    regionIndex: number;
    blueprint: RoomBlueprint;
    createdAt: number;
    expiresAt: number;
    driver: PhysicalStorageDriver;
  }) {
    this.dbId = opts.dbId;
    this.regionIndex = opts.regionIndex;
    this.blueprint = opts.blueprint;
    this.createdAt = opts.createdAt;
    this.expiresAt = opts.expiresAt;
    this.driver = opts.driver;
    this.buildTotal = opts.blueprint.blocks.length;
    this.engine = new RedisEngine(this.directory, this.driver, this.blueprint, () => ({
      dbId: this.dbId,
      regionIndex: this.regionIndex,
      origin: `${this.blueprint.origin.x},${this.blueprint.origin.y},${this.blueprint.origin.z}`,
      backend: this.driver.backendLabel ?? 'minecraft_papermc_1.20.4_zero_plugins',
      chests: this.blueprint.containers.length,
      workers: this.driver.getWorkersForDb(this.dbId),
      expiresAt: this.expiresAt
    }));

    // Initialize empty container cache entries from blueprint
    for (const c of opts.blueprint.containers) {
      this.containerCache.set(c.id, {
        id: c.id,
        label: c.label,
        role: c.role,
        blockKind: c.blockKind,
        pos: c.pos,
        isOpen: false,
        lockedBy: null,
        slotCount: CHEST_SLOTS,
        usedSlots: 0,
        slots: []
      });
    }
  }

  addListener(listener: DatabaseListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitEvent(raw: Omit<OperationEvent, 'id' | 'timestamp'>): OperationEvent {
    const event: OperationEvent = {
      ...raw,
      id: crypto.randomUUID(),
      timestamp: Date.now()
    };
    this.recentEvents.unshift(event);
    if (this.recentEvents.length > 150) this.recentEvents.pop();
    for (const l of this.listeners) l.onEvent(event);
    return event;
  }

  private updateContainerCache(snap: ContainerSnapshot): void {
    this.containerCache.set(snap.id, snap);
    for (const l of this.listeners) l.onContainerUpdate(snap);
  }

  private broadcastKeys(): void {
    const keys = this.getKeySummaries();
    for (const l of this.listeners) l.onKeysUpdate(keys);
  }

  private setStatus(status: DatabaseStatus): void {
    this.status = status;
    for (const l of this.listeners) {
      l.onStatusUpdate(status, { placed: this.buildPlaced, total: this.buildTotal });
    }
  }

  /**
   * Provisions a brand-new database room physically using Mineflayer workers and writes the
   * authoritative database manifest (`filled_map`) into `meta-0`.
   */
  async provision(): Promise<void> {
    this.setStatus('building');
    const traceId = `provision-${Date.now()}`;

    await this.driver.ensureDatabaseBuilt(
      this.dbId,
      this.blueprint,
      (placed, total, block) => {
        this.buildPlaced = placed;
        this.buildTotal = total;
        this.placedBlocksMap.set(`${block.x},${block.y},${block.z}`, block);
        for (const l of this.listeners) l.onBlockPlaced(block, placed, total);
      },
      (ev) => this.emitEvent(ev)
    );

    // Write authoritative DB manifest into meta-0 chest (Filled Map)
    const manifestEnv: StoredRecordEnvelope = {
      v: 1,
      kind: 'meta',
      key: '__redisnt_manifest__',
      type: 'meta',
      rev: this.engine.transactions.nextRev(),
      meta: {
        dbId: this.dbId,
        regionIndex: this.regionIndex,
        createdAt: this.createdAt,
        expiresAt: this.expiresAt,
        schemaVersion: 2
      }
    };
    const encodedManifest = encodeRecordToItem(manifestEnv);

    const ctx: PhysicalOpContext = {
      dbId: this.dbId,
      traceId,
      blueprint: this.blueprint,
      onEvent: (ev) => this.emitEvent(ev)
    };

    const res = await this.driver.mutateContainer('meta-0', ctx, () => ({
      mutations: [{ op: 'put', slot: 0, item: encodedManifest }],
      result: true
    }));
    this.updateContainerCache(res.snapshot);
    await this.driver.saveWorld();
    this.setStatus('ready');
  }

  /**
   * Cold reconstruction directly from Minecraft chests and barrels.
   * Wipes all in-memory key indexes first so Minecraft is proven to be the sole source of truth.
   */
  async reconstructFromMinecraft(): Promise<{ recoveredKeys: number; manifestFound: boolean }> {
    this.setStatus('recovering');
    const traceId = `recover-${Date.now()}`;
    this.emitEvent({
      dbId: this.dbId,
      traceId,
      stage: 'recovery_started',
      summary: `Starting cold reconstruction from ${this.blueprint.containers.length} Minecraft containers`
    });

    // Clear all in-memory records before scanning the world
    this.directory.clear();

    // Mark blueprint blocks as placed since room already exists
    for (const b of this.blueprint.blocks) {
      this.placedBlocksMap.set(`${b.pos.x},${b.pos.y},${b.pos.z}`, {
        x: b.pos.x,
        y: b.pos.y,
        z: b.pos.z,
        block: b.block,
        facing: b.facing
      });
    }
    this.buildPlaced = this.blueprint.blocks.length;
    this.buildTotal = this.blueprint.blocks.length;

    const now = Date.now();
    let manifestFound = false;

    // Every bot opens every chest it can reach, in parallel.
    const chests = new Map<string, DecodedSlot[]>();
    const context = (idx: number): PhysicalOpContext => ({
      dbId: this.dbId,
      traceId,
      blueprint: this.blueprint,
      preferredWorkerIndex: idx % 3,
      onEvent: (ev) => this.emitEvent(ev)
    });
    await Promise.all(
      this.blueprint.containers.map(async (c, idx) => {
        const res = await this.readForRecovery(c.id, (attempt) => context(idx + attempt));
        this.updateContainerCache(res.snapshot);
        chests.set(c.id, res.slots);
      })
    );
    await this.finishJournal(chests, context);

    for (const s of chests.get('meta-0') ?? []) {
      if (s.envelope?.kind === 'meta' && s.envelope.meta) {
        manifestFound = true;
        this.createdAt = s.envelope.meta.createdAt;
        this.expiresAt = s.envelope.meta.expiresAt;
      }
    }
    this.indexChests(chests, now);

    const recoveredKeys = [...this.directory.liveKeys(now)].length;
    this.engine.stats.reconstructions++;
    this.emitEvent({
      dbId: this.dbId,
      traceId,
      stage: 'recovery_completed',
      summary: `Reconstructed ${recoveredKeys} keys directly from Minecraft chests & barrels (manifest=${manifestFound})`
    });
    this.broadcastKeys();
    this.setStatus('ready');
    return { recoveredKeys, manifestFound };
  }

  /** A lid that jams once must not cost the whole recovery, so another bot tries it next. */
  private async readForRecovery(
    containerId: string,
    context: (attempt: number) => PhysicalOpContext
  ): ReturnType<PhysicalStorageDriver['readContainer']> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.driver.readContainer(containerId, context(attempt));
      } catch (err) {
        if (attempt === 2) throw err;
      }
    }
  }

  /** Completes commits that a crash interrupted, before anything is read from their chests. */
  private async finishJournal(
    chests: Map<string, DecodedSlot[]>,
    context: (idx: number) => PhysicalOpContext
  ): Promise<void> {
    const { unfinished, abandoned } = readJournal([...chests.values()].flat());
    if (unfinished.length === 0 && abandoned.length === 0) return;
    for (const { writes } of unfinished) {
      await Promise.all(
        [...writes].map(async ([id, slots], idx) => {
          const res = await this.driver.mutateContainer(id, context(idx), (current) => ({
            mutations: toMoves(slots, current),
            result: undefined
          }));
          this.updateContainerCache(res.snapshot);
          chests.set(id, res.slots);
        })
      );
    }
    const done = new Set([...abandoned, ...unfinished.map((u) => u.id)]);
    for (const [id, slots] of chests) {
      if (removeBooks(done, slots).length === 0) continue;
      const res = await this.driver.mutateContainer(id, context(0), (now) => ({
        mutations: removeBooks(done, now),
        result: undefined
      }));
      this.updateContainerCache(res.snapshot);
      chests.set(id, res.slots);
    }
  }

  /** Rebuilds the directory from nothing but the items in the chests. */
  private indexChests(chests: ReadonlyMap<string, DecodedSlot[]>, now: number): void {
    interface Found {
      type: RedisDataType;
      chunks: Chunk[];
      expireAt: number | null;
      rev: number;
    }
    const found = new Map<string, Found>();
    for (const [containerId, slots] of chests) {
      for (const { slot, envelope: env } of unpackBoxes(slots)) {
        if (!env) continue;
        this.engine.transactions.sawRevision(env.rev);
        if (env.type === 'meta' || env.type === 'journal' || env.kind === 'overflow_book') continue;
        if (env.exp && env.exp <= now) continue;
        const chunk: Chunk = { containerId, slot, elements: new Map(elementsOf(env)) };
        if (env.kind === 'overflow_ptr') {
          const book = { containerId: env.ptrContainerId!, slot: env.ptrSlot! };
          const page = unpackBoxes(chests.get(book.containerId) ?? []).find((b) => b.slot === book.slot)?.envelope;
          if (page?.kind !== 'overflow_book' || page.key !== env.key) continue;
          Object.assign(chunk, { book, elements: new Map(elementsOf(page)) });
        }
        const known = found.get(env.key);
        if (known?.type === env.type) {
          known.chunks.push(chunk);
          known.rev = Math.max(known.rev, env.rev);
        } else if (!known || env.rev > known.rev) {
          // A key can only have one type. If an old crash left two, the newer one wins.
          found.set(env.key, { type: env.type, chunks: [chunk], expireAt: env.exp ?? null, rev: env.rev });
        }
      }
    }
    for (const [key, { type, chunks, expireAt, rev }] of found) {
      const elements = new Map(chunks.flatMap((c) => [...c.elements]));
      this.directory.record(key, fromElements(type, elements), expireAt, chunks, rev);
    }
  }

  /** Runs a command typed as text, for example `SET username "Alex"`. */
  async executeCli(rawCommand: string, clientId = 'default'): Promise<{ resp: RespValue; trace: CommandTrace }> {
    let argv: string[] = [];
    let problem = 'ERR empty command';
    try {
      argv = parseCliCommand(toBytes(rawCommand));
    } catch (err) {
      problem = err instanceof Error ? err.message : 'ERR parse error';
    }
    if (argv.length > 0) return this.execute(this.webSession(clientId), argv, rawCommand);
    const now = Date.now();
    const resp = respError(problem);
    return {
      resp,
      trace: {
        traceId: crypto.randomUUID(),
        dbId: this.dbId,
        rawCommand,
        respRequest: '',
        respResponse: encodeResp(resp),
        formattedResult: formatRespForHuman(resp),
        ok: false,
        startedAt: now,
        completedAt: now,
        workersUsed: [],
        containersTouched: [],
        timing: { totalMs: 0, queueMs: 0, travelMs: 0, containerMs: 0, persistenceMs: 0 },
        events: []
      }
    };
  }

  /** Runs a command given as text arguments, on behalf of a web client. */
  async executeArgv(argv: string[], clientId = 'default'): Promise<{ resp: RespValue; trace: CommandTrace }> {
    return this.execute(this.webSession(clientId), argv.map(toBytes));
  }

  private webSession(clientId: string): Session {
    let session = this.webSessions.get(clientId);
    if (!session) {
      session = new Session(clientId);
      this.webSessions.set(clientId, session);
      this.engine.connect(session);
    }
    return session;
  }

  /** Runs one command and reports everything the bots did for it. `argv` holds byte strings. */
  async execute(
    session: Session,
    argv: string[],
    rawCommand = toText(argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' '))
  ): Promise<{ resp: RespValue; replied: boolean; trace: CommandTrace }> {
    const traceId = crypto.randomUUID();
    const startedAt = Date.now();
    const cmd = argv[0].toUpperCase();
    const traceEvents: OperationEvent[] = [];
    const workersUsed = new Set<string>();
    const containersTouched = new Set<string>();
    const timing: ExecutionTiming = { totalMs: 0, queueMs: 0, travelMs: 0, containerMs: 0, persistenceMs: 0 };

    const recordEvent = (ev: Omit<OperationEvent, 'id' | 'timestamp'>) => {
      traceEvents.push(this.emitEvent(ev));
      if (ev.workerId) workersUsed.add(ev.workerId);
      if (ev.containerId) containersTouched.add(ev.containerId);
    };
    const transactionTrace: TransactionTrace = {
      context: (preferredWorkerIndex) => ({
        dbId: this.dbId,
        traceId,
        blueprint: this.blueprint,
        preferredWorkerIndex,
        onEvent: recordEvent
      }),
      addTiming: (t: PhysicalOpTiming) => {
        workersUsed.add(t.workerId);
        timing.queueMs += t.queueMs;
        timing.travelMs += t.travelMs;
        timing.containerMs += t.containerMs;
        timing.persistenceMs += t.persistenceMs;
      },
      onChest: (snapshot) => this.updateContainerCache(snapshot)
    };

    recordEvent({
      dbId: this.dbId,
      traceId,
      stage: 'command_received',
      summary: `Received ${cmd} (${argv.length - 1} arg${argv.length === 2 ? '' : 's'})`,
      details: { argv: argv.map(toText) }
    });

    let reply: RespValue | null;
    try {
      reply = await this.engine.execute(session, argv, transactionTrace);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reply = respError(/^[A-Z]+ /.test(msg) ? msg : `ERR ${msg}`);
    }
    const resp = reply ?? respError('ERR no reply');
    const formattedResult = reply ? formatRespForHuman(reply) : '';

    const completedAt = Date.now();
    timing.totalMs = completedAt - startedAt;
    const failed = reply?.kind === 'error';
    recordEvent({
      dbId: this.dbId,
      traceId,
      stage: failed ? 'command_error' : 'command_completed',
      summary: failed
        ? `${cmd} failed: ${formattedResult}`
        : `${cmd} completed in ${timing.totalMs}ms -> ${previewText(formattedResult, 48)}`
    });

    const trace: CommandTrace = {
      traceId,
      dbId: this.dbId,
      rawCommand,
      respRequest: toText(encodeRespCommand(argv)),
      respResponse: reply ? toText(encodeResp(reply, session.protocol)) : '',
      formattedResult,
      ok: !failed,
      startedAt,
      completedAt,
      workersUsed: Array.from(workersUsed),
      containersTouched: Array.from(containersTouched),
      timing,
      events: traceEvents
    };
    this.recentTraces.unshift(trace);
    if (this.recentTraces.length > 60) this.recentTraces.pop();
    for (const l of this.listeners) l.onTrace(trace);
    if (this.listeners.size > 0) this.broadcastKeys();
    return { resp, replied: reply !== null, trace };
  }

  async inspectContainer(containerId: string): Promise<ContainerSnapshot> {
    const traceId = `inspect-${Date.now()}`;
    const res = await this.driver.readContainer(containerId, {
      dbId: this.dbId,
      traceId,
      blueprint: this.blueprint,
      onEvent: (ev) => this.emitEvent(ev)
    });
    this.updateContainerCache(res.snapshot);
    return res.snapshot;
  }

  /** Exports everything, read fresh from the chests, as JSON or as commands to replay. */
  async exportData(format: 'json' | 'resp'): Promise<string> {
    await this.reconstructFromMinecraft();
    const run = async (...argv: string[]) => (await this.execute(this.webSession('__export__'), argv)).resp;
    return exportDatabase(this, [...this.directory.liveKeys(Date.now())], run, format);
  }

  getKeySummaries(): KeyRecordSummary[] {
    return this.directory.summaries(this.blueprint, Date.now());
  }

  getSnapshot(): DatabaseStateSnapshot {
    const workers = this.driver.getWorkersForDb(this.dbId);
    return {
      dbId: this.dbId,
      regionIndex: this.regionIndex,
      status: this.status,
      buildProgress: {
        placed: this.buildPlaced,
        total: this.buildTotal
      },
      createdAt: this.createdAt,
      expiresAt: this.expiresAt,
      blueprint: this.blueprint,
      placedBlocks: Array.from(this.placedBlocksMap.values()),
      workers,
      containers: this.blueprint.containers.map((c) => this.containerCache.get(c.id)!),
      keys: this.getKeySummaries(),
      recentTraces: this.recentTraces.slice(0, 30),
      recentEvents: this.recentEvents.slice(0, 80),
      stats: {
        totalCommands: this.engine.stats.commands,
        reconstructions: this.engine.stats.reconstructions,
        activeWorkers: workers.length
      }
    };
  }
}
