import type { RedisDataType, RoomBlueprint } from '@redisnt/shared';
import type { LockMode, LockRequest } from '../storage/resourceLocks.js';
import { chestsFor, elementsOf, PlacementPlan, type Chunk } from '../storage/placement.js';
import type { StoredRecordEnvelope } from '../storage/itemCodec.js';
import type { DecodedSlot } from '../storage/storageInterface.js';
import type { Directory } from './directory.js';
import { wrongType } from './errors.js';
import {
  EMPTY_VALUE,
  fromElements,
  isEmptyCollection,
  toElements,
  type Elements,
  type RedisValue,
  type ValueByType
} from './values.js';

export const keyLock = (key: string) => `key:${key}`;
export const chestLock = (containerId: string) => `chest:${containerId}`;

/**
 * Thrown when a command touches a key or chest its transaction does not hold yet. The executor
 * fetches it and runs the command again from the start. Nothing has been written at that point,
 * so a restart is invisible, and commands never have to declare up front what they will touch.
 */
export class MissingResources extends Error {
  constructor(readonly resources: LockRequest) {
    super('transaction needs more resources');
  }
}

interface WorkingKey {
  /** As found in the chests. Null if the key did not exist. */
  before: { type: RedisDataType; chunks: Chunk[]; expireAt: number | null } | null;
  /** Null once deleted. */
  current: RedisValue | null;
  expireAt: number | null;
  written: boolean;
}

export interface CommitPlan {
  writes: Map<string, Array<{ slot: number; env: StoredRecordEnvelope | null }>>;
  touchedKeys: string[];
  /** Brings the directory in line with the chests. Call once the writes are in place. */
  updateDirectory: () => void;
}

/**
 * One transaction's private, synchronous view of the database. Reads come from the chests the
 * transaction holds, writes stay here until `plan()` turns them into items to move.
 */
export class Keyspace {
  private readonly working = new Map<string, WorkingKey>();
  private readonly ghosts = new Set<string>();

  constructor(
    private readonly directory: Directory,
    private readonly blueprint: RoomBlueprint,
    private readonly held: LockRequest,
    private readonly chests: ReadonlyMap<string, DecodedSlot[]>,
    private readonly nextRev: () => number,
    readonly now: number
  ) {}

  // ---------------------------------------------------------------- reading

  /** Type and expiry, answered by the directory without a walk. */
  peek(key: string): { type: RedisDataType; expireAt: number | null } | undefined {
    this.require(keyLock(key), 'shared');
    const known = this.working.get(key);
    if (known) return known.current ? { type: known.current.type, expireAt: known.expireAt } : undefined;
    return this.directory.get(key, this.now);
  }

  exists(key: string): boolean {
    return this.peek(key) !== undefined;
  }

  /** The value for reading only. A missing key still sends a bot to look in its chest. */
  read<T extends RedisDataType>(key: string, type: T): ValueByType[T] | undefined {
    const info = this.peek(key);
    if (!info) {
      if (!this.working.has(key)) this.openHome(key, type, 'shared');
      return undefined;
    }
    if (info.type !== type) throw wrongType();
    return this.load(key, 'shared')?.value as ValueByType[T] | undefined;
  }

  readAny(key: string): RedisValue | undefined {
    return this.exists(key) ? this.load(key, 'shared') : undefined;
  }

  keys(): Iterable<string> {
    const names = new Set(this.directory.liveKeys(this.now));
    for (const [key, w] of this.working) {
      if (w.current) names.add(key);
      else names.delete(key);
    }
    return names;
  }

  /**
   * Asks for everything many keys need in one go. Without it a command over the whole keyspace
   * would restart once per key.
   */
  claim(keys: Iterable<string>, mode: LockMode, withValues: boolean): void {
    const resources: string[] = [];
    for (const key of keys) {
      resources.push(keyLock(key));
      const entry = withValues ? this.directory.get(key, this.now) : undefined;
      for (const { containerId } of entry?.places ?? []) resources.push(chestLock(containerId));
      if (entry?.book) resources.push(chestLock(entry.book.containerId));
    }
    this.requireAll(resources, mode);
  }

  // ---------------------------------------------------------------- writing

  /**
   * The live value for changing in place, or undefined if the key does not exist. Validate
   * arguments first: a command that throws after changing something keeps that change.
   */
  modify<T extends RedisDataType>(key: string, type: T): ValueByType[T] | undefined {
    this.require(keyLock(key), 'exclusive');
    const info = this.peek(key);
    if (!info) {
      if (!this.working.has(key)) this.openHome(key, type, 'exclusive');
      return undefined;
    }
    if (info.type !== type) throw wrongType();
    const v = this.load(key, 'exclusive');
    if (!v) return undefined;
    this.working.get(key)!.written = true;
    return v.value as ValueByType[T];
  }

  /** Like `modify`, creating an empty value first if needed. An empty collection is never stored. */
  upsert<T extends RedisDataType>(key: string, type: T): ValueByType[T] {
    const existing = this.modify(key, type);
    if (existing !== undefined) return existing;
    this.put(key, { type, value: EMPTY_VALUE[type]() } as RedisValue);
    return this.working.get(key)!.current!.value as ValueByType[T];
  }

  /** Replaces the key whatever its type was. Drops the expiry unless one is given. */
  put(key: string, v: RedisValue, expireAt: number | null = null): void {
    this.require(keyLock(key), 'exclusive');
    if (this.exists(key)) this.load(key, 'exclusive');
    if (!this.working.get(key)?.before) this.openHome(key, v.type, 'exclusive');
    const before = this.working.get(key)?.before ?? null;
    this.working.set(key, { before, current: v, expireAt, written: true });
  }

  putString(key: string, value: string, expireAt: number | null = null): void {
    this.put(key, { type: 'string', value }, expireAt);
  }

  setExpiry(key: string, expireAt: number | null): boolean {
    this.require(keyLock(key), 'exclusive');
    if (!this.exists(key) || !this.load(key, 'exclusive')) return false;
    const w = this.working.get(key)!;
    w.expireAt = expireAt;
    w.written = true;
    return true;
  }

  delete(key: string): boolean {
    this.require(keyLock(key), 'exclusive');
    if (!this.exists(key) || !this.load(key, 'exclusive')) return false;
    const w = this.working.get(key)!;
    w.current = null;
    w.written = true;
    return true;
  }

  /** Runs between commands of one transaction: a collection emptied by the last one is gone. */
  settle(): void {
    for (const w of this.working.values()) {
      if (w.written && w.current && (isEmptyCollection(w.current) || this.expired(w))) w.current = null;
    }
  }

  // ---------------------------------------------------------------- committing

  plan(): CommitPlan {
    const plan = new PlacementPlan(this.blueprint, (id) => this.open(id, 'exclusive'), this.nextRev, this.now);
    const updates: Array<() => void> = [];
    const touchedKeys: string[] = [];
    // Deletions first, so the slots they free are there for the keys that follow.
    const changed = Array.from(this.working).filter(([, w]) => w.written && (w.before || w.current));
    changed.sort(([, a], [, b]) => Number(a.current !== null) - Number(b.current !== null));
    for (const [key, w] of changed) {
      const { current, expireAt } = w;
      const chunks = plan.store(
        key,
        w.before,
        current && {
          type: current.type,
          elements: toElements(current),
          expireAt,
          expiryChanged: expireAt !== (w.before?.expireAt ?? null)
        }
      );
      touchedKeys.push(key);
      updates.push(() =>
        current
          ? this.directory.record(key, current, expireAt, chunks, this.nextRev())
          : this.directory.delete(key)
      );
    }
    return {
      writes: plan.mutations(),
      touchedKeys: [...touchedKeys, ...this.ghosts],
      updateDirectory: () => {
        for (const key of this.ghosts) if (!this.working.get(key)?.current) this.directory.delete(key);
        for (const update of updates) update();
      }
    };
  }

  // ---------------------------------------------------------------- internals

  private load(key: string, mode: LockMode): RedisValue | undefined {
    const known = this.working.get(key);
    if (known && (mode === 'shared' || !known.before)) return known.current ?? undefined;

    const entry = this.directory.get(key, this.now);
    if (!entry) return known?.current ?? undefined;
    const ids = new Set(entry.places.map((p) => p.containerId));
    if (entry.book) ids.add(entry.book.containerId);
    this.requireAll(Array.from(ids, chestLock), mode);
    if (known) return known.current ?? undefined;

    const chunks: Chunk[] = [];
    for (const containerId of ids) {
      for (const s of this.open(containerId, mode)) {
        if (s.envelope?.key !== key || s.envelope.type !== entry.type || s.envelope.kind === 'overflow_book') continue;
        const chunk = this.readChunk(containerId, s, mode);
        if (chunk) chunks.push(chunk);
      }
    }
    if (chunks.length === 0) {
      // Someone took the items out of the chest. Then the data is gone: the chest is the database.
      this.ghosts.add(key);
      this.working.set(key, { before: null, current: null, expireAt: null, written: false });
      return undefined;
    }
    const elements: Elements = new Map(chunks.flatMap((c) => [...c.elements]));
    const current = fromElements(entry.type, elements);
    this.working.set(key, {
      before: { type: entry.type, chunks, expireAt: entry.expireAt },
      current,
      expireAt: entry.expireAt,
      written: false
    });
    return current;
  }

  private readChunk(containerId: string, s: DecodedSlot, mode: LockMode): Chunk | null {
    const env = s.envelope!;
    if (env.kind !== 'overflow_ptr') return { containerId, slot: s.slot, elements: new Map(elementsOf(env)) };
    const book = { containerId: env.ptrContainerId!, slot: env.ptrSlot! };
    const page = this.open(book.containerId, mode).find((b) => b.slot === book.slot)?.envelope;
    if (page?.kind !== 'overflow_book' || page.key !== env.key) return null;
    return { containerId, slot: s.slot, elements: new Map(elementsOf(page)), book };
  }

  private openHome(key: string, type: RedisDataType, mode: LockMode): void {
    this.open(chestsFor(type, key, this.blueprint)[0], mode);
  }

  private open(containerId: string, mode: LockMode): DecodedSlot[] {
    this.require(chestLock(containerId), mode);
    const slots = this.chests.get(containerId);
    if (!slots) throw new MissingResources(new Map([[chestLock(containerId), mode]]));
    return slots;
  }

  private require(resource: string, mode: LockMode): void {
    this.requireAll([resource], mode);
  }

  private requireAll(resources: string[], mode: LockMode): void {
    const missing = resources.filter((r) => {
      const held = this.held.get(r);
      return !held || (mode === 'exclusive' && held === 'shared');
    });
    if (missing.length > 0) throw new MissingResources(new Map(missing.map((r) => [r, mode])));
  }

  private expired(w: WorkingKey): boolean {
    return w.expireAt !== null && w.expireAt <= this.now;
  }
}
