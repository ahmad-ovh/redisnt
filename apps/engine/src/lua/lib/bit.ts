import type { LuaTable } from '../table.js';
import type { LuaValue } from '../value.js';
import { checkNumber, createLibrary } from './args.js';

/** Adding 2^52 + 2^51 pushes the integer part of a double into its low mantissa bits. */
const ROUNDING_BIAS = 6755399441055744;

const double = new Float64Array(1);
const halves = new Int32Array(double.buffer);
// Which half holds the low bits depends on the byte order of the machine.
double[0] = 1;
const LOW_HALF = halves[0] === 0 ? 0 : 1;

/**
 * BitOp's conversion: rounds half to even and wraps modulo 2^32. JavaScript's `| 0`
 * truncates instead, so 1.5 would come out as 1.
 */
function toBits(args: LuaValue[], index: number): number {
  double[0] = checkNumber(args, index) + ROUNDING_BIAS;
  return halves[LOW_HALF];
}

/** The LuaJIT-compatible BitOp library. Results are signed 32-bit integers. */
export function createBitLibrary(): LuaTable {
  const fold = (combine: (a: number, b: number) => number) => (args: LuaValue[]) => {
    let result = toBits(args, 0);
    for (let i = 1; i < args.length; i++) result = combine(result, toBits(args, i));
    return [result];
  };
  const shift = (compute: (value: number, count: number) => number) => (args: LuaValue[]) => [
    compute(toBits(args, 0), toBits(args, 1) & 31) | 0
  ];

  return createLibrary({
    tobit: (args) => [toBits(args, 0)],
    bnot: (args) => [~toBits(args, 0)],
    band: fold((a, b) => a & b),
    bor: fold((a, b) => a | b),
    bxor: fold((a, b) => a ^ b),
    lshift: shift((value, count) => value << count),
    rshift: shift((value, count) => value >>> count),
    arshift: shift((value, count) => value >> count),
    rol: shift((value, count) => (value << count) | (value >>> (32 - count))),
    ror: shift((value, count) => (value >>> count) | (value << (32 - count))),
    bswap(args) {
      const value = toBits(args, 0);
      return [(value << 24) | ((value & 0xff00) << 8) | ((value >>> 8) & 0xff00) | (value >>> 24)];
    },
    tohex(args) {
      const value = toBits(args, 0);
      const requested = args.length < 2 ? 8 : toBits(args, 1);
      const digits = Math.min(Math.abs(requested), 8);
      const text = (value >>> 0).toString(16).padStart(8, '0').slice(8 - digits);
      return [requested < 0 ? text.toUpperCase() : text];
    }
  });
}
