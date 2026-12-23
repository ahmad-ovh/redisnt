import { RESP_NULL, RESP_OK, respArray, respBulk, respInt, type RespValue } from '../../resp/codec.js';
import { MAX_ITEM_BYTES } from '../../storage/placement.js';
import { notFloat, RedisError, syntaxError, wrongArity } from '../errors.js';
import type { Keyspace } from '../keyspace.js';
import { inInt64, int64Arg, intArg } from '../numbers.js';
import { longestCommonSubsequence } from './lcs.js';
import { addLongDoubles, formatLongDouble, parseLongDouble } from './longDouble.js';
import { ALL_KEYS, ONE_KEY, type CommandContext, type CommandFlag, type DataCommand, type KeySpec } from './spec.js';

const MAX_INT64 = 2n ** 63n - 1n;
/** Redis' own limit, `proto-max-bulk-len`. */
const MAX_STRING_BYTES = 512 * 1024 * 1024;

/** Reads `EX 10`, `PX 10`, `EXAT 10` or `PXAT 10` as an absolute time in milliseconds. */
export function expiryArg(option: string, raw: string | undefined, command: string, now: number): number {
  if (raw === undefined) throw syntaxError();
  const invalid = new RedisError(`ERR invalid expire time in '${command}' command`);
  const n = int64Arg(raw);
  if (n <= 0n) throw invalid;
  const ms = option.startsWith('EX') ? n * 1000n : n;
  const at = option.endsWith('AT') ? ms : ms + BigInt(now);
  if (at > MAX_INT64) throw invalid;
  return storableTime(at);
}

/** Items carry their expiry as a date, and dates end in the year 275760. */
export const storableTime = (ms: bigint): number => Math.min(Number(ms), 8.64e15);

/** Refuses a string before it is built, when no Minecraft item could hold it. */
export function checkStringSize(bytes: number): void {
  if (bytes > MAX_STRING_BYTES) {
    throw new RedisError('ERR string exceeds maximum allowed size (proto-max-bulk-len)');
  }
  if (bytes > MAX_ITEM_BYTES) {
    throw new RedisError(`ERR value is too big for one Minecraft item (${MAX_ITEM_BYTES / 1024} KB)`);
  }
}

interface StringOptions {
  expiry: { option: string; raw: string } | null;
  condition: 'NX' | 'XX' | null;
  keepTtl: boolean;
  persist: boolean;
  returnOld: boolean;
}

/** Options shared by SET and GETEX. Only the syntax is checked; the expiry is read later, as in Redis. */
function stringOptions(options: string[], command: 'set' | 'getex'): StringOptions {
  const out: StringOptions = { expiry: null, condition: null, keepTtl: false, persist: false, returnOld: false };
  const isSet = command === 'set';
  for (let i = 0; i < options.length; i++) {
    const option = options[i].toUpperCase();
    if (isSet && (option === 'NX' || option === 'XX') && (out.condition ?? option) === option) out.condition = option;
    else if (isSet && option === 'GET') out.returnOld = true;
    else if (isSet && option === 'KEEPTTL' && !out.expiry) out.keepTtl = true;
    else if (!isSet && option === 'PERSIST' && !out.expiry) out.persist = true;
    else if (/^(EX|PX)(AT)?$/.test(option) && i + 1 < options.length) {
      if (out.keepTtl || out.persist || (out.expiry && out.expiry.option !== option)) throw syntaxError();
      out.expiry = { option, raw: options[++i] };
    } else throw syntaxError();
  }
  return out;
}

function set({ args, ks, now }: CommandContext): RespValue {
  const [key, value, ...options] = args;
  const { expiry, condition, keepTtl, returnOld } = stringOptions(options, 'set');
  const expireAt = expiry && expiryArg(expiry.option, expiry.raw, 'set', now);
  const old = returnOld ? ks.read(key, 'string') : undefined;
  const existing = ks.peek(key);
  const blocked = condition === 'NX' ? existing !== undefined : condition === 'XX' && existing === undefined;
  if (!blocked) ks.putString(key, value, keepTtl ? existing?.expireAt ?? null : expireAt);
  if (returnOld) return respBulk(old ?? null);
  return blocked ? RESP_NULL : RESP_OK;
}

function getEx({ args, ks, now }: CommandContext): RespValue {
  const [key, ...options] = args;
  const { expiry, persist } = stringOptions(options, 'getex');
  const value = ks.read(key, 'string');
  if (value === undefined) return RESP_NULL;
  if (expiry) ks.setExpiry(key, expiryArg(expiry.option, expiry.raw, 'getex', now));
  else if (persist && ks.peek(key)?.expireAt != null) ks.setExpiry(key, null);
  return respBulk(value);
}

const setWithExpiry =
  (option: 'EX' | 'PX', command: string) =>
  ({ args: [key, ttl, value], ks, now }: CommandContext): RespValue => {
    ks.putString(key, value, expiryArg(option, ttl, command, now));
    return RESP_OK;
  };

/** Replaces the text of a string and leaves its expiry alone. */
export function rewriteString(ks: Keyspace, key: string, value: string): void {
  ks.putString(key, value, ks.peek(key)?.expireAt ?? null);
}

function incrementBy({ args: [key], ks }: CommandContext, delta: bigint): RespValue {
  const n = int64Arg(ks.read(key, 'string') ?? '0');
  const next = n + delta;
  if (!inInt64(next)) throw new RedisError('ERR increment or decrement would overflow');
  rewriteString(ks, key, String(next));
  return respInt(next);
}

function decrementBy(ctx: CommandContext): RespValue {
  const delta = int64Arg(ctx.args[1]);
  if (!inInt64(-delta)) throw new RedisError('ERR decrement would overflow');
  return incrementBy(ctx, -delta);
}

function incrementByFloat({ args: [key, raw], ks }: CommandContext): RespValue {
  const current = parseLongDouble(ks.read(key, 'string') ?? '0');
  const infinite = /^[+-]?inf(inity)?$/i.test(raw);
  const delta = parseLongDouble(raw);
  if (!current || (!delta && !infinite)) throw notFloat();
  const next = delta && addLongDoubles(current, delta);
  if (!next) throw new RedisError('ERR increment would produce NaN or Infinity');
  const text = formatLongDouble(next);
  rewriteString(ks, key, text);
  return respBulk(text);
}

function append({ args: [key, suffix], ks }: CommandContext): RespValue {
  const current = ks.read(key, 'string') ?? '';
  checkStringSize(current.length + suffix.length);
  rewriteString(ks, key, current + suffix);
  return respInt(current.length + suffix.length);
}

function getRange({ args: [key, first, last], ks }: CommandContext): RespValue {
  const [from, to] = [intArg(first), intArg(last)];
  const value = ks.read(key, 'string') ?? '';
  if (from < 0 && to < 0 && from > to) return respBulk('');
  const fromEnd = (index: number) => Math.max(0, index < 0 ? value.length + index : index);
  return respBulk(value.slice(fromEnd(from), fromEnd(to) + 1));
}

function setRange({ args: [key, rawOffset, patch], ks }: CommandContext): RespValue {
  const offset = intArg(rawOffset);
  if (offset < 0) throw new RedisError('ERR offset is out of range');
  const current = ks.read(key, 'string') ?? '';
  if (patch === '') return respInt(current.length);
  checkStringSize(offset + patch.length);
  const next = current.slice(0, offset).padEnd(offset, '\0') + patch + current.slice(offset + patch.length);
  rewriteString(ks, key, next);
  return respInt(next.length);
}

function mset({ args, ks }: CommandContext, onlyIfNew: boolean): RespValue {
  if (args.length % 2 !== 0) throw wrongArity(onlyIfNew ? 'msetnx' : 'mset');
  if (onlyIfNew && args.some((key, i) => i % 2 === 0 && ks.exists(key))) return respInt(0);
  for (let i = 0; i < args.length; i += 2) ks.putString(args[i], args[i + 1]);
  return onlyIfNew ? respInt(1) : RESP_OK;
}

const read = (name: string, arity: number, run: DataCommand['run'], keys: KeySpec = ONE_KEY, fast = true): DataCommand => ({
  name,
  arity,
  flags: fast ? ['readonly', 'fast'] : ['readonly'],
  keys,
  home: 'string',
  run
});

const write = (name: string, arity: number, run: DataCommand['run'], extra: CommandFlag[] = [], keys: KeySpec = ONE_KEY): DataCommand => ({
  name,
  arity,
  flags: ['write', ...extra],
  keys,
  home: 'string',
  run
});

const PAIRS: KeySpec = { first: 1, last: -1, step: 2 };

export const stringCommands: DataCommand[] = [
  read('GET', 2, ({ args, ks }) => respBulk(ks.read(args[0], 'string') ?? null)),
  read(
    'MGET',
    -2,
    ({ args, ks }) =>
      respArray(
        args.map((key) => {
          const info = ks.peek(key);
          return info && info.type !== 'string' ? RESP_NULL : respBulk(ks.read(key, 'string') ?? null);
        })
      ),
    ALL_KEYS
  ),
  read('STRLEN', 2, ({ args, ks }) => respInt(ks.read(args[0], 'string')?.length ?? 0)),
  read('GETRANGE', 4, getRange, ONE_KEY, false),
  read('SUBSTR', 4, getRange, ONE_KEY, false),
  read('LCS', -3, longestCommonSubsequence, { first: 1, last: 2, step: 1 }, false),
  write('SET', -3, set, ['denyoom']),
  write('MSET', -3, (ctx) => mset(ctx, false), ['denyoom'], PAIRS),
  write('MSETNX', -3, (ctx) => mset(ctx, true), ['denyoom'], PAIRS),
  write('SETNX', 3, ({ args: [key, value], ks }) => {
    if (ks.exists(key)) return respInt(0);
    ks.putString(key, value);
    return respInt(1);
  }, ['denyoom', 'fast']),
  write('SETEX', 4, setWithExpiry('EX', 'setex'), ['denyoom']),
  write('PSETEX', 4, setWithExpiry('PX', 'psetex'), ['denyoom']),
  write('GETSET', 3, ({ args: [key, value], ks }) => {
    const old = ks.read(key, 'string');
    ks.putString(key, value);
    return respBulk(old ?? null);
  }, ['denyoom', 'fast']),
  write('GETDEL', 2, ({ args: [key], ks }) => {
    const old = ks.read(key, 'string');
    if (old !== undefined) ks.delete(key);
    return respBulk(old ?? null);
  }, ['fast']),
  write('GETEX', -2, getEx, ['fast']),
  write('APPEND', 3, append, ['denyoom', 'fast']),
  write('SETRANGE', 4, setRange, ['denyoom']),
  write('INCR', 2, (ctx) => incrementBy(ctx, 1n), ['denyoom', 'fast']),
  write('DECR', 2, (ctx) => incrementBy(ctx, -1n), ['denyoom', 'fast']),
  write('INCRBY', 3, (ctx) => incrementBy(ctx, int64Arg(ctx.args[1])), ['denyoom', 'fast']),
  write('DECRBY', 3, decrementBy, ['denyoom', 'fast']),
  write('INCRBYFLOAT', 3, incrementByFloat, ['denyoom', 'fast'])
];
