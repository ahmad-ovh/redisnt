import type { Meter } from './args.js';
import { ArgumentError, RaisedError } from '../errors.js';
import { toInt64 } from '../numbers.js';
import { LuaTable } from '../table.js';
import type { LuaValue } from '../value.js';
import { checkInteger, checkString, createLibrary, optionalInteger } from './args.js';
import { decodeFloat, decodeInteger, encodeFloat, encodeInteger } from './binary.js';

/** Tables nested deeper than this are encoded as nil, which also takes care of cycles. */
const MAX_NESTING = 16;

const byte = (code: number) => String.fromCharCode(code);

/** Salvatore Sanfilippo's lua-cmsgpack, as bundled with Redis. */
export function createCmsgpackLibrary(meter: Meter): LuaTable {
  const library = createLibrary({
    pack(args) {
      if (args.length === 0) throw new ArgumentError(0, 'MessagePack pack needs input.');
      return [args.map((value) => encode(value, 0, meter)).join('')];
    },
    unpack: (args) => unpack(checkString(args, 0), 0, 0),
    unpack_one: (args) => unpack(checkString(args, 0), 1, optionalInteger(args, 1, 0)),
    unpack_limit: (args) => unpack(checkString(args, 0), checkInteger(args, 1), optionalInteger(args, 2, 0))
  });
  library.set('_NAME', 'cmsgpack');
  library.set('_VERSION', 'lua-cmsgpack 0.4.0');
  library.set('_COPYRIGHT', 'Copyright (C) 2012, Salvatore Sanfilippo');
  library.set('_DESCRIPTION', 'MessagePack C implementation for Lua');
  return library;
}

function encode(value: LuaValue, depth: number, meter: Meter): string {
  meter.spend(typeof value === 'string' ? 1 + (value.length >> 6) : 1);
  if (typeof value === 'string') return encodeLength(value.length, STRING_PREFIXES) + value;
  if (typeof value === 'number') return encodeNumber(value);
  if (typeof value === 'boolean') return byte(value ? 0xc3 : 0xc2);
  if (value instanceof LuaTable && depth < MAX_NESTING) return encodeTable(value, depth, meter);
  return byte(0xc0);
}

interface LengthPrefixes {
  /** First byte and largest length of the form that packs the length into that byte. */
  fix: readonly [code: number, limit: number];
  /** The remaining forms: first byte and size of the length that follows it. */
  sized: readonly (readonly [code: number, size: number])[];
}

const STRING_PREFIXES: LengthPrefixes = { fix: [0xa0, 31], sized: [[0xd9, 1], [0xda, 2], [0xdb, 4]] };
const ARRAY_PREFIXES: LengthPrefixes = { fix: [0x90, 15], sized: [[0xdc, 2], [0xdd, 4]] };
const MAP_PREFIXES: LengthPrefixes = { fix: [0x80, 15], sized: [[0xde, 2], [0xdf, 4]] };

function encodeLength(length: number, { fix, sized }: LengthPrefixes): string {
  if (length <= fix[1]) return byte(fix[0] | length);
  const [code, size] = sized.find(([, bytes]) => length < 2 ** (8 * bytes)) ?? sized[sized.length - 1];
  return byte(code) + encodeInteger(BigInt(length), size);
}

function encodeNumber(n: number): string {
  if (toInt64(n) !== n) {
    return Math.fround(n) === n ? byte(0xca) + encodeFloat(n, 4) : byte(0xcb) + encodeFloat(n, 8);
  }
  if (n >= 0) {
    if (n <= 0x7f) return byte(n);
    const [code, size] = n <= 0xff ? [0xcc, 1] : n <= 0xffff ? [0xcd, 2] : n <= 0xffffffff ? [0xce, 4] : [0xcf, 8];
    return byte(code) + encodeInteger(BigInt(n), size);
  }
  if (n >= -32) return byte(256 + n);
  const [code, size] = n >= -128 ? [0xd0, 1] : n >= -32768 ? [0xd1, 2] : n >= -(2 ** 31) ? [0xd2, 4] : [0xd3, 8];
  return byte(code) + encodeInteger(BigInt(n), size);
}

function encodeTable(table: LuaTable, depth: number, meter: Meter): string {
  const entries = [...table.entries()];
  if (isSequence(entries)) {
    const items = table.toArray();
    return encodeLength(items.length, ARRAY_PREFIXES) + items.map((item) => encode(item, depth + 1, meter)).join('');
  }
  const pairs = entries.map(([key, value]) => encode(key, depth + 1, meter) + encode(value, depth + 1, meter));
  return encodeLength(pairs.length, MAP_PREFIXES) + pairs.join('');
}

/** Whether the keys are exactly 1..n. An empty table counts, and becomes an empty array. */
function isSequence(entries: [LuaValue, LuaValue][]): boolean {
  let highest = 0;
  for (const [key] of entries) {
    if (typeof key !== 'number' || key <= 0 || !Number.isInteger(key)) return false;
    highest = Math.max(highest, key);
  }
  return highest === entries.length;
}

function unpack(data: string, limit: number, offset: number): LuaValue[] {
  if (offset < 0 || limit < 0) {
    // The original passes the length here where the message talks about the limit.
    throw new RaisedError(`Invalid request to unpack with offset of ${offset} and limit of ${data.length}.`);
  }
  if (offset > data.length) {
    throw new RaisedError(`Start offset ${offset} greater than input length ${data.length}.`);
  }
  const decodesAll = limit === 0 && offset === 0;
  const decoder = new Decoder(data, offset);
  const values: LuaValue[] = [];
  while (!decoder.isDone && (decodesAll || values.length < limit)) values.push(decoder.decode());
  if (!decodesAll) values.unshift(decoder.isDone ? -1 : decoder.position);
  return values;
}

class Decoder {
  constructor(private readonly data: string, public position: number) {}

  get isDone(): boolean {
    return this.position >= this.data.length;
  }

  decode(): LuaValue {
    const code = this.data.charCodeAt(this.take(1));
    if (code < 0x80) return code;
    if (code < 0x90) return this.map(code & 15);
    if (code < 0xa0) return this.array(code & 15);
    if (code < 0xc0) return this.string(code & 31);
    if (code >= 0xe0) return code - 256;
    switch (code) {
      case 0xc0:
        return undefined;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xca:
        return decodeFloat(this.data, this.take(4), 4);
      case 0xcb:
        return decodeFloat(this.data, this.take(8), 8);
      case 0xcc:
      case 0xcd:
      case 0xce:
      case 0xcf:
        return this.integer(1 << (code - 0xcc), false);
      case 0xd0:
      case 0xd1:
      case 0xd2:
      case 0xd3:
        return this.integer(1 << (code - 0xd0), true);
      case 0xd9:
      case 0xda:
      case 0xdb:
        return this.string(this.integer(1 << (code - 0xd9), false));
      case 0xdc:
      case 0xdd:
        return this.array(this.integer(2 << (code - 0xdc), false));
      case 0xde:
      case 0xdf:
        return this.map(this.integer(2 << (code - 0xde), false));
      default:
        throw new RaisedError('Bad data format in input.');
    }
  }

  /** Consumes `size` bytes and returns where they start. */
  private take(size: number): number {
    const start = this.position;
    if (start + size > this.data.length) throw new RaisedError('Missing bytes in input.');
    this.position += size;
    return start;
  }

  private integer(size: number, isSigned: boolean): number {
    return decodeInteger(this.data, this.take(size), size, isSigned);
  }

  private string(length: number): string {
    const start = this.take(length);
    return this.data.slice(start, start + length);
  }

  private array(length: number): LuaTable {
    const table = new LuaTable();
    for (let i = 1; i <= length; i++) table.set(i, this.decode());
    return table;
  }

  private map(length: number): LuaTable {
    const table = new LuaTable();
    for (let i = 0; i < length; i++) {
      const key = this.decode();
      const value = this.decode();
      if (key === undefined) throw new RaisedError('table index is nil', 0);
      if (key !== key) throw new RaisedError('table index is NaN', 0);
      table.set(key, value);
    }
    return table;
  }
}
