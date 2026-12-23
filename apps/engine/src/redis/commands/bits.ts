import { RESP_NULL, respArray, respInt, type RespValue } from '../../resp/codec.js';
import { fromUint8, toUint8 } from '../bytes.js';
import { RedisError, syntaxError } from '../errors.js';
import { int64Arg, intArg } from '../numbers.js';
import { ONE_KEY, type CommandContext, type CommandFlag, type DataCommand, type KeySpec } from './spec.js';
import { checkStringSize, rewriteString } from './strings.js';

/** 512 MB, the longest string Redis allows, in bits. */
const MAX_BITS = 2n ** 32n;

/** `#3` counts in fields of `width` bits instead of single bits. */
function bitOffsetArg(raw: string, width = 0): number {
  const invalid = new RedisError('ERR bit offset is not an integer or out of range');
  const scaled = width > 0 && raw.startsWith('#');
  const offset = int64Arg(scaled ? raw.slice(1) : raw, invalid) * (scaled ? BigInt(width) : 1n);
  if (offset < 0n || offset >= MAX_BITS) throw invalid;
  return Number(offset);
}

/** The string as bytes that may be changed, zero padded to at least `size`. */
function paddedBytes(value: string, size: number): Uint8Array {
  checkStringSize(size);
  const out = new Uint8Array(Math.max(value.length, size));
  out.set(toUint8(value));
  return out;
}

/** Bit 0 is the most significant bit of the first byte. */
const bitAt = (bytes: Uint8Array, at: number): number => ((bytes[at >> 3] ?? 0) >> (7 - (at & 7))) & 1;

function putBit(bytes: Uint8Array, at: number, bit: number): void {
  const mask = 0x80 >> (at & 7);
  if (bit) bytes[at >> 3] |= mask;
  else bytes[at >> 3] &= ~mask;
}

function setBit({ args: [key, rawOffset, rawBit], ks }: CommandContext): RespValue {
  const offset = bitOffsetArg(rawOffset);
  const invalid = new RedisError('ERR bit is not an integer or out of range');
  const bit = intArg(rawBit, invalid);
  if (bit !== 0 && bit !== 1) throw invalid;
  const bytes = paddedBytes(ks.read(key, 'string') ?? '', Math.floor(offset / 8) + 1);
  const old = bitAt(bytes, offset);
  putBit(bytes, offset, bit);
  rewriteString(ks, key, fromUint8(bytes));
  return respInt(old);
}

function getBit({ args: [key, rawOffset], ks }: CommandContext): RespValue {
  const offset = bitOffsetArg(rawOffset);
  const byte = (ks.read(key, 'string') ?? '').charCodeAt(Math.floor(offset / 8)) || 0;
  return respInt((byte >> (7 - (offset % 8))) & 1);
}

// ---------------------------------------------------------------- ranges

/** Resolves `start end [BYTE | BIT]` to an inclusive range of bits. Null when it is empty. */
function bitRange(length: number, start: number, end: number, unit = 'BYTE'): { from: number; to: number } | null {
  const name = unit.toUpperCase();
  if (name !== 'BYTE' && name !== 'BIT') throw syntaxError();
  const size = name === 'BIT' ? 1 : 8;
  const total = (length * 8) / size;
  const resolve = (index: number) => Math.max(0, index < 0 ? total + index : index);
  const [first, last] = [resolve(start), Math.min(resolve(end), total - 1)];
  return first > last ? null : { from: first * size, to: (last + 1) * size - 1 };
}

function countOnes(bytes: Uint8Array, from: number, to: number): number {
  let count = 0;
  for (let at = from; at <= to; ) {
    if ((at & 7) === 0 && at + 7 <= to) {
      for (let byte = bytes[at >> 3]; byte; byte &= byte - 1) count++;
      at += 8;
    } else count += bitAt(bytes, at++);
  }
  return count;
}

function findBit(bytes: Uint8Array, bit: number, from: number, to: number): number {
  const skipped = bit ? 0x00 : 0xff;
  for (let at = from; at <= to; ) {
    if ((at & 7) === 0 && bytes[at >> 3] === skipped) at += 8;
    else if (bitAt(bytes, at) === bit) return at;
    else at++;
  }
  return -1;
}

function bitCount({ args: [key, start, end, unit, ...extra], ks }: CommandContext): RespValue {
  const value = ks.read(key, 'string');
  if (value === undefined) return respInt(0);
  if ((start !== undefined && end === undefined) || extra.length > 0) throw syntaxError();
  const [first, last] = start === undefined ? [0, -1] : [intArg(start), intArg(end)];
  const range = bitRange(value.length, first, last, unit);
  // Two negative indexes in the wrong order are empty here even if both clamp to 0. BITPOS differs.
  const reversed = first < 0 && last < 0 && first > last;
  return respInt(range && !reversed ? countOnes(toUint8(value), range.from, range.to) : 0);
}

function bitPosition({ args: [key, rawBit, start, end, unit, ...extra], ks }: CommandContext): RespValue {
  const bit = intArg(rawBit);
  if (bit !== 0 && bit !== 1) throw new RedisError('ERR The bit argument must be 1 or 0.');
  const value = ks.read(key, 'string');
  if (value === undefined) return respInt(bit ? -1 : 0);
  if (extra.length > 0) throw syntaxError();
  const from = intArg(start ?? '0');
  // Redis reads the unit before the end of the range, which decides which error a bad call gets.
  if (unit !== undefined) bitRange(0, 0, 0, unit);
  const range = bitRange(value.length, from, intArg(end ?? '-1'), unit);
  if (!range) return respInt(-1);
  const found = findBit(toUint8(value), bit, range.from, range.to);
  // Without an end the string counts as followed by endless zeros.
  const beyond = found === -1 || found > range.to;
  return respInt(!beyond ? found : bit === 0 && end === undefined ? value.length * 8 : -1);
}

// ---------------------------------------------------------------- BITOP

const COMBINE: Record<string, (a: number, b: number) => number> = {
  AND: (a, b) => a & b,
  OR: (a, b) => a | b,
  XOR: (a, b) => a ^ b
};

function bitOperation({ args: [rawName, target, ...keys], ks }: CommandContext): RespValue {
  const name = rawName.toUpperCase();
  const combine = COMBINE[name];
  if (!combine && name !== 'NOT') throw syntaxError();
  if (name === 'NOT' && keys.length !== 1) throw new RedisError('ERR BITOP NOT must be called with a single source key.');

  const sources = keys.map((key) => toUint8(ks.read(key, 'string') ?? ''));
  const length = Math.max(...sources.map((s) => s.length));
  if (length === 0) {
    ks.delete(target);
    return respInt(0);
  }
  const out = Uint8Array.from({ length }, (_, i) =>
    combine ? sources.map((s) => s[i] ?? 0).reduce(combine) : ~sources[0][i]
  );
  ks.putString(target, fromUint8(out));
  return respInt(length);
}

// ---------------------------------------------------------------- BITFIELD

type Overflow = 'WRAP' | 'SAT' | 'FAIL';

interface FieldOperation {
  kind: 'GET' | 'SET' | 'INCRBY';
  signed: boolean;
  width: number;
  offset: number;
  operand: bigint;
  overflow: Overflow;
}

const OPERANDS: Record<string, number> = { GET: 2, SET: 3, INCRBY: 3 };

function fieldType(raw: string): { signed: boolean; width: number } {
  const [, sign, digits] = /^([iu])(.*)$/.exec(raw) ?? [];
  const invalid = new RedisError(
    'ERR Invalid bitfield type. Use something like i16 u8. Note that u64 is not supported but i64 is.'
  );
  if (!sign) throw invalid;
  const width = intArg(digits, invalid);
  if (width < 1 || width > (sign === 'i' ? 64 : 63)) throw invalid;
  return { signed: sign === 'i', width };
}

function fieldOperations(args: string[]): FieldOperation[] {
  const out: FieldOperation[] = [];
  let overflow: Overflow = 'WRAP';
  for (let i = 0; i < args.length; ) {
    const kind = args[i].toUpperCase();
    const rest = args.slice(i + 1);
    if (kind === 'OVERFLOW' && rest.length > 0) {
      const mode = rest[0].toUpperCase();
      if (mode !== 'WRAP' && mode !== 'SAT' && mode !== 'FAIL') throw new RedisError('ERR Invalid OVERFLOW type specified');
      overflow = mode;
      i += 2;
      continue;
    }
    if ((kind !== 'GET' && kind !== 'SET' && kind !== 'INCRBY') || rest.length < OPERANDS[kind]) throw syntaxError();
    const type = fieldType(rest[0]);
    const offset = bitOffsetArg(rest[1], type.width);
    out.push({ kind, ...type, offset, operand: kind === 'GET' ? 0n : int64Arg(rest[2]), overflow });
    i += 1 + OPERANDS[kind];
  }
  return out;
}

function readField(bytes: Uint8Array, { offset, width, signed }: FieldOperation): bigint {
  let n = 0n;
  for (let i = 0; i < width; i++) n = (n << 1n) | BigInt(bitAt(bytes, offset + i));
  return signed ? BigInt.asIntN(width, n) : n;
}

function writeField(bytes: Uint8Array, { offset, width }: FieldOperation, value: bigint): void {
  for (let i = 0; i < width; i++) putBit(bytes, offset + i, Number((value >> BigInt(width - 1 - i)) & 1n));
}

/** Fits `n` into the field by the rule in force. Null means FAIL refused it. */
function fitField(n: bigint, { signed, width, overflow }: FieldOperation): bigint | null {
  const max = 2n ** BigInt(signed ? width - 1 : width) - 1n;
  const min = signed ? -max - 1n : 0n;
  if (n >= min && n <= max) return n;
  if (overflow === 'FAIL') return null;
  if (overflow === 'SAT') return n > max ? max : min;
  return signed ? BigInt.asIntN(width, n) : BigInt.asUintN(width, n);
}

function applyField(bytes: Uint8Array, op: FieldOperation): RespValue {
  const old = readField(bytes, op);
  if (op.kind === 'GET') return respInt(old);
  // SET takes its operand as raw 64 bits, so for an unsigned field -1 is a huge number.
  const wanted = op.kind === 'INCRBY' ? old + op.operand : op.signed ? op.operand : BigInt.asUintN(64, op.operand);
  const next = fitField(wanted, op);
  if (next === null) return RESP_NULL;
  writeField(bytes, op, next);
  return respInt(op.kind === 'SET' ? old : next);
}

function bitField({ args: [key, ...rest], ks }: CommandContext, readOnly: boolean): RespValue {
  const operations = fieldOperations(rest);
  const writes = operations.filter((op) => op.kind !== 'GET');
  if (readOnly && writes.length > 0) throw new RedisError('ERR BITFIELD_RO only supports the GET subcommand');
  const value = ks.read(key, 'string') ?? '';
  const size = Math.max(0, ...writes.map((op) => Math.floor((op.offset + op.width - 1) / 8) + 1));
  const bytes = paddedBytes(value, size);
  const replies = operations.map((op) => applyField(bytes, op));
  if (writes.length > 0) rewriteString(ks, key, fromUint8(bytes));
  return respArray(replies);
}

const command = (name: string, arity: number, flags: CommandFlag[], run: DataCommand['run'], keys: KeySpec = ONE_KEY): DataCommand => ({
  name,
  arity,
  flags,
  keys,
  home: 'string',
  run
});

export const bitCommands: DataCommand[] = [
  command('SETBIT', 4, ['write', 'denyoom'], setBit),
  command('GETBIT', 3, ['readonly', 'fast'], getBit),
  command('BITCOUNT', -2, ['readonly'], bitCount),
  command('BITPOS', -3, ['readonly'], bitPosition),
  command('BITOP', -4, ['write', 'denyoom'], bitOperation, { first: 2, last: -1, step: 1 }),
  command('BITFIELD', -2, ['write', 'denyoom'], (ctx) => bitField(ctx, false)),
  command('BITFIELD_RO', -2, ['readonly', 'fast'], (ctx) => bitField(ctx, true))
];
