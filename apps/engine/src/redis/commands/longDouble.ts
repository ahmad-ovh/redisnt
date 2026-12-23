/**
 * Exact arithmetic for INCRBYFLOAT. Redis calculates in x87 `long double` (64-bit mantissa), so a
 * JS double would show different digits. A value is `mantissa * 2^exponent`, rounded to 64 bits.
 */
export interface LongDouble {
  mantissa: bigint;
  exponent: number;
}

const MANTISSA_BITS = 64;
const MAX_EXPONENT = 16384;
/** Larger decimal exponents overflow (or vanish) anyway and would build enormous integers. */
const MAX_DECIMAL_EXPONENT = 5000;
const FRACTION_DIGITS = 17;

const bitLength = (n: bigint): number => (n === 0n ? 0 : n.toString(2).length);

/** Nearest integer to `n / d` for non-negative operands, ties to even. */
function divideRounded(n: bigint, d: bigint): bigint {
  const quotient = n / d;
  const twice = (n % d) * 2n;
  return twice > d || (twice === d && quotient % 2n === 1n) ? quotient + 1n : quotient;
}

/** Null when the result does not fit a long double. */
function fromFraction(numerator: bigint, denominator: bigint): LongDouble | null {
  if (numerator === 0n) return { mantissa: 0n, exponent: 0 };
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  // One extra step may be needed, because the estimate of the quotient's length is off by at most one.
  let exponent = bitLength(n) - bitLength(denominator) - MANTISSA_BITS;
  const scaled = (e: number): bigint =>
    e >= 0 ? divideRounded(n, denominator << BigInt(e)) : divideRounded(n << BigInt(-e), denominator);
  let mantissa = scaled(exponent);
  if (bitLength(mantissa) > MANTISSA_BITS) mantissa = scaled(++exponent);
  if (exponent + bitLength(mantissa) > MAX_EXPONENT) return null;
  return { mantissa: negative ? -mantissa : mantissa, exponent };
}

/** Null when `raw` is not a finite number that `strtold` accepts. */
export function parseLongDouble(raw: string): LongDouble | null {
  const match = /^([+-]?)(?:0x([\da-f]+)|(\d*)\.?(\d*)(?:e([+-]?\d+))?)$/i.exec(raw);
  if (!match) return null;
  const [, sign, hex, whole = '', fraction = '', exponentText = '0'] = match;
  if (hex === undefined && whole + fraction === '') return null;
  const digits = hex === undefined ? BigInt(whole + fraction) : BigInt(`0x${hex}`);
  const signed = sign === '-' ? -digits : digits;
  const exponent = hex === undefined ? Number(exponentText) - fraction.length : 0;
  if (digits === 0n) return fromFraction(0n, 1n);
  if (Math.abs(exponent) > MAX_DECIMAL_EXPONENT) return null;
  return exponent >= 0 ? fromFraction(signed * 10n ** BigInt(exponent), 1n) : fromFraction(signed, 10n ** BigInt(-exponent));
}

export function addLongDoubles(a: LongDouble, b: LongDouble): LongDouble | null {
  const exponent = Math.min(a.exponent, b.exponent);
  const sum = (a.mantissa << BigInt(a.exponent - exponent)) + (b.mantissa << BigInt(b.exponent - exponent));
  return exponent >= 0 ? fromFraction(sum << BigInt(exponent), 1n) : fromFraction(sum, 1n << BigInt(-exponent));
}

/** C's `%.17Lf` without trailing zeros. */
export function formatLongDouble({ mantissa, exponent }: LongDouble): string {
  const magnitude = (mantissa < 0n ? -mantissa : mantissa) * 10n ** BigInt(FRACTION_DIGITS);
  const scaled = exponent >= 0 ? magnitude << BigInt(exponent) : divideRounded(magnitude, 1n << BigInt(-exponent));
  const digits = scaled.toString().padStart(FRACTION_DIGITS + 1, '0');
  const text = `${digits.slice(0, -FRACTION_DIGITS)}.${digits.slice(-FRACTION_DIGITS)}`.replace(/\.?0+$/, '');
  return mantissa < 0n && scaled !== 0n ? `-${text}` : text;
}
