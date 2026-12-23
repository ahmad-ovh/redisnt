/** Number/string conversions with the behaviour of C's printf and strtod. */

/** `tostring(n)`, which is printf's "%.14g". */
export function formatNumber(n: number): string {
  if (Number.isInteger(n) && n > -1e14 && n < 1e14) return n === 0 && 1 / n < 0 ? '-0' : String(n);
  return formatGeneral(n, 14);
}

/** Text for NaN and the infinities, or undefined for finite numbers. */
export function formatNonFinite(n: number): string | undefined {
  // JavaScript hides the sign of NaN. On x86 every invalid operation produces the
  // negative one, so "-nan" is what Redis prints for 0/0 and friends.
  if (n !== n) return '-nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  return undefined;
}

/** "%.{precision}g"; `keepZeros` is the `#` flag. */
export function formatGeneral(n: number, precision: number, keepZeros = false): string {
  const special = formatNonFinite(n);
  if (special !== undefined) return special;
  const digits = Math.max(precision, 1);
  const scientific = formatScientific(n, digits - 1);
  const split = scientific.indexOf('e');
  const exponent = Number(scientific.slice(split + 1));
  if (exponent >= -4 && exponent < digits) {
    const fixed = formatFixed(n, digits - 1 - exponent);
    return keepZeros ? fixed : trimZeros(fixed);
  }
  const mantissa = scientific.slice(0, split);
  return (keepZeros ? mantissa : trimZeros(mantissa)) + scientific.slice(split);
}

/** "%.{precision}e" for finite numbers. */
export function formatScientific(n: number, precision: number): string {
  const text = roundHalfEven(n, precision, (value, digits) => value.toExponential(digits));
  const [mantissa, exponent] = text.split('e') as [string, string];
  return `${mantissa}e${exponent[0]}${exponent.slice(1).padStart(2, '0')}`;
}

/** "%.{precision}f" for finite numbers. */
export function formatFixed(n: number, precision: number): string {
  if (Math.abs(n) >= 1e21) {
    // toFixed switches to scientific notation here, but such doubles are all integers.
    const digits = BigInt(n).toString();
    return precision > 0 ? `${digits}.${'0'.repeat(precision)}` : digits;
  }
  return roundHalfEven(n, precision, (value, digits) => value.toFixed(digits));
}

/**
 * JavaScript formats exactly but rounds ties away from zero, whereas C rounds them to
 * even: "%.0f" of 2.5 is "2". Ties are rare, so detect one by asking for more digits.
 */
function roundHalfEven(n: number, precision: number, format: (n: number, digits: number) => string): string {
  const sign = n < 0 || (n === 0 && 1 / n < 0) ? '-' : '';
  const magnitude = Math.abs(n);
  const rounded = format(magnitude, precision);
  if (Number(rounded) === magnitude || precision > 70) return sign + rounded;

  // A double cannot have a 5 followed by 24 zeros and then something else.
  const [mantissa, exponent] = format(magnitude, precision + 25).split('e') as [string, string?];
  const kept = mantissa.slice(0, mantissa.length - 25);
  const dropped = mantissa.slice(mantissa.length - 25);
  if (dropped !== `5${'0'.repeat(24)}`) return sign + rounded;
  const lastDigit = Number(kept.replace('.', '').slice(-1));
  if (lastDigit % 2 === 1) return sign + rounded;
  const truncated = kept.endsWith('.') ? kept.slice(0, -1) : kept;
  return sign + truncated + (exponent === undefined ? '' : `e${exponent}`);
}

function trimZeros(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

const SPACE = '[ \\t\\n\\v\\f\\r]*';
const DECIMAL = new RegExp(`^${SPACE}([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)${SPACE}$`);
const HEXADECIMAL = new RegExp(
  `^${SPACE}([+-]?)0[xX](?=\\.?[0-9a-fA-F])([0-9a-fA-F]*)\\.?([0-9a-fA-F]*)(?:[pP]([+-]?\\d+))?${SPACE}$`
);
const NON_FINITE = new RegExp(`^${SPACE}([+-]?)(?:(inf(?:inity)?)|nan(?:\\(\\w*\\))?)${SPACE}$`, 'i');

/** Converts text the way `tonumber` and arithmetic coercion do; undefined if it is not a number. */
export function parseNumber(text: string): number | undefined {
  // The C code hands a NUL-terminated string to strtod.
  const end = text.indexOf('\0');
  const source = end < 0 ? text : text.slice(0, end);

  const decimal = DECIMAL.exec(source);
  if (decimal) return Number(decimal[1]);

  const hex = HEXADECIMAL.exec(source);
  if (hex) {
    const [, sign, whole = '', fraction = '', exponent = '0'] = hex;
    const mantissa = Number(BigInt(`0x${whole}${fraction}`));
    const value = mantissa * 2 ** (Number(exponent) - 4 * fraction.length);
    return sign === '-' ? -value : value;
  }

  const special = NON_FINITE.exec(source);
  if (special) return special[2] === undefined ? NaN : special[1] === '-' ? -Infinity : Infinity;
  return undefined;
}

const INT64_MIN = -(2 ** 63);

/** A C cast from double to a 64-bit integer, including what x86 does when it does not fit. */
export function toInt64(n: number): number {
  const whole = Math.trunc(n);
  return whole >= INT64_MIN && whole < 2 ** 63 ? whole + 0 : INT64_MIN;
}

/** A C cast from double to `int`: the low 32 bits of the 64-bit conversion. */
export function toInt32(n: number): number {
  // ToInt32 is defined modulo 2^32 and yields 0 for NaN and values out of range,
  // which is also the low half of the "integer indefinite" pattern.
  return toInt64(n) | 0;
}
