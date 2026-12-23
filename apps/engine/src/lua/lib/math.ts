import { ArgumentError, RaisedError } from '../errors.js';
import type { LuaTable } from '../table.js';
import type { LuaValue } from '../value.js';
import { checkInt, checkNumber, createLibrary } from './args.js';

/**
 * The generator behind Redis's `math.random`: drand48's 48-bit linear congruential
 * sequence. It starts from a fixed seed, so scripts are deterministic.
 */
export class RandomSource {
  // The state in 16-bit limbs, lowest first. All products below fit in a double.
  private low = 0;
  private middle = 0;
  private high = 0;

  constructor() {
    this.seed(0);
  }

  seed(seed: number): void {
    this.low = 0x330e;
    this.middle = seed & 0xffff;
    this.high = (seed >>> 16) & 0xffff;
  }

  /** The next value in [0, 2^31), as lrand48 returns it. */
  next(): number {
    // state = state * 0x5DEECE66D + 0xB (mod 2^48)
    const { low, middle, high } = this;
    const a = low * 0xe66d + 0xb;
    const b = middle * 0xe66d + low * 0xdeec + Math.floor(a / 0x10000);
    const c = high * 0xe66d + middle * 0xdeec + low * 0x5 + Math.floor(b / 0x10000);
    this.low = a % 0x10000;
    this.middle = b % 0x10000;
    this.high = c % 0x10000;
    return this.high * 0x8000 + (this.middle >>> 1);
  }
}

const RANDOM_MAX = 2 ** 31 - 1;

export function createMathLibrary(random: RandomSource): LuaTable {
  const unary = (compute: (x: number) => number) => (args: LuaValue[]) => [compute(checkNumber(args, 0))];
  const binary = (compute: (x: number, y: number) => number) => (args: LuaValue[]) => [
    compute(checkNumber(args, 0), checkNumber(args, 1))
  ];
  const fmod = binary((x, y) => x % y);

  const library = createLibrary({
    abs: unary(Math.abs),
    acos: unary(Math.acos),
    asin: unary(Math.asin),
    atan2: binary(Math.atan2),
    atan: unary(Math.atan),
    ceil: unary(Math.ceil),
    cosh: unary(Math.cosh),
    cos: unary(Math.cos),
    deg: unary((x) => x / (Math.PI / 180)),
    exp: unary(Math.exp),
    floor: unary(Math.floor),
    fmod,
    frexp: (args) => splitExponent(checkNumber(args, 0)),
    ldexp(args) {
      const mantissa = checkNumber(args, 0);
      const exponent = checkInt(args, 1);
      // In two steps, so that results near the ends of the range do not overflow early.
      const half = Math.trunc(exponent / 2);
      return [mantissa * 2 ** half * 2 ** (exponent - half)];
    },
    log10: unary(Math.log10),
    log: unary(Math.log),
    max: (args) => [extreme(args, (candidate, best) => candidate > best)],
    min: (args) => [extreme(args, (candidate, best) => candidate < best)],
    modf(args) {
      const x = checkNumber(args, 0);
      const whole = Math.trunc(x);
      return [whole, Number.isFinite(x) || x !== x ? x - whole : 0];
    },
    pow: binary((x, y) => x ** y),
    rad: unary((x) => x * (Math.PI / 180)),
    random(args) {
      const fraction = (random.next() % RANDOM_MAX) / RANDOM_MAX;
      switch (args.length) {
        case 0:
          return [fraction];
        case 1: {
          const upper = checkInt(args, 0);
          if (upper < 1) throw new ArgumentError(1, 'interval is empty');
          return [Math.floor(fraction * upper) + 1];
        }
        case 2: {
          const lower = checkInt(args, 0);
          const upper = checkInt(args, 1);
          if (lower > upper) throw new ArgumentError(2, 'interval is empty');
          return [Math.floor(fraction * (upper - lower + 1)) + lower];
        }
        default:
          throw new RaisedError('wrong number of arguments');
      }
    },
    randomseed(args) {
      random.seed(checkInt(args, 0));
      return [];
    },
    sinh: unary(Math.sinh),
    sin: unary(Math.sin),
    sqrt: unary(Math.sqrt),
    tanh: unary(Math.tanh),
    tan: unary(Math.tan)
  });
  library.set('pi', Math.PI);
  library.set('huge', Infinity);
  library.set('mod', library.get('fmod'));
  return library;
}

function extreme(args: LuaValue[], isBetter: (candidate: number, best: number) => boolean): number {
  let best = checkNumber(args, 0);
  for (let i = 1; i < args.length; i++) {
    const candidate = checkNumber(args, i);
    if (isBetter(candidate, best)) best = candidate;
  }
  return best;
}

/** C's frexp: x = mantissa * 2^exponent with the mantissa in [0.5, 1). */
function splitExponent(x: number): [mantissa: number, exponent: number] {
  if (x === 0 || !Number.isFinite(x)) return [x, 0];
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  let bias = 1022;
  if (((view.getUint16(0) >> 4) & 0x7ff) === 0) {
    // Subnormal: scale into the normal range first.
    view.setFloat64(0, x * 2 ** 54);
    bias += 54;
  }
  const head = view.getUint16(0);
  view.setUint16(0, (head & 0x800f) | (1022 << 4));
  return [view.getFloat64(0), ((head >> 4) & 0x7ff) - bias];
}
