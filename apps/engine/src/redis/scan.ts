import { syntaxError, RedisError } from './errors.js';
import { globMatcher } from './glob.js';
import { intArg } from './numbers.js';

export interface ScanOptions {
  match: (text: string) => boolean;
  count: number;
  type?: string;
}

export function scanOptions(args: string[], allowType = false): ScanOptions {
  const out: ScanOptions = { match: () => true, count: 10 };
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (value === undefined) throw syntaxError();
    const option = args[i].toUpperCase();
    if (option === 'MATCH') out.match = globMatcher(value);
    else if (option === 'COUNT') {
      out.count = intArg(value);
      if (out.count < 1) throw syntaxError();
    } else if (option === 'TYPE' && allowType) out.type = value.toLowerCase();
    else throw syntaxError();
  }
  return out;
}

export function scanCursor(raw: string): number {
  if (!/^(-?\d{1,20})?$/.test(raw)) throw new RedisError('ERR invalid cursor');
  // C's strtoul wraps negative numbers around, so -1 is a valid cursor past the end.
  return Number(BigInt.asUintN(64, BigInt(raw)));
}

/** 32-bit FNV-1a, kept clear of 0 because cursor 0 means "start". */
function position(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return (hash >>> 0) + 1;
}

/**
 * Walks elements in the order of their hash, and the cursor is the last hash returned. Nothing is
 * remembered between calls, yet an element that is present for the whole scan is always returned,
 * however much is added or removed meanwhile. That is the guarantee Redis gives.
 */
export function scanStep<T>(items: Iterable<T>, idOf: (item: T) => string, cursor: number, count: number): { next: number; page: T[] } {
  const rest = Array.from(items, (item) => ({ item, at: position(idOf(item)) }))
    .filter((e) => e.at > cursor)
    .sort((a, b) => a.at - b.at);
  let end = Math.min(count, rest.length);
  // Elements that share a hash must share a page, or the cursor would skip some of them.
  while (end > 0 && end < rest.length && rest[end].at === rest[end - 1].at) end++;
  return { next: end < rest.length ? rest[end - 1].at : 0, page: rest.slice(0, end).map((e) => e.item) };
}
