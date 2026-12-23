import { RedisError } from './errors.js';
import { intArg } from './numbers.js';

/** Count of SRANDMEMBER and friends. The lowest integer is refused because it has no absolute value. */
export function randomCountArg(raw: string): number {
  if (raw === String(-(2n ** 63n))) {
    throw new RedisError('ERR value is out of range, value must between -9223372036854775807 and 9223372036854775807');
  }
  return intArg(raw);
}

/** Redis would send a billion repeated members if asked. Here that would take the whole engine down. */
const MAX_REPEATS = 100_000;

export function repeats(count: number): number {
  if (-count > MAX_REPEATS) throw new RedisError(`ERR value is out of range, at most ${MAX_REPEATS} repeated members can be returned`);
  return -count;
}

/** Up to `count` distinct items, or exactly `-count` items that may repeat when it is negative. */
export function sample<T>(items: T[], count: number, random: () => number): T[] {
  if (items.length === 0) return [];
  if (count < 0) return Array.from({ length: repeats(count) }, () => items[Math.floor(random() * items.length)]);
  if (count >= items.length) return items;
  const pool = [...items];
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}
