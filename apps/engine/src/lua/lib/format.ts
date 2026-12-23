import { ArgumentError, RaisedError } from '../errors.js';
import { formatFixed, formatGeneral, formatNonFinite, formatScientific, toInt64 } from '../numbers.js';
import type { LuaValue } from '../value.js';
import { checkNumber, checkString } from './args.js';

interface Directive {
  flags: string;
  width: number;
  /** Undefined when the directive has no precision, which is not the same as zero. */
  precision: number | undefined;
}

const MAX_FLAGS = 5;

/** `string.format`. The template is the first argument. */
export function format(args: LuaValue[]): string {
  const template = checkString(args, 0);
  let result = '';
  let argument = 0;
  let at = 0;
  for (;;) {
    const percent = template.indexOf('%', at);
    if (percent < 0) return result + template.slice(at);
    result += template.slice(at, percent);
    at = percent + 1;
    if (template[at] === '%') {
      result += '%';
      at++;
      continue;
    }

    argument++;
    if (argument >= args.length) throw new ArgumentError(argument + 1, 'no value');
    const [text, flags, width, precision] = /^([-+ #0]*)(\d{0,2})(?:\.(\d{0,2}))?/.exec(template.slice(at)) as string[];
    if (flags.length > MAX_FLAGS) throw new RaisedError('invalid format (repeated flags)');
    at += text.length;
    if (/\d/.test(template.charAt(at))) throw new RaisedError('invalid format (width or precision too long)');
    const directive: Directive = {
      flags,
      width: Number(width),
      precision: precision === undefined ? undefined : Number(precision)
    };
    result += convert(template.charAt(at++), directive, args, argument);
  }
}

function convert(conversion: string, directive: Directive, args: LuaValue[], argument: number): string {
  switch (conversion) {
    case 'c':
      return pad(String.fromCharCode(toInt64(checkNumber(args, argument)) & 0xff), directive);
    case 'd':
    case 'i':
      return formatSigned(BigInt(toInt64(checkNumber(args, argument))), directive);
    case 'o':
    case 'u':
    case 'x':
    case 'X':
      return formatUnsigned(toUnsigned(checkNumber(args, argument)), conversion, directive);
    case 'e':
    case 'E':
    case 'f':
    case 'g':
    case 'G': {
      const text = formatFloat(checkNumber(args, argument), conversion.toLowerCase(), directive);
      return conversion === 'E' || conversion === 'G' ? text.toUpperCase() : text;
    }
    case 'q':
      return quote(checkString(args, argument));
    case 's': {
      const text = checkString(args, argument);
      // lstrlib.c hands long strings over as they are, and short ones to sprintf, which
      // stops at the first NUL.
      if (directive.precision === undefined && text.length >= 100) return text;
      return pad(text.split('\0', 1)[0].slice(0, directive.precision), directive);
    }
    default:
      throw new RaisedError(`invalid option '%${conversion}' to 'format'`);
  }
}

function toUnsigned(n: number): bigint {
  if (n >= 2 ** 63) return n < 2 ** 64 ? BigInt(n) : 0n;
  return BigInt.asUintN(64, BigInt(toInt64(n)));
}

function pad(text: string, { flags, width }: Directive): string {
  return flags.includes('-') ? text.padEnd(width) : text.padStart(width);
}

/** Pads a number, putting zeros between the prefix (a sign or "0x") and the digits. */
function padNumber(prefix: string, digits: string, directive: Directive, allowZeros: boolean): string {
  const { flags, width } = directive;
  if (allowZeros && flags.includes('0') && !flags.includes('-')) {
    return prefix + digits.padStart(width - prefix.length, '0');
  }
  return pad(prefix + digits, directive);
}

function signOf(isNegative: boolean, flags: string): string {
  if (isNegative) return '-';
  if (flags.includes('+')) return '+';
  return flags.includes(' ') ? ' ' : '';
}

/** A precision is the minimum number of digits, and zero with precision zero has none. */
function integerDigits(digits: string, { precision }: Directive): string {
  if (precision === undefined) return digits;
  return precision === 0 && digits === '0' ? '' : digits.padStart(precision, '0');
}

function formatSigned(value: bigint, directive: Directive): string {
  const digits = integerDigits((value < 0n ? -value : value).toString(), directive);
  return padNumber(signOf(value < 0n, directive.flags), digits, directive, directive.precision === undefined);
}

function formatUnsigned(value: bigint, conversion: string, directive: Directive): string {
  const radix = conversion === 'o' ? 8 : conversion === 'u' ? 10 : 16;
  let digits = integerDigits(value.toString(radix), directive);
  let prefix = '';
  if (directive.flags.includes('#')) {
    if (conversion === 'o' && !digits.startsWith('0')) digits = `0${digits}`;
    if (radix === 16 && value !== 0n) prefix = '0x';
  }
  const text = padNumber(prefix, digits, directive, directive.precision === undefined);
  return conversion === 'X' ? text.toUpperCase() : text;
}

function formatFloat(n: number, conversion: string, directive: Directive): string {
  const { flags, precision = 6 } = directive;
  const special = formatNonFinite(n);
  const alternate = flags.includes('#');
  let text: string;
  if (special !== undefined) text = special;
  else if (conversion === 'e') text = formatScientific(n, precision);
  else if (conversion === 'f') text = formatFixed(n, precision);
  else text = formatGeneral(n, precision, alternate);
  // The alternate form always has a decimal point.
  if (alternate && special === undefined && !text.includes('.')) text = text.replace(/^-?\d+/, '$&.');

  const isNegative = text.startsWith('-');
  const digits = isNegative ? text.slice(1) : text;
  return padNumber(signOf(isNegative, flags), digits, directive, special === undefined);
}

/** A literal that the Lua parser reads back as the same string. */
function quote(text: string): string {
  const escaped = text.replace(/["\\\n\r\0]/g, (c) => (c === '\r' ? '\\r' : c === '\0' ? '\\000' : `\\${c}`));
  return `"${escaped}"`;
}
