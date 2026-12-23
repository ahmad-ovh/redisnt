import type { ContainerRole, RedisDataType, RoomBlueprint } from '@redisnt/shared';
import { outOfMemory, RedisError } from '../redis/errors.js';
import type { Elements } from '../redis/values.js';
import { fnv1a32, LARGE_VALUE_THRESHOLD, type StoredRecordEnvelope } from './itemCodec.js';
import { BOX_SLOTS, CHEST_SLOTS, chestSlotOf, slotInBox, type SlotWrite, type StoredSlot } from './boxes.js';

/** Small collections get an item per element, which is what makes a chest readable in the game. */
const LOOSE_ELEMENTS = 16;
/** A bundle is one stack, and its stack size shows how many elements it holds. */
const BUNDLE_ELEMENTS = 64;
const BUNDLE_BYTES = 16 * 1024;
export const MAX_ITEM_BYTES = 256 * 1024;

/** Slots of a chest set aside for shulker boxes. Until the others are taken, items lie loose. */
const SLOTS_FOR_BOXES = 14;
/** Kept free so that a commit inside this chest always has a place for its journal book. */
const SLOTS_FOR_BOOK = 1;
/**
 * Minecraft sends a whole chest and the bot's inventory in one packet of at most 2 MB, and refuses
 * any single item that takes more than 2 MB to unpack. Sizes are as encoded, see `weigh`.
 */
const MAX_CHEST_WEIGHT = 1_000_000;
const MAX_BOX_WEIGHT = 300_000;
const MAX_ITEM_WEIGHT = 600_000;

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

/** Bytes an item takes up in Minecraft: UTF-8 JSON in base64, plus its name and tooltip. */
function weigh(env: StoredRecordEnvelope): number {
  const json = JSON.stringify(env);
  let bytes = json.length;
  for (let i = 0; i < json.length; i++) if (json.charCodeAt(i) > 0x7f) bytes++;
  return Math.ceil((bytes * 4) / 3) + 400;
}

/** Which slots of one chest are free, counting those inside its shulker boxes. */
class ChestPlan {
  private readonly weights = new Map<number, number>();
  private readonly free = new Set<number>(Array.from({ length: CHEST_SLOTS }, (_, slot) => slot));
  private readonly boxes = new Map<number, { used: Set<number>; weight: number }>();
  private weight = 0;

  constructor(slots: readonly StoredSlot[], isExpired: (s: StoredSlot) => boolean) {
    for (const s of slots) {
      if (s.slot >= CHEST_SLOTS) this.box(chestSlotOf(s.slot));
      if (!isExpired(s)) this.put(s.slot, s.envelope ? weigh(s.envelope) : 0);
    }
  }

  /** How many more items may lie loose in the chest. */
  get looseRoom(): number {
    return Math.max(0, this.free.size - SLOTS_FOR_BOXES - SLOTS_FOR_BOOK);
  }

  accepts(slot: number, weight: number): boolean {
    const old = this.weights.get(slot) ?? 0;
    if (this.weight - old + weight > MAX_CHEST_WEIGHT) return false;
    return slot < CHEST_SLOTS || this.box(chestSlotOf(slot)).weight - old + weight <= MAX_BOX_WEIGHT;
  }

  find(weight: number): number | undefined {
    if (this.weight + weight > MAX_CHEST_WEIGHT) return undefined;
    const lowest = Math.min(...this.free);
    if (this.looseRoom > 0) return lowest;
    for (const [at, box] of this.boxes) {
      if (box.used.size === BOX_SLOTS || box.weight + weight > MAX_BOX_WEIGHT) continue;
      for (let inner = 0; ; inner++) if (!box.used.has(inner)) return slotInBox(at, inner);
    }
    if (this.free.size <= SLOTS_FOR_BOOK) return undefined;
    return weight > MAX_BOX_WEIGHT ? lowest : slotInBox(Math.max(...this.free), 0);
  }

  put(slot: number, weight: number | null): void {
    const change = (weight ?? 0) - (this.weights.get(slot) ?? 0);
    this.weight += change;
    if (weight === null) this.weights.delete(slot);
    else this.weights.set(slot, weight);
    if (slot < CHEST_SLOTS) {
      if (weight === null) this.free.add(slot);
      else this.free.delete(slot);
      return;
    }
    const at = chestSlotOf(slot);
    const box = this.box(at);
    box.weight += change;
    if (weight === null) box.used.delete(slot - slotInBox(at, 0));
    else box.used.add(slot - slotInBox(at, 0));
  }

  private box(at: number): { used: Set<number>; weight: number } {
    let box = this.boxes.get(at);
    if (!box) this.boxes.set(at, (box = { used: new Set(), weight: 0 }));
    this.free.delete(at);
    return box;
  }
}

/** A chunk while its key is being stored. It has no slot yet if it is new. */
interface Draft {
  containerId?: string;
  slot?: number;
  book?: Chunk['book'];
  elements: Elements;
  bytes: number;
  dirty: boolean;
}

/**
 * Turns the changes of one transaction into slot writes. It works on the chests the transaction
 * has open, and asks for more through `openChest` when a key does not fit where it was.
 */
export class PlacementPlan {
  private readonly chests = new Map<string, ChestPlan>();
  private readonly writes = new Map<string, Map<number, StoredRecordEnvelope | null>>();

  constructor(
    private readonly blueprint: RoomBlueprint,
    /** Returns the slots of a chest the transaction holds, or throws to fetch it first. */
    private readonly openChest: (containerId: string) => readonly StoredSlot[],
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
    const drafts: Draft[] = [];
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
      else drafts.push({ ...chunk, elements: kept, bytes: sizeOf(kept), dirty });
    }

    // Few elements lie side by side. Once a key has been bundled it stays that way.
    const loose = elements.size <= LOOSE_ELEMENTS && drafts.every((d) => d.elements.size === 1);
    addTo(drafts, missing, loose);

    const homes = chestsFor(type, key, this.blueprint);
    const home = drafts.find((d) => d.containerId)?.containerId ?? homes[0];
    const homeless = drafts.filter((d) => d.slot === undefined).length;
    const tooSpread = loose
      ? drafts.length > 1 && homeless > this.chest(home).looseRoom
      : drafts.length > 3 * Math.ceil(Math.max(elements.size / BUNDLE_ELEMENTS, sizeOf(elements) / BUNDLE_BYTES)) + 2;
    if (tooSpread) {
      for (const chunk of drafts) if (chunk.slot !== undefined) this.clear(chunk as Chunk);
      drafts.length = 0;
      addTo(drafts, elements, false);
    }
    return drafts.map((draft) =>
      draft.slot !== undefined && !draft.dirty ? (draft as Chunk) : this.write(key, type, draft, expireAt, [home, ...homes])
    );
  }

  /** Slot writes per chest. Chests that end up unchanged are left out. */
  mutations(): Map<string, SlotWrite[]> {
    const out = new Map<string, SlotWrite[]>();
    for (const [containerId, slots] of this.writes) {
      const list = Array.from(slots, ([slot, env]) => ({ slot, env }));
      if (list.length > 0) out.set(containerId, this.sweepExpired(containerId, list));
    }
    return out;
  }

  private write(key: string, type: RedisDataType, draft: Draft, expireAt: number | null, homes: string[]): Chunk {
    const { elements, book } = draft;
    const rev = this.nextRev();
    if (draft.bytes > MAX_ITEM_BYTES) throw tooBig();
    const at = draft.slot === undefined ? undefined : { containerId: draft.containerId!, slot: draft.slot };
    if (type !== 'string' || elements.get('')!.length <= LARGE_VALUE_THRESHOLD) {
      if (book) this.put(book.containerId, book.slot, null);
      return { ...this.place(toEnvelope(key, type, elements, expireAt, rev), at, homes), elements };
    }
    const shelves = this.blueprint.containers.filter((c) => c.role === 'overflow').map((c) => c.id);
    const base = { v: 2, key, type, exp: expireAt, rev } as const;
    const shelf = this.place({ ...base, kind: 'overflow_book', value: elements.get('')! }, book, shelves);
    const pointer = { ...base, kind: 'overflow_ptr', ptrContainerId: shelf.containerId, ptrSlot: shelf.slot } as const;
    return { ...this.place(pointer, at, homes), elements, book: shelf };
  }

  /** Puts an item back where it was if it still fits there, or else in the first chest with room. */
  private place(
    env: StoredRecordEnvelope,
    current: { containerId: string; slot: number } | undefined,
    candidates: string[]
  ): { containerId: string; slot: number } {
    const weight = weigh(env);
    if (weight > MAX_ITEM_WEIGHT) throw tooBig();
    if (current) {
      if (this.chest(current.containerId).accepts(current.slot, weight)) {
        this.put(current.containerId, current.slot, env, weight);
        return current;
      }
      this.put(current.containerId, current.slot, null);
    }
    for (const containerId of candidates) {
      const slot = this.chest(containerId).find(weight);
      if (slot === undefined) continue;
      this.put(containerId, slot, env, weight);
      return { containerId, slot };
    }
    throw outOfMemory(candidates[0]);
  }

  private clear(chunk: Chunk): void {
    this.put(chunk.containerId, chunk.slot, null);
    if (chunk.book) this.put(chunk.book.containerId, chunk.book.slot, null);
  }

  private put(containerId: string, slot: number, env: StoredRecordEnvelope | null, weight = 0): void {
    this.chest(containerId).put(slot, env && weight);
    let slots = this.writes.get(containerId);
    if (!slots) this.writes.set(containerId, (slots = new Map()));
    slots.set(slot, env);
  }

  private chest(containerId: string): ChestPlan {
    let chest = this.chests.get(containerId);
    if (!chest) {
      chest = new ChestPlan(this.openChest(containerId), (s) => this.isExpired(s));
      this.chests.set(containerId, chest);
    }
    return chest;
  }

  /** A bot that is writing to a chest anyway also takes out what has expired there. */
  private sweepExpired(containerId: string, list: SlotWrite[]): SlotWrite[] {
    const written = new Set(list.map((w) => w.slot));
    const expired = this.openChest(containerId).filter((s) => this.isExpired(s) && !written.has(s.slot));
    return [...list, ...expired.map((s) => ({ slot: s.slot, env: null }))];
  }

  private isExpired(s: StoredSlot): boolean {
    const exp = s.envelope?.exp;
    return typeof exp === 'number' && exp > 0 && exp <= this.now;
  }
}

/** Adds elements to the bundles that have room, or one item for each when `loose`. */
function addTo(drafts: Draft[], added: Elements, loose: boolean): void {
  let next = 0;
  for (const [id, data] of added) {
    const bytes = id.length + data.length;
    const fits = (d: Draft) => d.elements.size < BUNDLE_ELEMENTS && d.bytes + bytes <= BUNDLE_BYTES;
    while (!loose && next < drafts.length && !fits(drafts[next])) next++;
    if (loose || next === drafts.length) {
      drafts.push({ elements: new Map([[id, data]]), bytes, dirty: true });
    } else {
      drafts[next].elements.set(id, data);
      drafts[next].bytes += bytes;
      drafts[next].dirty = true;
    }
  }
}

const tooBig = () => new RedisError(`ERR value is too big for one Minecraft item (${MAX_ITEM_BYTES / 1024} KB)`);
