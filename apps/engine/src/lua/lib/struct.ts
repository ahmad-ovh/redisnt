import { ArgumentError, RaisedError } from '../errors.js';
import { toNumber } from '../interpreter.js';
import { toInt64 } from '../numbers.js';
import type { LuaTable } from '../table.js';
import type { LuaValue } from '../value.js';
import { checkNumber, checkString, createLibrary, optionalInteger } from './args.js';
import { decodeFloat, decodeInteger, encodeFloat, encodeInteger } from './binary.js';

const MAX_INTEGER_SIZE = 32;
const NATIVE_ALIGNMENT = 8;
const INT_MAX = 2 ** 31 - 1;

interface Item {
  option: string;
  size: number;
  /** Bytes to skip before the item, given the alignment in force. */
  padding: number;
  littleEndian: boolean;
}

/** Walks a format string, applying the options that only change how later items are laid out. */
class FormatReader {
  private at = 0;
  private littleEndian = true;
  private alignment = 1;

  constructor(private readonly format: string) {}

  /** The next item that takes up space or a value, for data that starts at `offset`. */
  next(offset: number): Item | undefined {
    while (this.at < this.format.length) {
      const option = this.format.charAt(this.at++);
      if (option === '\0') return undefined;
      const size = this.sizeOf(option);
      if (size !== undefined) {
        return { option, size, padding: this.paddingFor(option, size, offset), littleEndian: this.littleEndian };
      }
      this.control(option);
    }
    return undefined;
  }

  private sizeOf(option: string): number | undefined {
    switch (option) {
      case 'b':
      case 'B':
      case 'x':
        return 1;
      case 'h':
      case 'H':
        return 2;
      case 'f':
        return 4;
      case 'l':
      case 'L':
      case 'T':
      case 'd':
        return 8;
      case 's':
        return 0;
      case 'c':
        return this.number(1);
      case 'i':
      case 'I': {
        const size = this.number(4);
        if (size > MAX_INTEGER_SIZE) {
          throw new RaisedError(`integral size ${size} is larger than limit of ${MAX_INTEGER_SIZE}`);
        }
        return size;
      }
      default:
        return undefined;
    }
  }

  private control(option: string): void {
    switch (option) {
      case ' ':
        return;
      case '>':
        this.littleEndian = false;
        return;
      case '<':
        this.littleEndian = true;
        return;
      case '!': {
        const alignment = this.number(NATIVE_ALIGNMENT);
        if (alignment === 0 || (alignment & (alignment - 1)) !== 0) {
          throw new RaisedError(`alignment ${alignment} is not a power of 2`);
        }
        this.alignment = alignment;
        return;
      }
      default:
        throw new ArgumentError(1, `invalid format option '${option}'`);
    }
  }

  private number(fallback: number): number {
    const digits = /^\d*/.exec(this.format.slice(this.at))![0];
    if (digits === '') return fallback;
    this.at += digits.length;
    const value = Number(digits);
    if (value > INT_MAX) throw new RaisedError('integral size overflow');
    return value;
  }

  private paddingFor(option: string, size: number, offset: number): number {
    if (size === 0 || option === 'c') return 0;
    const unit = Math.min(size, this.alignment);
    return (unit - (offset & (unit - 1))) & (unit - 1);
  }
}

/** Roberto Ierusalimschy's struct library, as bundled with Redis. */
export function createStructLibrary(): LuaTable {
  return createLibrary({ pack, unpack, size });
}

function pack(given: LuaValue[]): LuaValue[] {
  const reader = new FormatReader(checkString(given, 0));
  // The C function pushes a nil to separate the arguments from its buffer, and that nil
  // is what a missing first argument reads as.
  const args = [...given, undefined];
  let result = '';
  let argument = 1;
  for (let item = reader.next(0); item !== undefined; item = reader.next(result.length)) {
    const { option, size, littleEndian } = item;
    result += '\0'.repeat(item.padding);
    switch (option) {
      case 'x':
        result += '\0';
        break;
      case 'f':
        result += encodeFloat(checkNumber(args, argument++), 4, littleEndian);
        break;
      case 'd':
        result += encodeFloat(checkNumber(args, argument++), 8, littleEndian);
        break;
      case 'c':
      case 's': {
        const text = checkString(args, argument++);
        const length = size === 0 ? text.length : size;
        if (text.length < length) throw new ArgumentError(argument + 1, 'string too short');
        result += text.slice(0, length);
        if (option === 's') result += '\0';
        break;
      }
      default: {
        const value = checkNumber(args, argument++);
        const integer = value >= 2 ** 63 && value < 2 ** 64 ? value : toInt64(value);
        result += encodeInteger(BigInt(integer), size, littleEndian);
      }
    }
  }
  return [result];
}

function unpack(args: LuaValue[]): LuaValue[] {
  const reader = new FormatReader(checkString(args, 0));
  const data = checkString(args, 1);
  let position = optionalInteger(args, 2, 1) - 1;
  if (position < 0) {
    // The original compares unsigned sizes, so only -1 itself fails this first check.
    throw position === -1
      ? new ArgumentError(3, 'offset must be 1 or greater')
      : new ArgumentError(2, 'data string too short');
  }
  const requireBytes = (size: number) => {
    if (position + size > data.length) throw new ArgumentError(2, 'data string too short');
  };

  const values: LuaValue[] = [];
  for (let item = reader.next(position); item !== undefined; item = reader.next(position)) {
    const { option, littleEndian } = item;
    let { size } = item;
    position += item.padding;
    requireBytes(size);
    switch (option) {
      case 'x':
        break;
      case 'f':
        values.push(decodeFloat(data, position, 4, littleEndian));
        break;
      case 'd':
        values.push(decodeFloat(data, position, 8, littleEndian));
        break;
      case 'c':
        if (size === 0) {
          // "c0" takes its length from the value unpacked just before it.
          const length = values.length === 0 ? undefined : toNumber(values.pop());
          if (length === undefined) throw new RaisedError("format 'c0' needs a previous size");
          size = Math.trunc(length);
          if (size < 0) throw new ArgumentError(2, 'data string too short');
          requireBytes(size);
        }
        values.push(data.substr(position, size));
        break;
      case 's': {
        const end = data.indexOf('\0', position);
        if (end < 0) throw new RaisedError('unfinished string in data');
        values.push(data.slice(position, end));
        size = end - position + 1;
        break;
      }
      default:
        values.push(decodeInteger(data, position, size, option === option.toLowerCase(), littleEndian));
    }
    position += size;
  }
  values.push(position + 1);
  return values;
}

function size(args: LuaValue[]): LuaValue[] {
  const reader = new FormatReader(checkString(args, 0));
  let total = 0;
  for (let item = reader.next(0); item !== undefined; item = reader.next(total)) {
    if (item.option === 's') throw new ArgumentError(1, "option 's' has no fixed size");
    if (item.option === 'c' && item.size === 0) throw new ArgumentError(1, "option 'c0' has no fixed size");
    total += item.padding + item.size;
  }
  return [total];
}
