import { RedisError } from './errors.js';

const INDEX_BITS = 14;
const REGISTERS = 1 << INDEX_BITS;
const HASH_BITS = 64 - INDEX_BITS;
const HEADER_BYTES = 16;
const DENSE_BYTES = HEADER_BYTES + (REGISTERS * 6) / 8;
/** Redis switches to the dense form above these, see `hll-sparse-max-bytes`. */
const MAX_SPARSE_BYTES = 3000;
const MAX_SPARSE_VALUE = 32;
const ALPHA = 0.7213475204444817;
const U64 = (1n << 64n) - 1n;

/**
 * Redis' HyperLogLog: counts distinct elements within 0.81% in at most 12 KB. The bytes follow
 * Redis' own format, so a key is an ordinary string and estimates match Redis to the digit.
 */
export class HyperLogLog {
  private constructor(
    private readonly registers: Uint8Array,
    private dense: boolean
  ) {}

  static empty(): HyperLogLog {
    return new HyperLogLog(new Uint8Array(REGISTERS), false);
  }

  static parse(raw: string): HyperLogLog {
    const encoding = raw.charCodeAt(4);
    if (raw.length < HEADER_BYTES || !raw.startsWith('HYLL') || encoding > 1 || (encoding === 0 && raw.length !== DENSE_BYTES)) {
      throw new RedisError('WRONGTYPE Key is not a valid HyperLogLog string value.');
    }
    const registers = new Uint8Array(REGISTERS);
    if (encoding === 0) readDense(raw, registers);
    else readSparse(raw, registers);
    return new HyperLogLog(registers, encoding === 0);
  }

  /** True when the element changed the estimate's registers. */
  add(element: string): boolean {
    const hash = murmurHash64(element);
    const index = Number(hash & BigInt(REGISTERS - 1));
    let rest = (hash >> BigInt(INDEX_BITS)) | (1n << BigInt(HASH_BITS));
    let zeros = 1;
    for (; (rest & 1n) === 0n; rest >>= 1n) zeros++;
    if (zeros <= this.registers[index]) return false;
    this.registers[index] = zeros;
    return true;
  }

  merge(other: HyperLogLog): void {
    this.dense ||= other.dense;
    other.registers.forEach((value, i) => {
      if (value > this.registers[i]) this.registers[i] = value;
    });
  }

  /** Otmar Ertl's estimator, the one Redis uses since version 5. */
  count(): number {
    const histogram = new Array<number>(64).fill(0);
    for (const value of this.registers) histogram[value]++;
    let z = REGISTERS * tau((REGISTERS - histogram[HASH_BITS + 1]) / REGISTERS);
    for (let i = HASH_BITS; i >= 1; i--) z = (z + histogram[i]) * 0.5;
    z += REGISTERS * sigma(histogram[0] / REGISTERS);
    return Math.round((ALPHA * REGISTERS * REGISTERS) / z);
  }

  serialize(): string {
    const sparse = this.dense ? null : writeSparse(this.registers);
    this.dense = sparse === null;
    // The last header byte marks the cached count as stale. We never store one.
    return `HYLL${sparse === null ? '\0' : '\x01'}${'\0'.repeat(10)}\x80${sparse ?? writeDense(this.registers)}`;
  }
}

function sigma(x: number): number {
  if (x === 1) return Infinity;
  let y = 1;
  let z = x;
  for (let last = NaN; last !== z; ) {
    x *= x;
    last = z;
    z += x * y;
    y += y;
  }
  return z;
}

function tau(x: number): number {
  if (x === 0 || x === 1) return 0;
  let y = 1;
  let z = 1 - x;
  for (let last = NaN; last !== z; ) {
    x = Math.sqrt(x);
    last = z;
    y *= 0.5;
    z -= (1 - x) ** 2 * y;
  }
  return z / 3;
}

// ---------------------------------------------------------------- dense: 6 bits per register

function readDense(raw: string, registers: Uint8Array): void {
  for (let i = 0; i < REGISTERS; i++) {
    const bit = i * 6;
    const at = HEADER_BYTES + (bit >> 3);
    const pair = raw.charCodeAt(at) | ((raw.charCodeAt(at + 1) || 0) << 8);
    registers[i] = (pair >> (bit & 7)) & 63;
  }
}

function writeDense(registers: Uint8Array): string {
  const bytes = new Uint8Array(DENSE_BYTES - HEADER_BYTES + 1);
  registers.forEach((value, i) => {
    const bit = i * 6;
    const shifted = value << (bit & 7);
    bytes[bit >> 3] |= shifted & 255;
    bytes[(bit >> 3) + 1] |= shifted >> 8;
  });
  return Array.from(bytes.subarray(0, -1), (byte) => String.fromCharCode(byte)).join('');
}

// ---------------------------------------------------------------- sparse: run lengths
// 00xxxxxx            1-64 empty registers
// 01xxxxxx xxxxxxxx   1-16384 empty registers
// 1vvvvvxx            1-4 registers that hold v+1

function readSparse(raw: string, registers: Uint8Array): void {
  let index = 0;
  for (let at = HEADER_BYTES; at < raw.length; at++) {
    const op = raw.charCodeAt(at);
    if (op & 0x80) {
      const length = (op & 3) + 1;
      if (index + length > REGISTERS) throw corrupted();
      registers.fill(((op >> 2) & 31) + 1, index, index + length);
      index += length;
    } else if (op & 0x40) index += (((op & 63) << 8) | raw.charCodeAt(++at)) + 1;
    else index += (op & 63) + 1;
  }
  if (index !== REGISTERS) throw corrupted();
}

const corrupted = () => new RedisError('INVALIDOBJ Corrupted HLL object detected');

/** Null when the sparse form would be too long or cannot hold a value. */
function writeSparse(registers: Uint8Array): string | null {
  const ops: number[] = [];
  for (let i = 0; i < REGISTERS; ) {
    const value = registers[i];
    if (value > MAX_SPARSE_VALUE) return null;
    let end = i + 1;
    while (end < REGISTERS && registers[end] === value) end++;
    for (let left = end - i; left > 0; ) {
      const run = Math.min(left, value > 0 ? 4 : REGISTERS);
      if (value > 0) ops.push(0x80 | ((value - 1) << 2) | (run - 1));
      else if (run > 64) ops.push(0x40 | ((run - 1) >> 8), (run - 1) & 255);
      else ops.push(run - 1);
      left -= run;
    }
    i = end;
  }
  if (ops.length + HEADER_BYTES > MAX_SPARSE_BYTES) return null;
  return String.fromCharCode(...ops);
}

/** 64-bit MurmurHash2 with the seed Redis uses. */
function murmurHash64(bytes: string): bigint {
  const m = 0xc6a4a7935bd1e995n;
  const word = (from: number, to: number): bigint => {
    let value = 0n;
    for (let i = to - 1; i >= from; i--) value = (value << 8n) | BigInt(bytes.charCodeAt(i));
    return value;
  };
  let h = 0xadc83b19n ^ ((BigInt(bytes.length) * m) & U64);
  const whole = bytes.length & ~7;
  for (let i = 0; i < whole; i += 8) {
    let k = (word(i, i + 8) * m) & U64;
    k = ((k ^ (k >> 47n)) * m) & U64;
    h = ((h ^ k) * m) & U64;
  }
  if (whole < bytes.length) h = ((h ^ word(whole, bytes.length)) * m) & U64;
  h = ((h ^ (h >> 47n)) * m) & U64;
  return h ^ (h >> 47n);
}
