import { respArray, respBulk, respInt, respMap, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import { intArg } from '../numbers.js';
import type { CommandContext } from './spec.js';

/** Redis refuses when its table of 32-bit lengths would exceed `proto-max-bulk-len`. */
const MAX_TABLE_CELLS = (512 * 1024 * 1024) / 4;

interface Match {
  a: [start: number, end: number];
  b: [start: number, end: number];
}

interface LcsOptions {
  mode: 'text' | 'length' | 'matches';
  minLength: number;
  withLength: boolean;
}

function lcsOptions(args: string[]): LcsOptions {
  let [length, matches, withLength, minLength] = [false, false, false, 0];
  for (let i = 0; i < args.length; i++) {
    const option = args[i].toUpperCase();
    if (option === 'IDX') matches = true;
    else if (option === 'LEN') length = true;
    else if (option === 'WITHMATCHLEN') withLength = true;
    else if (option === 'MINMATCHLEN' && i + 1 < args.length) minLength = Math.max(0, intArg(args[++i]));
    else throw syntaxError();
  }
  if (length && matches) throw new RedisError('ERR If you want both the length and indexes, please just use IDX.');
  return { mode: matches ? 'matches' : length ? 'length' : 'text', minLength, withLength };
}

export function longestCommonSubsequence({ args, ks }: CommandContext): RespValue {
  const [keyA, keyB, ...rest] = args;
  if ([keyA, keyB].some((key) => (ks.peek(key)?.type ?? 'string') !== 'string')) {
    throw new RedisError('ERR The specified keys must contain string values');
  }
  const a = ks.read(keyA, 'string') ?? '';
  const b = ks.read(keyB, 'string') ?? '';
  const { mode, minLength, withLength } = lcsOptions(rest);
  if ((a.length + 1) * (b.length + 1) > MAX_TABLE_CELLS) {
    throw new RedisError('ERR Insufficient memory, transient memory for LCS exceeds proto-max-bulk-len');
  }
  const { text, matches } = align(a, b);
  if (mode === 'text') return respBulk(text);
  if (mode === 'length') return respInt(text.length);

  const shown = matches.filter((m) => m.a[1] - m.a[0] + 1 >= minLength);
  return respMap([
    [
      respBulk('matches'),
      respArray(
        shown.map((m) =>
          respArray([
            respArray(m.a.map(respInt)),
            respArray(m.b.map(respInt)),
            ...(withLength ? [respInt(m.a[1] - m.a[0] + 1)] : [])
          ])
        )
      )
    ],
    [respBulk('len'), respInt(text.length)]
  ]);
}

/** Matches come from the end of the strings to the start, the order in which Redis finds them. */
function align(a: string, b: string): { text: string; matches: Match[] } {
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const at = i * width + j;
      table[at] = a[i - 1] === b[j - 1] ? table[at - width - 1] + 1 : Math.max(table[at - width], table[at - 1]);
    }
  }

  const matches: Match[] = [];
  const reversed: string[] = [];
  let [i, j] = [a.length, b.length];
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      i--;
      j--;
      reversed.push(a[i]);
      const last = matches.at(-1);
      if (last && last.a[0] === i + 1 && last.b[0] === j + 1) {
        last.a[0] = i;
        last.b[0] = j;
      } else {
        matches.push({ a: [i, i], b: [j, j] });
      }
    } else if (table[(i - 1) * width + j] > table[i * width + j - 1]) i--;
    else j--;
  }
  return { text: reversed.reverse().join(''), matches };
}
