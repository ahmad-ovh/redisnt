import type { ContainerRole, RedisDataType, RoomBlueprint } from '@redisnt/shared';
import { outOfMemory, RedisError } from '../redis/errors.js';
import type { Elements } from '../redis/values.js';
import { encodeRecordToItem, fnv1a32, LARGE_VALUE_THRESHOLD, type StoredRecordEnvelope } from './itemCodec.js';
import type { DecodedSlot, SlotMutation } from './storageInterface.js';

export const CHEST_SLOTS = 27;

/** Small collections get an item per element, which is what makes a chest readable in the game. */
const LOOSE_ELEMENTS = 16;
/** A bundle is one stack, and its stack size shows how many elements it holds. */
const BUNDLE_ELEMENTS = 64;
const BUNDLE_BYTES = 16 * 1024;
/** Far below the 2 MB at which Minecraft disconnects a client over a single packet. */
export const MAX_ITEM_BYTES = 256 * 1024;

const ROLE_OF: Record<RedisDataType, ContainerRole> = {
  string: 'bucket',
  list: 'list',
  hash: 'hash',
  set: 'set',
  zset: 'zset',
  stream: 'stream'
};

/** Where a key may live, best first: its home chest by hash, then the others of the same kind. */
export function chestsFor(type: RedisDataType, key: string, blueprint: RoomBlueprint): string[] {
  const ids = blueprint.containers.filter((c) => c.role === ROLE_OF[type]).map((c) => c.id);
  const home = fnv1a32(key) % ids.length;
  return [...ids.slice(home), ...ids.slice(0, home)];
}

/** One item in a chest, and the elements of its key that it holds. */
export interface Chunk {
  containerId: string;
  slot: number;
  elements: Elements;
  /** Long strings live in a book elsewhere; the bucket then only holds a compass to it. */
  book?: { containerId: string; slot: number };
}

export function elementsOf(env: StoredRecordEnvelope): Array<[id: string, data: string]> {
  switch (env.kind) {
    case 'string':
    case 'overflow_book':
      return [['', env.value ?? '']];
    case 'list_elem':
      return [[String(env.seq ?? 0), env.value ?? '']];
    case 'hash_field':
      return [[env.field ?? '', env.value ?? '']];
    case 'set_member':
      return [[env.value ?? '', '']];
    case 'zset_member':
      return [[env.value ?? '', env.field ?? '0']];
    case 'stream_item':
      return [[env.field ?? '', env.value ?? '']];
    case 'bundle':
      return env.elements ?? [];
    default:
      return [];
  }
}

function toEnvelope(
  key: string,
  type: RedisDataType,
  elements: Elements,
  exp: number | null,
  rev: number
): StoredRecordEnvelope {
  const base = { v: 2, key, type, exp, rev } as const;
  if (elements.size !== 1) return { ...base, kind: 'bundle', elements: [...elements] };
  const [[id, data]] = elements;
  switch (type) {
    case 'string':
      return { ...base, kind: 'string', value: data };
    case 'list':
      return { ...base, kind: 'list_elem', seq: Number(id), value: data };
    case 'hash':
      return { ...base, kind: 'hash_field', field: id, value: data };
    case 'set':
      return { ...base, kind: 'set_member', value: id };
    case 'zset':
      return { ...base, kind: 'zset_member', value: id, field: data };
    case 'stream':
      return { ...base, kind: 'stream_item', field: id, value: data };
  }
}

const sizeOf = (elements: Elements): number => {
  let bytes = 0;
  for (const [id, data] of elements) bytes += id.length + data.length;
  return bytes;
};

/**
 * Turns the changes of one transaction into slot writes. It works on the chests the transaction
 * has open, and asks for more through `openChest` when a key does not fit where it was.
 */
export class PlacementPlan {
  private readonly free = new Map<string, Set<number>>();
  private readonly writes = new Map<string, Map<number, StoredRecordEnvelope | null>>();

  constructor(
    private readonly blueprint: RoomBlueprint,
    /** Returns the slots of a chest the transaction holds, or throws to fetch it first. */
    private readonly openChest: (containerId: string) => DecodedSlot[],
    private readonly nextRev: () => number,
    private readonly now: number
  ) {}

  /** Records the new state of `key` and returns where its items end up. `after` null deletes it. */
  store(
    key: string,
    before: { type: RedisDataType; chunks: Chunk[] } | null,
    after: { type: RedisDataType; elements: Elements; expireAt: number | null; expiryChanged: boolean } | null
  ): Chunk[] {
    const reusable = before && after && before.type === after.type ? before.chunks : [];
    if (before && reusable.length === 0) for (const chunk of before.chunks) this.clear(chunk);
    if (!after) return [];

    const { type, elements, expireAt } = after;
    const chunks: Array<Partial<Chunk> & { elements: Elements; dirty: boolean }> = [];
    const missing = new Map(elements);
    for (const chunk of reusable) {
      const kept: Elements = new Map();
      let dirty = after.expiryChanged;
      for (const [id, data] of chunk.elements) {
        const next = missing.get(id);
        missing.delete(id);
        if (next === undefined) dirty = true;
        else {
          kept.set(id, next);
          if (next !== data) dirty = true;
        }
      }
      if (kept.size === 0) this.clear(chunk);
      else chunks.push({ ...chunk, elements: kept, dirty });
    }

    const loose = elements.size <= LOOSE_ELEMENTS;
    for (const [id, data] of missing) {
      const roomy = loose ? undefined : chunks.find((c) => fits(c.elements, id, data));
      if (roomy) {
        roomy.elements.set(id, data);
        roomy.dirty = true;
      } else {
        chunks.push({ elements: new Map([[id, data]]), dirty: true });
      }
    }

    const homes = chestsFor(type, key, this.blueprint);
    const home = chunks.find((c) => c.containerId)?.containerId ?? homes[0];
    const homeless = chunks.filter((c) => c.slot === undefined).length;
    if (homeless > this.freeSlots(home).size && chunks.length > 1) {
      return this.repack(key, type, elements, expireAt, reusable, homes);
    }
    return chunks.map((chunk) => {
      if (chunk.slot !== undefined && !chunk.dirty) return chunk as Chunk;
      const at =
        chunk.slot === undefined ? this.allocate([home, ...homes]) : { containerId: chunk.containerId!, slot: chunk.slot };
      return this.write(key, type, chunk.elements, expireAt, at, chunk.book);
    });
  }

  /** Slot writes per chest. Chests that end up unchanged are left out. */
  mutations(): Map<string, Array<{ slot: number; env: StoredRecordEnvelope | null }>> {
    const out = new Map<string, Array<{ slot: number; env: StoredRecordEnvelope | null }>>();
    for (const [containerId, slots] of this.writes) {
      const list = Array.from(slots, ([slot, env]) => ({ slot, env }));
      if (list.length > 0) out.set(containerId, this.sweepExpired(containerId, list));
    }
    return out;
  }

  /** Out of slots: rebuild the key as the fewest possible stacks. */
  private repack(
    key: string,
    type: RedisDataType,
    elements: Elements,
    expireAt: number | null,
    old: Chunk[],
    homes: string[]
  ): Chunk[] {
    for (const chunk of old) this.clear(chunk);
    const stacks: Elements[] = [];
    for (const [id, data] of elements) {
      const last = stacks.at(-1);
      if (last && fits(last, id, data)) last.set(id, data);
      else stacks.push(new Map([[id, data]]));
    }
    return stacks.map((stack) => this.write(key, type, stack, expireAt, this.allocate(homes)));
  }

  private write(
    key: string,
    type: RedisDataType,
    elements: Elements,
    expireAt: number | null,
    at: { containerId: string; slot: number },
    book?: Chunk['book']
  ): Chunk {
    const rev = this.nextRev();
    if (sizeOf(elements) > MAX_ITEM_BYTES) {
      throw new RedisError(`ERR value is too big for one Minecraft item (${MAX_ITEM_BYTES / 1024} KB)`);
    }
    if (type !== 'string' || elements.get('')!.length <= LARGE_VALUE_THRESHOLD) {
      if (book) this.put(book.containerId, book.slot, null);
      this.put(at.containerId, at.slot, toEnvelope(key, type, elements, expireAt, rev));
      return { ...at, elements };
    }
    const shelf = book ?? this.allocate(this.blueprint.containers.filter((c) => c.role === 'overflow').map((c) => c.id));
    const base = { v: 2, key, type, exp: expireAt, rev } as const;
    this.put(shelf.containerId, shelf.slot, { ...base, kind: 'overflow_book', value: elements.get('')! });
    this.put(at.containerId, at.slot, {
      ...base,
      kind: 'overflow_ptr',
      ptrContainerId: shelf.containerId,
      ptrSlot: shelf.slot
    });
    return { ...at, elements, book: shelf };
  }

  private clear(chunk: Chunk): void {
    this.put(chunk.containerId, chunk.slot, null);
    if (chunk.book) this.put(chunk.book.containerId, chunk.book.slot, null);
  }

  private put(containerId: string, slot: number, env: StoredRecordEnvelope | null): void {
    const free = this.freeSlots(containerId);
    if (env) free.delete(slot);
    else free.add(slot);
    let slots = this.writes.get(containerId);
    if (!slots) this.writes.set(containerId, (slots = new Map()));
    slots.set(slot, env);
  }

  private allocate(candidates: string[]): { containerId: string; slot: number } {
    for (const containerId of candidates) {
      const free = this.freeSlots(containerId);
      if (free.size === 0) continue;
      const slot = Math.min(...free);
      free.delete(slot);
      return { containerId, slot };
    }
    throw outOfMemory(candidates[0]);
  }

  private freeSlots(containerId: string): Set<number> {
    let free = this.free.get(containerId);
    if (!free) {
      free = new Set(Array.from({ length: CHEST_SLOTS }, (_, slot) => slot));
      for (const s of this.openChest(containerId)) if (!this.isExpired(s)) free.delete(s.slot);
      this.free.set(containerId, free);
    }
    return free;
  }

  /** A bot that is writing to a chest anyway also takes out what has expired there. */
  private sweepExpired(
    containerId: string,
    list: Array<{ slot: number; env: StoredRecordEnvelope | null }>
  ): Array<{ slot: number; env: StoredRecordEnvelope | null }> {
    const written = new Set(list.map((w) => w.slot));
    const expired = this.openChest(containerId).filter((s) => this.isExpired(s) && !written.has(s.slot));
    return [...list, ...expired.map((s) => ({ slot: s.slot, env: null }))];
  }

  private isExpired(s: DecodedSlot): boolean {
    const exp = s.envelope?.exp;
    return typeof exp === 'number' && exp > 0 && exp <= this.now;
  }
}

function fits(elements: Elements, id: string, data: string): boolean {
  return elements.size < BUNDLE_ELEMENTS && sizeOf(elements) + id.length + data.length <= BUNDLE_BYTES;
}

export const toSlotMutation = (slot: number, env: StoredRecordEnvelope | null): SlotMutation =>
  env ? { op: 'put', slot, item: encodeRecordToItem(env) } : { op: 'clear', slot };
