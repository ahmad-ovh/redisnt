import type { ItemVisualKind, KeyRecordSummary, RedisDataType, RoomBlueprint } from '@redisnt/shared';
import { selectVisualItem } from '../storage/itemCodec.js';
import { chestSlotOf } from '../storage/boxes.js';
import type { Chunk } from '../storage/placement.js';
import { toText } from './bytes.js';
import type { RedisValue } from './values.js';

/** Where a key is and what it looks like. Everything here can be rebuilt by opening the chests. */
export interface DirectoryEntry {
  type: RedisDataType;
  expireAt: number | null;
  places: Array<{ containerId: string; slot: number }>;
  book?: { containerId: string; slot: number };
  preview: string;
  size: number;
  itemKind: ItemVisualKind;
  revision: number;
}

/**
 * The engine's index of keys. It answers "does this key exist, and in which chest", never
 * "what is the value": values are always read from Minecraft.
 */
export class Directory {
  private readonly entries = new Map<string, DirectoryEntry>();

  get(key: string, now: number): DirectoryEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry || (entry.expireAt !== null && entry.expireAt <= now)) return undefined;
    return entry;
  }

  record(key: string, v: RedisValue, expireAt: number | null, chunks: Chunk[], revision: number): void {
    const { preview, size } = describe(v);
    this.entries.set(key, {
      type: v.type,
      expireAt,
      places: chunks.map(({ containerId, slot }) => ({ containerId, slot })),
      book: chunks[0]?.book,
      preview,
      size,
      itemKind: itemFor(key, v, chunks),
      revision
    });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Live keys in insertion order. Forgets expired ones along the way. */
  *liveKeys(now: number): IterableIterator<string> {
    for (const [key, entry] of this.entries) {
      if (entry.expireAt !== null && entry.expireAt <= now) this.entries.delete(key);
      else yield key;
    }
  }

  summaries(blueprint: RoomBlueprint, now: number): KeyRecordSummary[] {
    const out: KeyRecordSummary[] = [];
    for (const key of this.liveKeys(now)) {
      const entry = this.entries.get(key)!;
      const { containerId } = entry.places[0];
      out.push({
        key: toText(key),
        type: entry.type,
        preview: entry.preview,
        size: entry.size,
        ttlMs: entry.expireAt === null ? null : entry.expireAt - now,
        expiresAt: entry.expireAt,
        containerId,
        containerPos: blueprint.containers.find((c) => c.id === containerId)?.pos ?? { x: 0, y: 0, z: 0 },
        slots: [...new Set(entry.places.filter((p) => p.containerId === containerId).map((p) => chestSlotOf(p.slot)))],
        itemKind: entry.itemKind,
        overflowContainerId: entry.book?.containerId,
        revision: entry.revision
      });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }
}

function itemFor(key: string, v: RedisValue, chunks: Chunk[]): ItemVisualKind {
  if (chunks[0]?.book) return 'writable_book';
  if (v.type !== 'string') {
    return selectVisualItem({ v: 2, kind: 'bundle', key, type: v.type, elements: [], rev: 0 }).itemName;
  }
  return selectVisualItem({ v: 2, kind: 'string', key, type: 'string', value: v.value, rev: 0 }).itemName;
}

function describe(v: RedisValue): { preview: string; size: number } {
  const some = (items: Iterable<string>, count: number, max: number, [open, close]: string) => {
    const shown: string[] = [];
    for (const item of items) {
      if (shown.length === max) break;
      shown.push(toText(item.length > 48 ? `${item.slice(0, 47)}…` : item));
    }
    return { preview: `${open}${shown.join(', ')}${count > max ? ', …' : ''}${close}`, size: count };
  };
  switch (v.type) {
    case 'string': {
      const text = toText(v.value.slice(0, 256));
      return { preview: text.length > 64 ? `${text.slice(0, 63)}…` : text, size: v.value.length };
    }
    case 'list':
      return some(v.value.items.slice(0, 4).map((item) => JSON.stringify(item)), v.value.items.length, 4, '[]');
    case 'hash':
      return some(Array.from(v.value, ([f, x]) => `${f}: ${x}`), v.value.size, 3, '{}');
    case 'set':
      return some(v.value, v.value.size, 4, '{}');
    case 'zset':
      return some(Array.from(v.value, (e) => `${e.member}: ${e.score}`), v.value.size, 3, '{}');
    case 'stream':
      return { preview: `${v.value.entries.length} entries, ${v.value.groups.size} groups`, size: v.value.entries.length };
  }
}
