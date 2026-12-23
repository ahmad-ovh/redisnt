import { parseInt64 } from './numbers.js';

/** Stream IDs are two unsigned 64-bit numbers, compared as one 128-bit value. */
export interface StreamId {
  ms: bigint;
  seq: bigint;
}

export interface StreamEntry {
  id: StreamId;
  /** Alternating field, value, field, value… Fields may repeat. */
  fields: string[];
}

export interface PendingEntry {
  id: StreamId;
  consumer: string;
  deliveredAt: number;
  deliveries: number;
}

export interface Consumer {
  seenAt: number;
}

export interface ConsumerGroup {
  lastDelivered: StreamId;
  /** Entries ever read by the group, or null when that can no longer be known. */
  entriesRead: bigint | null;
  /** In ID order. */
  pending: PendingEntry[];
  consumers: Map<string, Consumer>;
}

/**
 * Redis packs neighbouring entries into nodes. Approximate trimming drops whole nodes only, so
 * the borders are visible to clients and have to be the same here.
 */
export interface StreamNode {
  /** ID of the first entry ever put in the node. */
  id: StreamId;
  lastId: StreamId;
  /** Entries put in the node, including those deleted since. */
  count: number;
  /** Size Redis' listpack for this node would have. */
  bytes: number;
  /** Field names of the first entry. Entries with the same names take less room. */
  fieldNames: string[];
}

export interface NodeLimits {
  maxBytes: number;
  maxEntries: number;
}

export interface TrimRule {
  keep: { maxLength: number } | { minId: StreamId };
  approximate: boolean;
  /** Most entries to remove, 0 for no limit. */
  limit: number;
}

const MAX_UINT64 = 2n ** 64n - 1n;
const MAX_NODE_BYTES = 2 ** 30;
export const MIN_STREAM_ID: StreamId = { ms: 0n, seq: 0n };
export const MAX_STREAM_ID: StreamId = { ms: MAX_UINT64, seq: MAX_UINT64 };

export function compareStreamIds(a: StreamId, b: StreamId): number {
  if (a.ms !== b.ms) return a.ms < b.ms ? -1 : 1;
  if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
  return 0;
}

export const formatStreamId = (id: StreamId): string => `${id.ms}-${id.seq}`;

/** Parses the canonical `ms-seq` form written by `formatStreamId`. */
export function readStreamId(text: string): StreamId {
  const [ms, seq] = text.split('-');
  return { ms: BigInt(ms), seq: BigInt(seq) };
}

/** The ID right after `id`, or null after the last one. */
export function nextStreamId({ ms, seq }: StreamId): StreamId | null {
  if (seq < MAX_UINT64) return { ms, seq: seq + 1n };
  return ms < MAX_UINT64 ? { ms: ms + 1n, seq: 0n } : null;
}

export function previousStreamId({ ms, seq }: StreamId): StreamId | null {
  if (seq > 0n) return { ms, seq: seq - 1n };
  return ms > 0n ? { ms: ms - 1n, seq: MAX_UINT64 } : null;
}

type Identified = { id: StreamId };

/** Index of the first item with an ID >= `id`, in a list sorted by ID. */
export function lowerBound(items: readonly Identified[], id: StreamId): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (compareStreamIds(items[mid].id, id) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function indexOfId(items: readonly Identified[], id: StreamId): number {
  const at = lowerBound(items, id);
  return at < items.length && compareStreamIds(items[at].id, id) === 0 ? at : -1;
}

export function insertById<T extends Identified>(items: T[], item: T): void {
  items.splice(lowerBound(items, item.id), 0, item);
}

export class Stream {
  /** In ID order. */
  entries: StreamEntry[] = [];
  nodes: StreamNode[] = [];
  lastId: StreamId = MIN_STREAM_ID;
  maxDeletedId: StreamId = MIN_STREAM_ID;
  entriesAdded = 0n;
  groups = new Map<string, ConsumerGroup>();

  get firstId(): StreamId {
    return this.entries[0]?.id ?? MIN_STREAM_ID;
  }

  find(id: StreamId): StreamEntry | undefined {
    return this.entries[indexOfId(this.entries, id)];
  }

  /** Entries with start <= ID <= end. */
  range(start: StreamId, end: StreamId): StreamEntry[] {
    const after = nextStreamId(end);
    return this.entries.slice(lowerBound(this.entries, start), after ? lowerBound(this.entries, after) : undefined);
  }

  hasAfter(id: StreamId): boolean {
    const last = this.entries.at(-1);
    return last !== undefined && compareStreamIds(last.id, id) > 0;
  }

  append(id: StreamId, fields: string[], limits: NodeLimits): void {
    this.addToNode(id, fields, limits);
    this.entries.push({ id, fields });
    this.lastId = id;
    this.entriesAdded++;
  }

  delete(id: StreamId): boolean {
    const at = indexOfId(this.entries, id);
    if (at === -1) return false;
    const node = this.nodes.filter((n) => compareStreamIds(n.id, id) <= 0).length - 1;
    if (node !== -1 && this.nodeEnd(node) - lowerBound(this.entries, this.nodes[node].id) === 1) this.nodes.splice(node, 1);
    this.entries.splice(at, 1);
    if (compareStreamIds(id, this.maxDeletedId) > 0) this.maxDeletedId = id;
    return true;
  }

  /** What `trim` would remove, counted from the oldest: whole nodes, and entries in total. */
  planTrim({ keep, approximate, limit }: TrimRule): { nodes: number; entries: number } {
    let nodes = 0;
    let entries = 0;
    for (const node of this.nodes) {
      const length = this.entries.length - entries;
      if ('maxLength' in keep && length <= keep.maxLength) break;
      const live = this.nodeEnd(nodes) - entries;
      if (limit > 0 && entries + live > limit) break;
      const whole =
        'maxLength' in keep ? length - live >= keep.maxLength : compareStreamIds(node.lastId, keep.minId) < 0;
      if (!whole) {
        if (!approximate) entries += 'maxLength' in keep ? length - keep.maxLength : lowerBound(this.entries, keep.minId) - entries;
        break;
      }
      nodes++;
      entries += live;
    }
    return { nodes, entries };
  }

  trim(rule: TrimRule): number {
    const { nodes, entries } = this.planTrim(rule);
    this.nodes.splice(0, nodes);
    this.entries.splice(0, entries);
    return entries;
  }

  /** How many entries were ever added up to `id`, or null when deletions made that unknowable. */
  readCounterAt(id: StreamId): bigint | null {
    if (this.entriesAdded === 0n) return 0n;
    const toLast = compareStreamIds(id, this.lastId);
    if (toLast === 0 || (toLast < 0 && this.entries.length === 0)) return this.entriesAdded;
    if (toLast > 0) return null;
    const intact =
      compareStreamIds(this.maxDeletedId, MIN_STREAM_ID) === 0 || compareStreamIds(this.maxDeletedId, this.firstId) < 0;
    const toFirst = compareStreamIds(id, this.firstId);
    if (!intact || toFirst > 0) return null;
    return this.entriesAdded - BigInt(this.entries.length) + (toFirst === 0 ? 1n : 0n);
  }

  /** Entries the group has yet to read, or null when unknown. */
  lagOf(group: ConsumerGroup): bigint | null {
    if (this.entriesAdded === 0n) return 0n;
    const counted = group.entriesRead !== null && !this.hasGapFrom(group.lastDelivered);
    const read = counted ? group.entriesRead : this.readCounterAt(group.lastDelivered);
    return read === null ? null : this.entriesAdded - read;
  }

  /** Moves the group's position forward over an entry it is being given. */
  advance(group: ConsumerGroup, id: StreamId): void {
    if (compareStreamIds(id, group.lastDelivered) <= 0) return;
    if (group.entriesRead !== null && !this.hasGapFrom(id)) group.entriesRead++;
    else if (this.entriesAdded !== 0n) group.entriesRead = this.readCounterAt(id);
    group.lastDelivered = id;
  }

  private hasGapFrom(id: StreamId): boolean {
    return (
      this.entries.length > 0 &&
      compareStreamIds(this.maxDeletedId, MIN_STREAM_ID) !== 0 &&
      compareStreamIds(this.firstId, this.maxDeletedId) <= 0 &&
      compareStreamIds(id, this.maxDeletedId) <= 0
    );
  }

  /** Index just past the last entry of a node. */
  private nodeEnd(node: number): number {
    const next = this.nodes[node + 1];
    return next ? lowerBound(this.entries, next.id) : this.entries.length;
  }

  private addToNode(id: StreamId, fields: string[], { maxBytes, maxEntries }: NodeLimits): void {
    const names = fields.filter((_, i) => i % 2 === 0);
    const added = fields.reduce((sum, text) => sum + text.length, 0);
    let node = this.nodes.at(-1);
    if (!node || node.bytes + added >= (maxBytes || MAX_NODE_BYTES) || (maxEntries > 0 && node.count >= maxEntries)) {
      const master = ['1', '0', String(names.length), ...names, '0'];
      node = { id, lastId: id, count: 0, bytes: LISTPACK_FRAME + listpackSize(master), fieldNames: names };
      this.nodes.push(node);
    }
    const sameFields = names.length === node.fieldNames.length && names.every((name, i) => name === node.fieldNames[i]);
    const values = fields.filter((_, i) => i % 2 === 1);
    const body = sameFields ? values : [String(names.length), ...fields];
    const deltas = [id.ms - node.id.ms, id.seq - node.id.seq].map((n) => String(BigInt.asIntN(64, n)));
    node.bytes += listpackSize(['0', ...deltas, ...body, String(body.length + 3)]);
    node.lastId = id;
    node.count++;
  }
}

/** Header and end marker. */
const LISTPACK_FRAME = 7;

/** Bytes a listpack needs for these elements. Text that reads as an integer is stored as one. */
function listpackSize(elements: string[]): number {
  let total = 0;
  for (const text of elements) {
    const n = parseInt64(text);
    const size = n === null ? text.length + (text.length < 64 ? 1 : text.length < 4096 ? 2 : 5) : integerSize(n);
    // Every element is followed by its own length, in groups of 7 bits.
    total += size + (size <= 127 ? 1 : size < 16383 ? 2 : size < 2097151 ? 3 : 4);
  }
  return total;
}

function integerSize(n: bigint): number {
  if (n >= 0n && n <= 127n) return 1;
  const magnitude = n < 0n ? -n - 1n : n;
  if (magnitude < 2n ** 12n) return 2;
  if (magnitude < 2n ** 15n) return 3;
  if (magnitude < 2n ** 23n) return 4;
  return magnitude < 2n ** 31n ? 5 : 9;
}
