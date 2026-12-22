import crypto from 'node:crypto';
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
import {
  encodeResp,
  encodeRespCommand,
  formatRespForHuman,
  parseCliCommand,
  RESP_NULL,
  RESP_OK,
  RESP_PONG,
  RESP_QUEUED,
  respArray,
  respBulk,
  respError,
  respInt,
  respSimple,
  type RespValue
} from '../resp/codec.js';
import {
  encodeRecordToItem,
  getBucketContainerId,
  getHashContainerId,
  getListContainerId,
  getSetContainerId,
  isStrictIntegerString,
  LARGE_VALUE_THRESHOLD,
  selectVisualItem,
  type StoredRecordEnvelope
} from '../storage/itemCodec.js';
import type {
  DecodedSlot,
  PhysicalOpContext,
  PhysicalOpTiming,
  PhysicalStorageDriver,
  SlotMutation
} from '../storage/storageInterface.js';

interface DirectoryEntry {
  key: string;
  type: RedisDataType;
  containerId: string;
  slots: number[];
  preview: string;
  size: number;
  expiresAt: number | null;
  itemKind: ItemVisualKind;
  overflowContainerId?: string;
  overflowSlot?: number;
  revision: number;
}

export interface DatabaseListener {
  onEvent(event: OperationEvent): void;
  onTrace(trace: CommandTrace): void;
  onBlockPlaced(block: PlacedBlockSnapshot, placed: number, total: number): void;
  onContainerUpdate(snapshot: ContainerSnapshot): void;
  onKeysUpdate(keys: KeyRecordSummary[]): void;
  onStatusUpdate(status: DatabaseStatus, buildProgress: { placed: number; total: number }): void;
}

const CONTAINER_SLOT_COUNT = 27;

function findFreeSlot(used: Set<number>): number {
  for (let s = 0; s < CONTAINER_SLOT_COUNT; s++) {
    if (!used.has(s)) return s;
  }
  return -1;
}

function globToRegex(pattern: string): RegExp {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else if (ch === '\\' && i + 1 < pattern.length) {
      out += '\\' + pattern[++i];
    } else if ('^$+?.()|{}'.includes(ch)) {
      out += '\\' + ch;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function isExpired(exp: number | null | undefined, now = Date.now()): boolean {
  return typeof exp === 'number' && exp > 0 && now >= exp;
}

function previewText(text: string, max = 64): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + '…';
}

export class RedisDatabase {
  public readonly dbId: string;
  public readonly regionIndex: number;
  public readonly blueprint: RoomBlueprint;
  public createdAt: number;
  public expiresAt: number;
  public status: DatabaseStatus = 'provisioning';

  private readonly driver: PhysicalStorageDriver;
  private readonly directory = new Map<string, DirectoryEntry>();
  private readonly containerCache = new Map<string, ContainerSnapshot>();
  private readonly placedBlocksMap = new Map<string, PlacedBlockSnapshot>();
  private readonly recentTraces: CommandTrace[] = [];
  private readonly recentEvents: OperationEvent[] = [];
  private readonly txQueues = new Map<string, string[][]>();
  private readonly listeners = new Set<DatabaseListener>();

  private revisionCounter = 1;
  private totalCommands = 0;
  private reconstructions = 0;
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
        slotCount: CONTAINER_SLOT_COUNT,
        usedSlots: 0,
        slots: []
      });
    }
  }

  addListener(listener: DatabaseListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private nextRev(): number {
    return ++this.revisionCounter;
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
      rev: this.nextRev(),
      meta: {
        dbId: this.dbId,
        regionIndex: this.regionIndex,
        createdAt: this.createdAt,
        expiresAt: this.expiresAt,
        schemaVersion: 1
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

    // Scan all 14 containers in parallel across the leased workers
    const allSlotsByContainer = new Map<string, DecodedSlot[]>();
    await Promise.all(
      this.blueprint.containers.map(async (c, idx) => {
        const ctx: PhysicalOpContext = {
          dbId: this.dbId,
          traceId,
          blueprint: this.blueprint,
          preferredWorkerIndex: idx % 3,
          onEvent: (ev) => this.emitEvent(ev)
        };
        const readRes = await this.driver.readContainer(c.id, ctx);
        this.updateContainerCache(readRes.snapshot);
        allSlotsByContainer.set(c.id, readRes.slots);
      })
    );

    // 1. Parse manifest from meta-0
    const metaSlots = allSlotsByContainer.get('meta-0') ?? [];
    for (const s of metaSlots) {
      if (s.envelope?.kind === 'meta' && s.envelope.meta) {
        manifestFound = true;
        this.createdAt = s.envelope.meta.createdAt;
        this.expiresAt = s.envelope.meta.expiresAt;
        this.revisionCounter = Math.max(this.revisionCounter, s.envelope.rev + 1);
      }
    }

    // 2. Index overflow books by slot
    const overflowBooks = new Map<number, DecodedSlot>();
    for (const s of allSlotsByContainer.get('overflow-0') ?? []) {
      if (s.envelope?.kind === 'overflow_book') {
        overflowBooks.set(s.slot, s);
      }
    }

    // 3. Reconstruct Strings / Integers / Overflow pointers from bucket-0..5
    for (const c of this.blueprint.containers.filter((x) => x.role === 'bucket')) {
      for (const s of allSlotsByContainer.get(c.id) ?? []) {
        const env = s.envelope;
        if (!env || isExpired(env.exp, now)) continue;
        this.revisionCounter = Math.max(this.revisionCounter, env.rev + 1);

        if (env.kind === 'string') {
          const val = env.value ?? '';
          this.directory.set(env.key, {
            key: env.key,
            type: 'string',
            containerId: c.id,
            slots: [s.slot],
            preview: previewText(val),
            size: Buffer.byteLength(val, 'utf8'),
            expiresAt: env.exp ?? null,
            itemKind: isStrictIntegerString(val) ? 'gold_nugget' : 'paper',
            revision: env.rev
          });
        } else if (env.kind === 'overflow_ptr' && typeof env.ptrSlot === 'number') {
          const bookSlot = overflowBooks.get(env.ptrSlot);
          const bookVal = bookSlot?.envelope?.value ?? '';
          this.directory.set(env.key, {
            key: env.key,
            type: 'string',
            containerId: c.id,
            slots: [s.slot],
            preview: previewText(bookVal),
            size: Buffer.byteLength(bookVal, 'utf8'),
            expiresAt: env.exp ?? null,
            itemKind: 'writable_book',
            overflowContainerId: env.ptrContainerId ?? 'overflow-0',
            overflowSlot: env.ptrSlot,
            revision: env.rev
          });
        }
      }
    }

    // 4. Reconstruct Lists from list-0..1
    const listGroups = new Map<string, { containerId: string; items: { slot: number; env: StoredRecordEnvelope }[] }>();
    for (const c of this.blueprint.containers.filter((x) => x.role === 'list')) {
      for (const s of allSlotsByContainer.get(c.id) ?? []) {
        const env = s.envelope;
        if (!env || env.kind !== 'list_elem' || isExpired(env.exp, now)) continue;
        this.revisionCounter = Math.max(this.revisionCounter, env.rev + 1);
        let grp = listGroups.get(env.key);
        if (!grp) {
          grp = { containerId: c.id, items: [] };
          listGroups.set(env.key, grp);
        }
        grp.items.push({ slot: s.slot, env });
      }
    }
    for (const [key, grp] of listGroups) {
      grp.items.sort((a, b) => (a.env.seq ?? 0) - (b.env.seq ?? 0));
      const vals = grp.items.map((x) => x.env.value ?? '');
      const exp = grp.items[0]?.env.exp ?? null;
      const rev = Math.max(...grp.items.map((x) => x.env.rev));
      this.directory.set(key, {
        key,
        type: 'list',
        containerId: grp.containerId,
        slots: grp.items.map((x) => x.slot),
        preview: `[${vals.slice(0, 4).map((v) => JSON.stringify(v)).join(', ')}${vals.length > 4 ? ', …' : ''}]`,
        size: vals.length,
        expiresAt: exp,
        itemKind: 'emerald',
        revision: rev
      });
    }

    // 5. Reconstruct Hashes from hash-0..1 (Barrels!)
    const hashGroups = new Map<string, { containerId: string; items: { slot: number; env: StoredRecordEnvelope }[] }>();
    for (const c of this.blueprint.containers.filter((x) => x.role === 'hash')) {
      for (const s of allSlotsByContainer.get(c.id) ?? []) {
        const env = s.envelope;
        if (!env || env.kind !== 'hash_field' || isExpired(env.exp, now)) continue;
        this.revisionCounter = Math.max(this.revisionCounter, env.rev + 1);
        let grp = hashGroups.get(env.key);
        if (!grp) {
          grp = { containerId: c.id, items: [] };
          hashGroups.set(env.key, grp);
        }
        grp.items.push({ slot: s.slot, env });
      }
    }
    for (const [key, grp] of hashGroups) {
      const pairs = grp.items.map((x) => `${x.env.field}: ${x.env.value ?? ''}`);
      const exp = grp.items[0]?.env.exp ?? null;
      const rev = Math.max(...grp.items.map((x) => x.env.rev));
      this.directory.set(key, {
        key,
        type: 'hash',
        containerId: grp.containerId,
        slots: grp.items.map((x) => x.slot),
        preview: `{${pairs.slice(0, 3).join(', ')}${pairs.length > 3 ? ', …' : ''}}`,
        size: grp.items.length,
        expiresAt: exp,
        itemKind: 'name_tag',
        revision: rev
      });
    }

    // 6. Reconstruct Sets from set-0..1
    const setGroups = new Map<string, { containerId: string; items: { slot: number; env: StoredRecordEnvelope }[] }>();
    for (const c of this.blueprint.containers.filter((x) => x.role === 'set')) {
      for (const s of allSlotsByContainer.get(c.id) ?? []) {
        const env = s.envelope;
        if (!env || env.kind !== 'set_member' || isExpired(env.exp, now)) continue;
        this.revisionCounter = Math.max(this.revisionCounter, env.rev + 1);
        let grp = setGroups.get(env.key);
        if (!grp) {
          grp = { containerId: c.id, items: [] };
          setGroups.set(env.key, grp);
        }
        grp.items.push({ slot: s.slot, env });
      }
    }
    for (const [key, grp] of setGroups) {
      const members = grp.items.map((x) => x.env.value ?? '');
      const exp = grp.items[0]?.env.exp ?? null;
      const rev = Math.max(...grp.items.map((x) => x.env.rev));
      this.directory.set(key, {
        key,
        type: 'set',
        containerId: grp.containerId,
        slots: grp.items.map((x) => x.slot),
        preview: `{${members.slice(0, 4).join(', ')}${members.length > 4 ? ', …' : ''}}`,
        size: grp.items.length,
        expiresAt: exp,
        itemKind: 'amethyst_shard',
        revision: rev
      });
    }

    this.reconstructions++;
    this.emitEvent({
      dbId: this.dbId,
      traceId,
      stage: 'recovery_completed',
      summary: `Reconstructed ${this.directory.size} keys directly from Minecraft chests & barrels (manifest=${manifestFound})`
    });
    this.broadcastKeys();
    this.setStatus('ready');
    return { recoveredKeys: this.directory.size, manifestFound };
  }

  /**
   * Executes a CLI string command (e.g., `SET username "Ahmad"`).
   */
  async executeCli(rawCommand: string, clientId = 'default'): Promise<{
    resp: RespValue;
    trace: CommandTrace;
  }> {
    let argv: string[];
    try {
      argv = parseCliCommand(rawCommand);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ERR parse error';
      const resp = respError(msg);
      const now = Date.now();
      const trace: CommandTrace = {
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
      };
      return { resp, trace };
    }
    if (argv.length === 0) {
      const resp = respError('ERR empty command');
      const now = Date.now();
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
    return this.executeArgv(argv, clientId, rawCommand);
  }

  /**
   * Executes a parsed Redis RESP2 argv array against Minecraft physical storage.
   */
  async executeArgv(
    argv: string[],
    clientId = 'default',
    rawCommandOverride?: string
  ): Promise<{ resp: RespValue; trace: CommandTrace }> {
    const traceId = crypto.randomUUID();
    const startedAt = Date.now();
    const rawCommand = rawCommandOverride ?? argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    const respRequest = encodeRespCommand(argv);
    const cmd = argv[0].toUpperCase();
    const traceEvents: OperationEvent[] = [];
    const workersUsed = new Set<string>();
    const containersTouched = new Set<string>();
    const timing: ExecutionTiming = {
      totalMs: 0,
      queueMs: 0,
      travelMs: 0,
      containerMs: 0,
      persistenceMs: 0
    };

    const recordEvent = (ev: Omit<OperationEvent, 'id' | 'timestamp'>) => {
      const full = this.emitEvent(ev);
      traceEvents.push(full);
      if (ev.workerId) workersUsed.add(ev.workerId);
      if (ev.containerId) containersTouched.add(ev.containerId);
    };

    const addTiming = (t: PhysicalOpTiming) => {
      workersUsed.add(t.workerId);
      timing.queueMs += t.queueMs;
      timing.travelMs += t.travelMs;
      timing.containerMs += t.containerMs;
      timing.persistenceMs += t.persistenceMs;
    };

    recordEvent({
      dbId: this.dbId,
      traceId,
      stage: 'command_received',
      summary: `Received ${cmd} (${argv.length - 1} arg${argv.length - 1 === 1 ? '' : 's'})`,
      details: { argv }
    });

    let resp: RespValue;
    try {
      // Transaction handling (MULTI / EXEC / DISCARD)
      if (cmd === 'MULTI') {
        if (this.txQueues.has(clientId)) {
          resp = respError('ERR MULTI calls can not be nested');
        } else {
          this.txQueues.set(clientId, []);
          resp = RESP_OK;
        }
      } else if (cmd === 'DISCARD') {
        if (!this.txQueues.has(clientId)) {
          resp = respError('ERR DISCARD without MULTI');
        } else {
          this.txQueues.delete(clientId);
          resp = RESP_OK;
        }
      } else if (cmd === 'EXEC') {
        const queued = this.txQueues.get(clientId);
        if (!queued) {
          resp = respError('ERR EXEC without MULTI');
        } else {
          this.txQueues.delete(clientId);
          const results: RespValue[] = [];
          for (const qArgv of queued) {
            const sub = await this.dispatchSingleCommand(qArgv, traceId, recordEvent, addTiming);
            results.push(sub);
          }
          resp = respArray(results);
        }
      } else if (this.txQueues.has(clientId)) {
        this.txQueues.get(clientId)!.push(argv);
        resp = RESP_QUEUED;
      } else {
        resp = await this.dispatchSingleCommand(argv, traceId, recordEvent, addTiming);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      resp = respError(msg.startsWith('ERR') || msg.startsWith('WRONGTYPE') ? msg : `ERR ${msg}`);
    }

    this.totalCommands++;
    const completedAt = Date.now();
    timing.totalMs = completedAt - startedAt;

    recordEvent({
      dbId: this.dbId,
      traceId,
      stage: resp.kind === 'error' ? 'command_error' : 'command_completed',
      summary:
        resp.kind === 'error'
          ? `${cmd} failed: ${resp.value}`
          : `${cmd} completed in ${timing.totalMs}ms -> ${previewText(formatRespForHuman(resp), 48)}`
    });

    const trace: CommandTrace = {
      traceId,
      dbId: this.dbId,
      rawCommand,
      respRequest,
      respResponse: encodeResp(resp),
      formattedResult: formatRespForHuman(resp),
      ok: resp.kind !== 'error',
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
    this.broadcastKeys();

    return { resp, trace };
  }

  private async dispatchSingleCommand(
    argv: string[],
    traceId: string,
    recordEvent: (ev: Omit<OperationEvent, 'id' | 'timestamp'>) => void,
    addTiming: (t: PhysicalOpTiming) => void
  ): Promise<RespValue> {
    const cmd = argv[0].toUpperCase();
    const args = argv.slice(1);
    const makeCtx = (preferredWorkerIndex?: number): PhysicalOpContext => ({
      dbId: this.dbId,
      traceId,
      blueprint: this.blueprint,
      preferredWorkerIndex,
      onEvent: recordEvent
    });

    switch (cmd) {
      case 'PING':
        return args.length > 0 ? respBulk(args[0]) : RESP_PONG;

      case 'ECHO':
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'echo' command");
        return respBulk(args[0]);

      case 'COMMAND':
        return respArray([]);

      case 'INFO': {
        this.pruneExpiredFromDirectory();
        const workers = this.driver.getWorkersForDb(this.dbId);
        const lines = [
          '# Server',
          'redisnt_version:1.0.0',
          'storage_backend:minecraft_papermc_1.20.4_zero_plugins',
          `db_id:${this.dbId}`,
          `region_index:${this.regionIndex}`,
          `room_origin:${this.blueprint.origin.x},${this.blueprint.origin.y},${this.blueprint.origin.z}`,
          '# Workers',
          `active_workers:${workers.length}`,
          `worker_names:${workers.map((w) => w.username).join(',')}`,
          '# Keyspace',
          `db0:keys=${this.directory.size},containers=${this.blueprint.containers.length}`,
          `total_commands_processed:${this.totalCommands}`,
          `cold_reconstructions:${this.reconstructions}`,
          `expires_at:${new Date(this.expiresAt).toISOString()}`
        ];
        return respBulk(lines.join('\r\n') + '\r\n');
      }

      case 'DBSIZE': {
        this.pruneExpiredFromDirectory();
        return respInt(this.directory.size);
      }

      case 'KEYS': {
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'keys' command");
        this.pruneExpiredFromDirectory();
        const re = globToRegex(args[0]);
        const matched = Array.from(this.directory.keys())
          .filter((k) => re.test(k))
          .sort();
        return respArray(matched.map((k) => respBulk(k)));
      }

      case 'TYPE': {
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'type' command");
        const entry = this.getLiveEntry(args[0]);
        return respSimple(entry ? entry.type : 'none');
      }

      case 'EXISTS': {
        if (args.length < 1) return respError("ERR wrong number of arguments for 'exists' command");
        let count = 0;
        for (const k of args) {
          if (this.getLiveEntry(k)) count++;
        }
        return respInt(count);
      }

      case 'TTL':
      case 'PTTL': {
        if (args.length !== 1) return respError(`ERR wrong number of arguments for '${cmd.toLowerCase()}' command`);
        const entry = this.getLiveEntry(args[0]);
        if (!entry) return respInt(-2);
        if (!entry.expiresAt) return respInt(-1);
        const remMs = Math.max(0, entry.expiresAt - Date.now());
        return respInt(cmd === 'PTTL' ? remMs : Math.ceil(remMs / 1000));
      }

      case 'EXPIRE': {
        if (args.length !== 2) return respError("ERR wrong number of arguments for 'expire' command");
        const [key, secStr] = args;
        if (!isStrictIntegerString(secStr)) return respError('ERR value is not an integer or out of range');
        const seconds = Number(secStr);
        const entry = this.getLiveEntry(key);
        if (!entry) return respInt(0);
        if (seconds <= 0) {
          await this.deleteKeyPhysical(key, makeCtx(), addTiming);
          return respInt(1);
        }
        const newExp = Date.now() + seconds * 1000;
        const mutRes = await this.driver.mutateContainer(entry.containerId, makeCtx(), (slots) => {
          const mutations: SlotMutation[] = [];
          for (const s of slots) {
            if (s.envelope && s.envelope.key === key) {
              const updated: StoredRecordEnvelope = {
                ...s.envelope,
                exp: newExp,
                rev: this.nextRev()
              };
              mutations.push({ op: 'put', slot: s.slot, item: encodeRecordToItem(updated) });
            }
          }
          return { mutations, result: mutations.length > 0 };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);
        entry.expiresAt = newExp;
        return respInt(1);
      }

      case 'DEL': {
        if (args.length < 1) return respError("ERR wrong number of arguments for 'del' command");
        let deleted = 0;
        for (const key of args) {
          const wasDeleted = await this.deleteKeyPhysical(key, makeCtx(), addTiming);
          if (wasDeleted) deleted++;
        }
        return respInt(deleted);
      }

      case 'SET': {
        if (args.length < 2) return respError("ERR wrong number of arguments for 'set' command");
        const key = args[0];
        const value = args[1];
        let expMs: number | null = null;
        let nx = false;
        let xx = false;

        for (let i = 2; i < args.length; i++) {
          const opt = args[i].toUpperCase();
          if (opt === 'EX') {
            const raw = args[++i];
            if (!raw || !isStrictIntegerString(raw) || Number(raw) <= 0) {
              return respError('ERR invalid expire time in set');
            }
            expMs = Number(raw) * 1000;
          } else if (opt === 'PX') {
            const raw = args[++i];
            if (!raw || !isStrictIntegerString(raw) || Number(raw) <= 0) {
              return respError('ERR invalid expire time in set');
            }
            expMs = Number(raw);
          } else if (opt === 'NX') {
            nx = true;
          } else if (opt === 'XX') {
            xx = true;
          } else {
            return respError('ERR syntax error');
          }
        }
        if (nx && xx) return respError('ERR syntax error');

        const existing = this.getLiveEntry(key);
        if (nx && existing) return RESP_NULL;
        if (xx && !existing) return RESP_NULL;

        const expiresAt = expMs !== null ? Date.now() + expMs : null;
        await this.setStringPhysical(key, value, expiresAt, makeCtx(), addTiming);
        return RESP_OK;
      }

      case 'MSET': {
        if (args.length < 2 || args.length % 2 !== 0) {
          return respError("ERR wrong number of arguments for 'mset' command");
        }
        const pairs: Array<{ key: string; value: string }> = [];
        for (let i = 0; i < args.length; i += 2) {
          pairs.push({ key: args[i], value: args[i + 1] });
        }
        // Distribute writes in PARALLEL across workers!
        await Promise.all(
          pairs.map((p, idx) =>
            this.setStringPhysical(p.key, p.value, null, makeCtx(idx % 3), addTiming)
          )
        );
        return RESP_OK;
      }

      case 'GET': {
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'get' command");
        const key = args[0];
        const existing = this.getLiveEntry(key);
        if (existing && existing.type !== 'string') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const val = await this.getStringPhysical(key, makeCtx(), addTiming);
        return respBulk(val);
      }

      case 'MGET': {
        if (args.length < 1) return respError("ERR wrong number of arguments for 'mget' command");
        const results = await Promise.all(
          args.map(async (key, idx) => {
            const existing = this.getLiveEntry(key);
            if (existing && existing.type !== 'string') return RESP_NULL;
            const val = await this.getStringPhysical(key, makeCtx(idx % 3), addTiming);
            return respBulk(val);
          })
        );
        return respArray(results);
      }

      case 'INCR':
      case 'DECR': {
        if (args.length !== 1) return respError(`ERR wrong number of arguments for '${cmd.toLowerCase()}' command`);
        const key = args[0];
        const delta = cmd === 'INCR' ? 1 : -1;
        const existing = this.getLiveEntry(key);
        if (existing && existing.type !== 'string') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const bucketId = getBucketContainerId(key);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(bucketId, makeCtx(), (slots) => {
          const used = new Set(slots.map((s) => s.slot));
          const existingSlot = slots.find((s) => s.envelope?.key === key && !isExpired(s.envelope.exp, now));
          let current = 0;
          let preservedExp: number | null = null;

          if (existingSlot?.envelope) {
            if (existingSlot.envelope.kind !== 'string') {
              throw new Error('ERR value is not an integer or out of range');
            }
            const rawVal = existingSlot.envelope.value ?? '';
            if (!isStrictIntegerString(rawVal)) {
              throw new Error('ERR value is not an integer or out of range');
            }
            current = Number(rawVal);
            preservedExp = existingSlot.envelope.exp ?? null;
          }

          const nextVal = current + delta;
          if (!Number.isSafeInteger(nextVal)) {
            throw new Error('ERR increment or decrement would overflow');
          }

          const targetSlot = existingSlot ? existingSlot.slot : findFreeSlot(used);
          if (targetSlot === -1) {
            throw new Error(`ERR Minecraft container ${bucketId} is full (27/27 slots)`);
          }

          const rev = this.nextRev();
          const env: StoredRecordEnvelope = {
            v: 1,
            kind: 'string',
            key,
            type: 'string',
            value: String(nextVal),
            exp: preservedExp,
            rev
          };
          return {
            mutations: [{ op: 'put', slot: targetSlot, item: encodeRecordToItem(env) }],
            result: { nextVal, targetSlot, preservedExp, rev }
          };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        this.directory.set(key, {
          key,
          type: 'string',
          containerId: bucketId,
          slots: [mutRes.result.targetSlot],
          preview: String(mutRes.result.nextVal),
          size: String(mutRes.result.nextVal).length,
          expiresAt: mutRes.result.preservedExp,
          itemKind: 'gold_nugget',
          revision: mutRes.result.rev
        });

        return respInt(mutRes.result.nextVal);
      }

      // ================= LISTS (Emeralds in list-0 / list-1) =================
      case 'LPUSH':
      case 'RPUSH': {
        if (args.length < 2) return respError(`ERR wrong number of arguments for '${cmd.toLowerCase()}' command`);
        const [key, ...values] = args;
        const existing = this.getLiveEntry(key);
        if (existing && existing.type !== 'list') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const listId = getListContainerId(key);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(listId, makeCtx(), (slots) => {
          const used = new Set(slots.map((s) => s.slot));
          const existingElems = slots.filter(
            (s) => s.envelope?.kind === 'list_elem' && s.envelope.key === key && !isExpired(s.envelope.exp, now)
          );
          const preservedExp = existingElems[0]?.envelope?.exp ?? null;
          let minSeq = existingElems.length > 0 ? Math.min(...existingElems.map((e) => e.envelope!.seq ?? 0)) : 0;
          let maxSeq = existingElems.length > 0 ? Math.max(...existingElems.map((e) => e.envelope!.seq ?? 0)) : -1;

          const mutations: SlotMutation[] = [];
          const addedSlots: number[] = [];
          const allElems: Array<{ seq: number; value: string; slot: number }> = existingElems.map((e) => ({
            seq: e.envelope!.seq ?? 0,
            value: e.envelope!.value ?? '',
            slot: e.slot
          }));

          for (const val of values) {
            const free = findFreeSlot(used);
            if (free === -1) {
              throw new Error(`ERR Minecraft container ${listId} is full (27/27 slots)`);
            }
            used.add(free);
            const seq = cmd === 'LPUSH' ? --minSeq : ++maxSeq;
            const env: StoredRecordEnvelope = {
              v: 1,
              kind: 'list_elem',
              key,
              type: 'list',
              seq,
              value: val,
              exp: preservedExp,
              rev: this.nextRev()
            };
            mutations.push({ op: 'put', slot: free, item: encodeRecordToItem(env) });
            addedSlots.push(free);
            allElems.push({ seq, value: val, slot: free });
          }
          allElems.sort((a, b) => a.seq - b.seq);
          return { mutations, result: { allElems, preservedExp } };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        const elems = mutRes.result.allElems;
        this.directory.set(key, {
          key,
          type: 'list',
          containerId: listId,
          slots: elems.map((e) => e.slot),
          preview: `[${elems.slice(0, 4).map((e) => JSON.stringify(e.value)).join(', ')}${elems.length > 4 ? ', …' : ''}]`,
          size: elems.length,
          expiresAt: mutRes.result.preservedExp,
          itemKind: 'emerald',
          revision: this.revisionCounter
        });
        return respInt(elems.length);
      }

      case 'LPOP':
      case 'RPOP': {
        if (args.length < 1 || args.length > 2) {
          return respError(`ERR wrong number of arguments for '${cmd.toLowerCase()}' command`);
        }
        const key = args[0];
        const countArg = args[1];
        let count = 1;
        if (countArg !== undefined) {
          if (!isStrictIntegerString(countArg) || Number(countArg) < 0) {
            return respError('ERR value is out of range, must be positive');
          }
          count = Number(countArg);
        }
        const existing = this.getLiveEntry(key);
        if (!existing) return RESP_NULL;
        if (existing.type !== 'list') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const listId = getListContainerId(key);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(listId, makeCtx(), (slots) => {
          const elems = slots
            .filter((s) => s.envelope?.kind === 'list_elem' && s.envelope.key === key && !isExpired(s.envelope.exp, now))
            .sort((a, b) => (a.envelope!.seq ?? 0) - (b.envelope!.seq ?? 0));

          const popped: string[] = [];
          const mutations: SlotMutation[] = [];
          const remaining = [...elems];

          for (let i = 0; i < count && remaining.length > 0; i++) {
            const target = cmd === 'LPOP' ? remaining.shift()! : remaining.pop()!;
            popped.push(target.envelope!.value ?? '');
            mutations.push({ op: 'clear', slot: target.slot });
          }

          return {
            mutations,
            result: {
              popped,
              remaining: remaining.map((r) => ({ slot: r.slot, value: r.envelope!.value ?? '', exp: r.envelope!.exp ?? null }))
            }
          };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        const rem = mutRes.result.remaining;
        if (rem.length === 0) {
          this.directory.delete(key);
        } else {
          this.directory.set(key, {
            key,
            type: 'list',
            containerId: listId,
            slots: rem.map((r) => r.slot),
            preview: `[${rem.slice(0, 4).map((r) => JSON.stringify(r.value)).join(', ')}${rem.length > 4 ? ', …' : ''}]`,
            size: rem.length,
            expiresAt: rem[0].exp,
            itemKind: 'emerald',
            revision: this.nextRev()
          });
        }

        if (mutRes.result.popped.length === 0) return RESP_NULL;
        if (countArg !== undefined) {
          return respArray(mutRes.result.popped.map((v) => respBulk(v)));
        }
        return respBulk(mutRes.result.popped[0]);
      }

      case 'LRANGE': {
        if (args.length !== 3) return respError("ERR wrong number of arguments for 'lrange' command");
        const [key, startStr, stopStr] = args;
        if (!isStrictIntegerString(startStr) || !isStrictIntegerString(stopStr)) {
          return respError('ERR value is not an integer or out of range');
        }
        const existing = this.getLiveEntry(key);
        if (!existing) return respArray([]);
        if (existing.type !== 'list') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const listId = getListContainerId(key);
        const readRes = await this.driver.readContainer(listId, makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);

        const now = Date.now();
        const elems = readRes.slots
          .filter((s) => s.envelope?.kind === 'list_elem' && s.envelope.key === key && !isExpired(s.envelope.exp, now))
          .sort((a, b) => (a.envelope!.seq ?? 0) - (b.envelope!.seq ?? 0))
          .map((s) => s.envelope!.value ?? '');

        const len = elems.length;
        let start = Number(startStr);
        let stop = Number(stopStr);
        if (start < 0) start = len + start;
        if (stop < 0) stop = len + stop;
        if (start < 0) start = 0;
        if (stop >= len) stop = len - 1;
        if (start > stop || start >= len) return respArray([]);
        return respArray(elems.slice(start, stop + 1).map((v) => respBulk(v)));
      }

      case 'LLEN': {
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'llen' command");
        const key = args[0];
        const existing = this.getLiveEntry(key);
        if (!existing) return respInt(0);
        if (existing.type !== 'list') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const readRes = await this.driver.readContainer(getListContainerId(key), makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);
        const now = Date.now();
        const count = readRes.slots.filter(
          (s) => s.envelope?.kind === 'list_elem' && s.envelope.key === key && !isExpired(s.envelope.exp, now)
        ).length;
        return respInt(count);
      }

      // ================= HASHES (Name Tags in hash-0 / hash-1 Barrels!) =================
      case 'HSET': {
        if (args.length < 3 || (args.length - 1) % 2 !== 0) {
          return respError("ERR wrong number of arguments for 'hset' command");
        }
        const key = args[0];
        const existing = this.getLiveEntry(key);
        if (existing && existing.type !== 'hash') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const pairs: Array<{ field: string; value: string }> = [];
        for (let i = 1; i < args.length; i += 2) {
          pairs.push({ field: args[i], value: args[i + 1] });
        }
        const hashId = getHashContainerId(key);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(hashId, makeCtx(), (slots) => {
          const used = new Set(slots.map((s) => s.slot));
          const fieldMap = new Map<string, { slot: number; value: string; exp: number | null }>();
          let preservedExp: number | null = null;

          for (const s of slots) {
            if (s.envelope?.kind === 'hash_field' && s.envelope.key === key && !isExpired(s.envelope.exp, now)) {
              const f = s.envelope.field ?? '';
              fieldMap.set(f, { slot: s.slot, value: s.envelope.value ?? '', exp: s.envelope.exp ?? null });
              preservedExp = s.envelope.exp ?? preservedExp;
            }
          }

          let added = 0;
          const mutations: SlotMutation[] = [];

          for (const { field, value } of pairs) {
            const prev = fieldMap.get(field);
            let targetSlot: number;
            if (prev) {
              targetSlot = prev.slot;
            } else {
              targetSlot = findFreeSlot(used);
              if (targetSlot === -1) {
                throw new Error(`ERR Minecraft barrel ${hashId} is full (27/27 slots)`);
              }
              used.add(targetSlot);
              added++;
            }
            const env: StoredRecordEnvelope = {
              v: 1,
              kind: 'hash_field',
              key,
              type: 'hash',
              field,
              value,
              exp: preservedExp,
              rev: this.nextRev()
            };
            mutations.push({ op: 'put', slot: targetSlot, item: encodeRecordToItem(env) });
            fieldMap.set(field, { slot: targetSlot, value, exp: preservedExp });
          }

          return { mutations, result: { added, fieldMap, preservedExp } };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        const entries = Array.from(mutRes.result.fieldMap.entries());
        this.directory.set(key, {
          key,
          type: 'hash',
          containerId: hashId,
          slots: entries.map(([, v]) => v.slot),
          preview: `{${entries.slice(0, 3).map(([f, v]) => `${f}: ${v.value}`).join(', ')}${entries.length > 3 ? ', …' : ''}}`,
          size: entries.length,
          expiresAt: mutRes.result.preservedExp,
          itemKind: 'name_tag',
          revision: this.revisionCounter
        });
        return respInt(mutRes.result.added);
      }

      case 'HGET': {
        if (args.length !== 2) return respError("ERR wrong number of arguments for 'hget' command");
        const [key, field] = args;
        const existing = this.getLiveEntry(key);
        if (!existing) return RESP_NULL;
        if (existing.type !== 'hash') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const readRes = await this.driver.readContainer(getHashContainerId(key), makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);
        const now = Date.now();
        const found = readRes.slots.find(
          (s) =>
            s.envelope?.kind === 'hash_field' &&
            s.envelope.key === key &&
            s.envelope.field === field &&
            !isExpired(s.envelope.exp, now)
        );
        return respBulk(found?.envelope?.value ?? null);
      }

      case 'HDEL': {
        if (args.length < 2) return respError("ERR wrong number of arguments for 'hdel' command");
        const [key, ...fields] = args;
        const existing = this.getLiveEntry(key);
        if (!existing) return respInt(0);
        if (existing.type !== 'hash') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const hashId = getHashContainerId(key);
        const fieldSet = new Set(fields);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(hashId, makeCtx(), (slots) => {
          const mutations: SlotMutation[] = [];
          const remaining: Array<{ field: string; value: string; slot: number; exp: number | null }> = [];
          let removed = 0;

          for (const s of slots) {
            if (s.envelope?.kind === 'hash_field' && s.envelope.key === key && !isExpired(s.envelope.exp, now)) {
              const f = s.envelope.field ?? '';
              if (fieldSet.has(f)) {
                mutations.push({ op: 'clear', slot: s.slot });
                removed++;
              } else {
                remaining.push({ field: f, value: s.envelope.value ?? '', slot: s.slot, exp: s.envelope.exp ?? null });
              }
            }
          }
          return { mutations, result: { removed, remaining } };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        const rem = mutRes.result.remaining;
        if (rem.length === 0) {
          this.directory.delete(key);
        } else {
          this.directory.set(key, {
            key,
            type: 'hash',
            containerId: hashId,
            slots: rem.map((r) => r.slot),
            preview: `{${rem.slice(0, 3).map((r) => `${r.field}: ${r.value}`).join(', ')}${rem.length > 3 ? ', …' : ''}}`,
            size: rem.length,
            expiresAt: rem[0].exp,
            itemKind: 'name_tag',
            revision: this.nextRev()
          });
        }
        return respInt(mutRes.result.removed);
      }

      case 'HGETALL':
      case 'HKEYS': {
        if (args.length !== 1) return respError(`ERR wrong number of arguments for '${cmd.toLowerCase()}' command`);
        const key = args[0];
        const existing = this.getLiveEntry(key);
        if (!existing) return respArray([]);
        if (existing.type !== 'hash') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const readRes = await this.driver.readContainer(getHashContainerId(key), makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);
        const now = Date.now();
        const items = readRes.slots
          .filter((s) => s.envelope?.kind === 'hash_field' && s.envelope.key === key && !isExpired(s.envelope.exp, now))
          .sort((a, b) => (a.envelope!.field ?? '').localeCompare(b.envelope!.field ?? ''));

        if (cmd === 'HKEYS') {
          return respArray(items.map((i) => respBulk(i.envelope!.field ?? '')));
        }
        const flat: RespValue[] = [];
        for (const i of items) {
          flat.push(respBulk(i.envelope!.field ?? ''), respBulk(i.envelope!.value ?? ''));
        }
        return respArray(flat);
      }

      // ================= SETS (Amethyst Shards in set-0 / set-1) =================
      case 'SADD': {
        if (args.length < 2) return respError("ERR wrong number of arguments for 'sadd' command");
        const [key, ...members] = args;
        const existing = this.getLiveEntry(key);
        if (existing && existing.type !== 'set') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const setId = getSetContainerId(key);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(setId, makeCtx(), (slots) => {
          const used = new Set(slots.map((s) => s.slot));
          const memberMap = new Map<string, { slot: number; exp: number | null }>();
          let preservedExp: number | null = null;

          for (const s of slots) {
            if (s.envelope?.kind === 'set_member' && s.envelope.key === key && !isExpired(s.envelope.exp, now)) {
              const m = s.envelope.value ?? '';
              memberMap.set(m, { slot: s.slot, exp: s.envelope.exp ?? null });
              preservedExp = s.envelope.exp ?? preservedExp;
            }
          }

          let added = 0;
          const mutations: SlotMutation[] = [];

          for (const member of members) {
            if (memberMap.has(member)) continue;
            const free = findFreeSlot(used);
            if (free === -1) {
              throw new Error(`ERR Minecraft container ${setId} is full (27/27 slots)`);
            }
            used.add(free);
            added++;
            const env: StoredRecordEnvelope = {
              v: 1,
              kind: 'set_member',
              key,
              type: 'set',
              value: member,
              exp: preservedExp,
              rev: this.nextRev()
            };
            mutations.push({ op: 'put', slot: free, item: encodeRecordToItem(env) });
            memberMap.set(member, { slot: free, exp: preservedExp });
          }

          return { mutations, result: { added, memberMap, preservedExp } };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        const entries = Array.from(mutRes.result.memberMap.entries());
        this.directory.set(key, {
          key,
          type: 'set',
          containerId: setId,
          slots: entries.map(([, v]) => v.slot),
          preview: `{${entries.slice(0, 4).map(([m]) => m).join(', ')}${entries.length > 4 ? ', …' : ''}}`,
          size: entries.length,
          expiresAt: mutRes.result.preservedExp,
          itemKind: 'amethyst_shard',
          revision: this.revisionCounter
        });
        return respInt(mutRes.result.added);
      }

      case 'SREM': {
        if (args.length < 2) return respError("ERR wrong number of arguments for 'srem' command");
        const [key, ...members] = args;
        const existing = this.getLiveEntry(key);
        if (!existing) return respInt(0);
        if (existing.type !== 'set') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const setId = getSetContainerId(key);
        const remSet = new Set(members);
        const now = Date.now();
        const mutRes = await this.driver.mutateContainer(setId, makeCtx(), (slots) => {
          const mutations: SlotMutation[] = [];
          const remaining: Array<{ member: string; slot: number; exp: number | null }> = [];
          let removed = 0;

          for (const s of slots) {
            if (s.envelope?.kind === 'set_member' && s.envelope.key === key && !isExpired(s.envelope.exp, now)) {
              const m = s.envelope.value ?? '';
              if (remSet.has(m)) {
                mutations.push({ op: 'clear', slot: s.slot });
                removed++;
              } else {
                remaining.push({ member: m, slot: s.slot, exp: s.envelope.exp ?? null });
              }
            }
          }
          return { mutations, result: { removed, remaining } };
        });
        addTiming(mutRes.timing);
        this.updateContainerCache(mutRes.snapshot);

        const rem = mutRes.result.remaining;
        if (rem.length === 0) {
          this.directory.delete(key);
        } else {
          this.directory.set(key, {
            key,
            type: 'set',
            containerId: setId,
            slots: rem.map((r) => r.slot),
            preview: `{${rem.slice(0, 4).map((r) => r.member).join(', ')}${rem.length > 4 ? ', …' : ''}}`,
            size: rem.length,
            expiresAt: rem[0].exp,
            itemKind: 'amethyst_shard',
            revision: this.nextRev()
          });
        }
        return respInt(mutRes.result.removed);
      }

      case 'SMEMBERS': {
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'smembers' command");
        const key = args[0];
        const existing = this.getLiveEntry(key);
        if (!existing) return respArray([]);
        if (existing.type !== 'set') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const readRes = await this.driver.readContainer(getSetContainerId(key), makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);
        const now = Date.now();
        const members = readRes.slots
          .filter((s) => s.envelope?.kind === 'set_member' && s.envelope.key === key && !isExpired(s.envelope.exp, now))
          .map((s) => s.envelope!.value ?? '')
          .sort();
        return respArray(members.map((m) => respBulk(m)));
      }

      case 'SISMEMBER': {
        if (args.length !== 2) return respError("ERR wrong number of arguments for 'sismember' command");
        const [key, member] = args;
        const existing = this.getLiveEntry(key);
        if (!existing) return respInt(0);
        if (existing.type !== 'set') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const readRes = await this.driver.readContainer(getSetContainerId(key), makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);
        const now = Date.now();
        const exists = readRes.slots.some(
          (s) =>
            s.envelope?.kind === 'set_member' &&
            s.envelope.key === key &&
            s.envelope.value === member &&
            !isExpired(s.envelope.exp, now)
        );
        return respInt(exists ? 1 : 0);
      }

      case 'SCARD': {
        if (args.length !== 1) return respError("ERR wrong number of arguments for 'scard' command");
        const key = args[0];
        const existing = this.getLiveEntry(key);
        if (!existing) return respInt(0);
        if (existing.type !== 'set') {
          return respError('WRONGTYPE Operation against a key holding the wrong kind of value');
        }
        const readRes = await this.driver.readContainer(getSetContainerId(key), makeCtx());
        addTiming(readRes.timing);
        this.updateContainerCache(readRes.snapshot);
        const now = Date.now();
        const count = readRes.slots.filter(
          (s) => s.envelope?.kind === 'set_member' && s.envelope.key === key && !isExpired(s.envelope.exp, now)
        ).length;
        return respInt(count);
      }

      default:
        return respError(`ERR unknown command '${argv[0]}'`);
    }
  }

  private async setStringPhysical(
    key: string,
    value: string,
    expiresAt: number | null,
    ctx: PhysicalOpContext,
    addTiming: (t: PhysicalOpTiming) => void
  ): Promise<void> {
    const existing = this.directory.get(key);
    if (existing && existing.type !== 'string') {
      await this.deleteKeyPhysical(key, ctx, addTiming);
    }

    const bucketId = getBucketContainerId(key);
    const rev = this.nextRev();

    // Large value -> Book & Quill in overflow-0 + Compass pointer in bucket
    if (Buffer.byteLength(value, 'utf8') > LARGE_VALUE_THRESHOLD) {
      const bookEnv: StoredRecordEnvelope = {
        v: 1,
        kind: 'overflow_book',
        key,
        type: 'string',
        value,
        exp: expiresAt,
        rev
      };
      const bookItem = encodeRecordToItem(bookEnv);

      const overflowRes = await this.driver.mutateContainer('overflow-0', ctx, (slots) => {
        const used = new Set(slots.map((s) => s.slot));
        const prev = slots.find((s) => s.envelope?.kind === 'overflow_book' && s.envelope.key === key);
        const targetSlot = prev ? prev.slot : findFreeSlot(used);
        if (targetSlot === -1) {
          throw new Error('ERR Minecraft OVERFLOW chest is full (27/27 books)');
        }
        return {
          mutations: [{ op: 'put', slot: targetSlot, item: bookItem }],
          result: targetSlot
        };
      });
      addTiming(overflowRes.timing);
      this.updateContainerCache(overflowRes.snapshot);

      const ptrEnv: StoredRecordEnvelope = {
        v: 1,
        kind: 'overflow_ptr',
        key,
        type: 'string',
        exp: expiresAt,
        rev,
        ptrContainerId: 'overflow-0',
        ptrSlot: overflowRes.result
      };
      const ptrItem = encodeRecordToItem(ptrEnv);

      const bucketRes = await this.driver.mutateContainer(bucketId, ctx, (slots) => {
        const used = new Set(slots.map((s) => s.slot));
        const prev = slots.find((s) => s.envelope?.key === key);
        const targetSlot = prev ? prev.slot : findFreeSlot(used);
        if (targetSlot === -1) {
          throw new Error(`ERR Minecraft container ${bucketId} is full (27/27 slots)`);
        }
        return {
          mutations: [{ op: 'put', slot: targetSlot, item: ptrItem }],
          result: targetSlot
        };
      });
      addTiming(bucketRes.timing);
      this.updateContainerCache(bucketRes.snapshot);

      this.directory.set(key, {
        key,
        type: 'string',
        containerId: bucketId,
        slots: [bucketRes.result],
        preview: previewText(value),
        size: Buffer.byteLength(value, 'utf8'),
        expiresAt,
        itemKind: 'writable_book',
        overflowContainerId: 'overflow-0',
        overflowSlot: overflowRes.result,
        revision: rev
      });
      return;
    }

    // Normal string or integer -> Paper or Gold Nugget directly in hash-bucket chest
    if (existing?.overflowContainerId && typeof existing.overflowSlot === 'number') {
      const clearOverflow = await this.driver.mutateContainer(existing.overflowContainerId, ctx, (slots) => {
        const prev = slots.find((s) => s.envelope?.kind === 'overflow_book' && s.envelope.key === key);
        return {
          mutations: prev ? [{ op: 'clear', slot: prev.slot }] : [],
          result: true
        };
      });
      addTiming(clearOverflow.timing);
      this.updateContainerCache(clearOverflow.snapshot);
    }

    const env: StoredRecordEnvelope = {
      v: 1,
      kind: 'string',
      key,
      type: 'string',
      value,
      exp: expiresAt,
      rev
    };
    const encoded = encodeRecordToItem(env);
    const visual = selectVisualItem(env);

    const bucketRes = await this.driver.mutateContainer(bucketId, ctx, (slots) => {
      const used = new Set(slots.map((s) => s.slot));
      const prev = slots.find((s) => s.envelope?.key === key);
      const targetSlot = prev ? prev.slot : findFreeSlot(used);
      if (targetSlot === -1) {
        throw new Error(`ERR Minecraft container ${bucketId} is full (27/27 slots)`);
      }
      return {
        mutations: [{ op: 'put', slot: targetSlot, item: encoded }],
        result: targetSlot
      };
    });
    addTiming(bucketRes.timing);
    this.updateContainerCache(bucketRes.snapshot);

    this.directory.set(key, {
      key,
      type: 'string',
      containerId: bucketId,
      slots: [bucketRes.result],
      preview: previewText(value),
      size: Buffer.byteLength(value, 'utf8'),
      expiresAt,
      itemKind: visual.itemName,
      revision: rev
    });
  }

  private async getStringPhysical(
    key: string,
    ctx: PhysicalOpContext,
    addTiming: (t: PhysicalOpTiming) => void
  ): Promise<string | null> {
    const bucketId = getBucketContainerId(key);
    const readRes = await this.driver.readContainer(bucketId, ctx);
    addTiming(readRes.timing);
    this.updateContainerCache(readRes.snapshot);

    const slot = readRes.slots.find((s) => s.envelope?.key === key);
    if (!slot?.envelope) {
      this.directory.delete(key);
      return null;
    }

    if (isExpired(slot.envelope.exp)) {
      await this.deleteKeyPhysical(key, ctx, addTiming);
      return null;
    }

    if (slot.envelope.kind === 'overflow_ptr' && typeof slot.envelope.ptrSlot === 'number') {
      const overflowId = slot.envelope.ptrContainerId ?? 'overflow-0';
      const bookRead = await this.driver.readContainer(overflowId, ctx);
      addTiming(bookRead.timing);
      this.updateContainerCache(bookRead.snapshot);
      const bookSlot = bookRead.slots.find(
        (s) => s.slot === slot.envelope!.ptrSlot && s.envelope?.kind === 'overflow_book'
      );
      return bookSlot?.envelope?.value ?? null;
    }

    return slot.envelope.value ?? null;
  }

  private async deleteKeyPhysical(
    key: string,
    ctx: PhysicalOpContext,
    addTiming: (t: PhysicalOpTiming) => void
  ): Promise<boolean> {
    const entry = this.directory.get(key);
    const containerId = entry ? entry.containerId : getBucketContainerId(key);
    let existed = false;

    const mutRes = await this.driver.mutateContainer(containerId, ctx, (slots) => {
      const mutations: SlotMutation[] = [];
      let overflowRef: { containerId: string; slot: number } | null = null;
      for (const s of slots) {
        if (s.envelope?.key === key) {
          mutations.push({ op: 'clear', slot: s.slot });
          if (s.envelope.kind === 'overflow_ptr' && typeof s.envelope.ptrSlot === 'number') {
            overflowRef = {
              containerId: s.envelope.ptrContainerId ?? 'overflow-0',
              slot: s.envelope.ptrSlot
            };
          }
        }
      }
      return { mutations, result: { count: mutations.length, overflowRef } };
    });
    addTiming(mutRes.timing);
    this.updateContainerCache(mutRes.snapshot);
    if (mutRes.result.count > 0) existed = true;

    const ov = mutRes.result.overflowRef ??
      (entry?.overflowContainerId && typeof entry.overflowSlot === 'number'
        ? { containerId: entry.overflowContainerId, slot: entry.overflowSlot }
        : null);

    if (ov) {
      const ovRes = await this.driver.mutateContainer(ov.containerId, ctx, (slots) => {
        const prev = slots.find((s) => s.slot === ov.slot && s.envelope?.key === key);
        return {
          mutations: prev ? [{ op: 'clear', slot: prev.slot }] : [],
          result: true
        };
      });
      addTiming(ovRes.timing);
      this.updateContainerCache(ovRes.snapshot);
    }

    this.directory.delete(key);
    return existed;
  }

  private pruneExpiredFromDirectory(): void {
    const now = Date.now();
    for (const [k, entry] of this.directory) {
      if (isExpired(entry.expiresAt, now)) {
        this.directory.delete(k);
      }
    }
  }

  private getLiveEntry(key: string): DirectoryEntry | undefined {
    const entry = this.directory.get(key);
    if (!entry) return undefined;
    if (isExpired(entry.expiresAt)) {
      this.directory.delete(key);
      return undefined;
    }
    return entry;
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

  /**
   * Exports all authoritative database records directly from Minecraft containers as JSON or RESP commands.
   */
  async exportData(format: 'json' | 'resp'): Promise<string> {
    await this.reconstructFromMinecraft();
    const records: Record<string, { type: RedisDataType; value: unknown; expiresAt: number | null }> = {};
    const respLines: string[] = [];

    for (const entry of this.directory.values()) {
      const snap = this.containerCache.get(entry.containerId);
      if (!snap) continue;

      if (entry.type === 'string') {
        const res = await this.executeArgv(['GET', entry.key], '__export__');
        const val = res.resp.kind === 'bulk' ? res.resp.value : null;
        if (val !== null) {
          records[entry.key] = { type: 'string', value: val, expiresAt: entry.expiresAt };
          respLines.push(encodeRespCommand(['SET', entry.key, val]));
        }
      } else if (entry.type === 'list') {
        const res = await this.executeArgv(['LRANGE', entry.key, '0', '-1'], '__export__');
        const arr = res.resp.kind === 'array' && res.resp.value
          ? res.resp.value.map((x) => (x.kind === 'bulk' ? x.value ?? '' : ''))
          : [];
        records[entry.key] = { type: 'list', value: arr, expiresAt: entry.expiresAt };
        if (arr.length > 0) respLines.push(encodeRespCommand(['RPUSH', entry.key, ...arr]));
      } else if (entry.type === 'hash') {
        const res = await this.executeArgv(['HGETALL', entry.key], '__export__');
        const obj: Record<string, string> = {};
        const flatArgs: string[] = [];
        if (res.resp.kind === 'array' && res.resp.value) {
          const items: RespValue[] = res.resp.value;
          for (let i = 0; i < items.length; i += 2) {
            const fk = items[i];
            const fv = items[i + 1];
            const f = fk && fk.kind === 'bulk' ? (fk.value ?? '') : '';
            const v = fv && fv.kind === 'bulk' ? (fv.value ?? '') : '';
            obj[f] = v;
            flatArgs.push(f, v);
          }
        }
        records[entry.key] = { type: 'hash', value: obj, expiresAt: entry.expiresAt };
        if (flatArgs.length > 0) respLines.push(encodeRespCommand(['HSET', entry.key, ...flatArgs]));
      } else if (entry.type === 'set') {
        const res = await this.executeArgv(['SMEMBERS', entry.key], '__export__');
        const arr = res.resp.kind === 'array' && res.resp.value
          ? res.resp.value.map((x) => (x.kind === 'bulk' ? x.value ?? '' : ''))
          : [];
        records[entry.key] = { type: 'set', value: arr, expiresAt: entry.expiresAt };
        if (arr.length > 0) respLines.push(encodeRespCommand(['SADD', entry.key, ...arr]));
      }

      if (entry.expiresAt) {
        const remSec = Math.max(1, Math.ceil((entry.expiresAt - Date.now()) / 1000));
        respLines.push(encodeRespCommand(['EXPIRE', entry.key, String(remSec)]));
      }
    }

    if (format === 'resp') {
      return respLines.join('');
    }
    return JSON.stringify(
      {
        dbId: this.dbId,
        regionIndex: this.regionIndex,
        exportedAt: new Date().toISOString(),
        expiresAt: new Date(this.expiresAt).toISOString(),
        records
      },
      null,
      2
    );
  }

  getKeySummaries(): KeyRecordSummary[] {
    this.pruneExpiredFromDirectory();
    const now = Date.now();
    const out: KeyRecordSummary[] = [];
    for (const entry of this.directory.values()) {
      const containerSpec = this.blueprint.containers.find((c) => c.id === entry.containerId);
      out.push({
        key: entry.key,
        type: entry.type,
        preview: entry.preview,
        size: entry.size,
        ttlMs: entry.expiresAt ? Math.max(0, entry.expiresAt - now) : null,
        expiresAt: entry.expiresAt,
        containerId: entry.containerId,
        containerPos: containerSpec?.pos ?? { x: 0, y: 0, z: 0 },
        slots: entry.slots,
        itemKind: entry.itemKind,
        overflowContainerId: entry.overflowContainerId,
        revision: entry.revision
      });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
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
        totalCommands: this.totalCommands,
        reconstructions: this.reconstructions,
        activeWorkers: workers.length
      }
    };
  }
}
