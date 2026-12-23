import type { RedisDataType } from '@redisnt/shared';
import { formatDouble, parseFloat64 } from './numbers.js';
import { SortedSet } from './sortedSet.js';
import { Stream } from './stream.js';
import { streamFromElements, streamToElements } from './streamCodec.js';

/**
 * A list keeps a sequence number per element. The number is the element's address in the chest,
 * so pushing to either end never renumbers (and so never rewrites) the items already there.
 */
export class RedisList {
  constructor(
    public items: string[] = [],
    /** Parallel to `items`, strictly increasing. Kept by `assignSequence`. */
    public seqs: number[] = []
  ) {}

  /** Gives every element of `next` a sequence number, reusing the old ones where it can. */
  replace(next: string[]): void {
    const { items, seqs } = this;
    let head = 0;
    while (head < items.length && head < next.length && items[head] === next[head]) head++;
    let tail = 0;
    const maxTail = Math.min(items.length, next.length) - head;
    while (tail < maxTail && items[items.length - 1 - tail] === next[next.length - 1 - tail]) tail++;

    const added = next.length - head - tail;
    const before = seqs[head - 1];
    const after = seqs[seqs.length - tail];
    let fresh: number[];
    if (added === 0) fresh = [];
    else if (before === undefined && after === undefined) fresh = range(0, added);
    else if (before === undefined) fresh = range(Math.ceil(after!) - added, added);
    else if (after === undefined) fresh = range(Math.floor(before) + 1, added);
    else {
      // Between two neighbours there is always room for a fraction, until doubles run out.
      const step = (after - before) / (added + 1);
      fresh = Array.from({ length: added }, (_, i) => before + step * (i + 1));
    }
    const merged = [...seqs.slice(0, head), ...fresh, ...seqs.slice(seqs.length - tail)];
    const ordered = merged.every((seq, i) => i === 0 || seq > merged[i - 1]);
    this.items = next;
    this.seqs = ordered ? merged : range(0, next.length);
  }
}

const range = (start: number, length: number): number[] => Array.from({ length }, (_, i) => start + i);

export interface ValueByType {
  string: string;
  list: RedisList;
  hash: Map<string, string>;
  set: Set<string>;
  zset: SortedSet;
  stream: Stream;
}

export type RedisValue = { [T in RedisDataType]: { type: T; value: ValueByType[T] } }[RedisDataType];

export const EMPTY_VALUE: { [T in RedisDataType]: () => ValueByType[T] } = {
  string: () => '',
  list: () => new RedisList(),
  hash: () => new Map(),
  set: () => new Set(),
  zset: () => new SortedSet(),
  stream: () => new Stream()
};

/** Redis deletes a collection when its last element goes. Strings and streams may be empty. */
export function isEmptyCollection(v: RedisValue): boolean {
  switch (v.type) {
    case 'list':
      return v.value.items.length === 0;
    case 'hash':
    case 'set':
    case 'zset':
      return v.value.size === 0;
    default:
      return false;
  }
}

/**
 * Every value is stored as a set of elements, each with an ID that is unique inside its key.
 * Comparing elements before and after a command gives the smallest set of items to move.
 */
export type Elements = Map<string, string>;

export function toElements(v: RedisValue): Elements {
  switch (v.type) {
    case 'string':
      return new Map([['', v.value]]);
    case 'list':
      return new Map(v.value.items.map((item, i) => [String(v.value.seqs[i]), item]));
    case 'hash':
      return new Map(v.value);
    case 'set':
      return new Map(Array.from(v.value, (member) => [member, '']));
    case 'zset':
      return new Map(Array.from(v.value, ({ member, score }) => [member, formatDouble(score)]));
    case 'stream':
      return streamToElements(v.value);
  }
}

export function fromElements(type: RedisDataType, elements: Elements): RedisValue {
  switch (type) {
    case 'string':
      return { type, value: elements.get('') ?? '' };
    case 'list': {
      const sorted = Array.from(elements, ([seq, item]) => ({ seq: Number(seq), item })).sort((a, b) => a.seq - b.seq);
      return { type, value: new RedisList(sorted.map((e) => e.item), sorted.map((e) => e.seq)) };
    }
    case 'hash':
      return { type, value: new Map(elements) };
    case 'set':
      return { type, value: new Set(elements.keys()) };
    case 'zset':
      return {
        type,
        value: new SortedSet(Array.from(elements, ([member, score]) => [member, parseFloat64(score) ?? 0]))
      };
    case 'stream':
      return { type, value: streamFromElements(elements) };
  }
}
