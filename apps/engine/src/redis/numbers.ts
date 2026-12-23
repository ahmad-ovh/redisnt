import { parseLongDouble } from './commands/longDouble.js';
import { notFloat, notInteger, RedisError } from './errors.js';

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

export const inInt64 = (n: bigint): boolean => n >= INT64_MIN && n <= INT64_MAX;

/** Strict like Redis' `string2ll`: no spaces, no `+`, no leading zeros, 64-bit range. */
export function parseInt64(raw: string): bigint | null {
  if (!/^(0|-?[1-9]\d{0,18})$/.test(raw)) return null;
  const n = BigInt(raw);
  return inInt64(n) ? n : null;
}

export function int64Arg(raw: string, error = notInteger()): bigint {
  const n = parseInt64(raw);
  if (n === null) throw error;
  return n;
}

/** For counts and indexes. Magnitudes past 2^53 are clamped: no collection gets that long. */
export function intArg(raw: string, error = notInteger()): number {
  const n = Number(int64Arg(raw, error));
  return Math.max(Number.MIN_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, n));
}

export function positiveIntArg(raw: string, message = 'ERR value is out of range, must be positive'): number {
  const n = intArg(raw, new RedisError(message));
  if (n < 0) throw new RedisError(message);
  return n;
}

/** Accepts what C's `strtod` does. Like Redis, refuses finite text that over- or underflows. */
export function parseFloat64(raw: string): number | null {
  const sign = raw.startsWith('-') ? -1 : 1;
  if (/^[+-]?(inf|infinity)$/i.test(raw)) return sign * Infinity;
  const hex = /^[+-]?0x(?=\.?[0-9a-f])([0-9a-f]*)\.?([0-9a-f]*)(?:p([+-]?\d+))?$/i.exec(raw);
  if (hex) {
    const [, whole, fraction, exponent = '0'] = hex;
    const n = Number(`0x${whole}${fraction}`) * 2 ** (Number(exponent) - 4 * fraction.length);
    return Number.isFinite(n) ? sign * n : null;
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(raw)) return null;
  const n = Number(raw);
  const underflowed = n === 0 && /[1-9]/.test(raw.split(/e/i)[0]);
  return Number.isFinite(n) && !underflowed ? n : null;
}

export function floatArg(raw: string, error = notFloat()): number {
  const n = parseFloat64(raw);
  if (n === null) throw error;
  return n;
}

/** C's `%.17g`, which is how Redis writes scores: 0.1 comes out as 0.10000000000000001. */
export function formatDouble(n: number): string {
  if (Number.isNaN(n)) return 'nan';
  if (!Number.isFinite(n)) return n > 0 ? 'inf' : '-inf';
  if (Object.is(n, -0)) return '-0';
  const [mantissa, exponentText] = n.toExponential(16).split('e');
  const exponent = Number(exponentText);
  const trim = (text: string): string => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
  if (exponent < -4 || exponent >= 17) {
    return `${trim(mantissa)}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  return trim(n.toFixed(16 - exponent));
}

/** Timeout of a blocking command: seconds, possibly fractional, as milliseconds. 0 waits forever. */
export function timeoutArg(raw: string): number {
  const negative = new RedisError('ERR timeout is negative');
  // Too long a timeout overflows in C and comes out negative, so that is the error Redis gives.
  if (/^[+-]?inf(inity)?$/i.test(raw)) throw negative;
  const seconds = parseLongDouble(raw);
  if (!seconds) throw new RedisError('ERR timeout is not a float or out of range');
  const ms = Math.ceil(Number(seconds.mantissa) * 2 ** seconds.exponent * 1000);
  if (ms < 0 || ms >= 2 ** 63) throw negative;
  return ms;
}
