import { RESP_NULL, RESP_OK, respArray, respBulk, respBulks, respInt, respSimple, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import { globMatcher } from '../glob.js';
import { int64Arg, intArg, parseInt64 } from '../numbers.js';
import { scanCursor, scanOptions, scanStep } from '../scan.js';
import { fromElements, toElements, type RedisValue } from '../values.js';
import { encodingOf } from './encoding.js';
import { ALL_KEYS, ONE_KEY, type CommandContext, type CommandFlag, type DataCommand, type KeySpec } from './spec.js';
import { storableTime } from './strings.js';
import { dispatch, type Subcommand } from './subcommands.js';

const TWO_KEYS: KeySpec = { first: 1, last: 2, step: 1 };
const MAX_INT64 = 2n ** 63n - 1n;
const INT32_MAX = 2 ** 31 - 1;
/** Redis shares one object for each of the integers 0 to 9999 and never counts its references. */
const SHARED_INTEGERS = 10_000;

const noSuchKey = () => new RedisError('ERR no such key');
const sameObject = () => new RedisError('ERR source and destination objects are the same');

const countKeys = ({ args }: CommandContext, matches: (key: string) => boolean): RespValue =>
  respInt(args.filter(matches).length);

const remove = (ctx: CommandContext): RespValue => countKeys(ctx, (key) => ctx.ks.delete(key));
const countExisting = (ctx: CommandContext): RespValue => countKeys(ctx, (key) => ctx.ks.exists(key));

/** There is one database, number 0. */
export function checkDatabase(raw: string): void {
  const index = intArg(raw);
  if (index < -INT32_MAX - 1 || index > INT32_MAX) {
    throw new RedisError('ERR value is out of range, value must between -2147483648 and 2147483647');
  }
  if (index !== 0) throw new RedisError('ERR DB index is out of range');
}

// ---------------------------------------------------------------- moving values

function rename({ args: [from, to], ks }: CommandContext, onlyIfNew: boolean): RespValue {
  const info = ks.peek(from);
  if (!info) throw noSuchKey();
  const done = onlyIfNew ? respInt(from === to ? 0 : 1) : RESP_OK;
  if (from === to) return done;
  if (onlyIfNew && ks.exists(to)) return respInt(0);
  const value = ks.readAny(from);
  if (!value) throw noSuchKey();
  ks.put(to, value, info.expireAt);
  ks.delete(from);
  return done;
}

const clone = (v: RedisValue): RedisValue => fromElements(v.type, toElements(v));

function copy({ args: [from, to, ...options], ks }: CommandContext): RespValue {
  let replace = false;
  for (let i = 0; i < options.length; i++) {
    const option = options[i].toUpperCase();
    if (option === 'REPLACE') replace = true;
    else if (option === 'DB' && i + 1 < options.length) checkDatabase(options[++i]);
    else throw syntaxError();
  }
  if (from === to) throw sameObject();
  const info = ks.peek(from);
  const value = ks.readAny(from);
  if (!info || !value || (!replace && ks.exists(to))) return respInt(0);
  ks.put(to, clone(value), info.expireAt);
  return respInt(1);
}

// ---------------------------------------------------------------- expiry

type ExpiryCondition = 'NX' | 'XX' | 'GT' | 'LT';

function expiryConditions(args: string[]): Set<ExpiryCondition> {
  const out = new Set<ExpiryCondition>();
  for (const arg of args) {
    const option = arg.toUpperCase();
    if (option !== 'NX' && option !== 'XX' && option !== 'GT' && option !== 'LT') {
      throw new RedisError(`ERR Unsupported option ${arg}`);
    }
    out.add(option);
  }
  if (out.has('NX') && out.size > 1) {
    throw new RedisError('ERR NX and XX, GT or LT options at the same time are not compatible');
  }
  if (out.has('GT') && out.has('LT')) {
    throw new RedisError('ERR GT and LT options at the same time are not compatible');
  }
  return out;
}

const expire =
  (command: string, unit: 's' | 'ms', from: 'now' | 'epoch') =>
  ({ args: [key, raw, ...options], ks, now }: CommandContext): RespValue => {
    const conditions = expiryConditions(options);
    const ms = int64Arg(raw) * (unit === 's' ? 1000n : 1n);
    const at = ms + (from === 'now' ? BigInt(now) : 0n);
    if (at > MAX_INT64 || ms < -MAX_INT64 - 1n) {
      throw new RedisError(`ERR invalid expire time in '${command}' command`);
    }
    const info = ks.peek(key);
    if (!info) return respInt(0);
    const expireAt = storableTime(at);
    // A key without an expiry lives forever, so any time is less than its own.
    const current = info.expireAt ?? Infinity;
    const refused =
      (conditions.has('NX') && info.expireAt !== null) ||
      (conditions.has('XX') && info.expireAt === null) ||
      (conditions.has('GT') && expireAt <= current) ||
      (conditions.has('LT') && expireAt >= current);
    if (refused) return respInt(0);
    return respInt((expireAt <= now ? ks.delete(key) : ks.setExpiry(key, expireAt)) ? 1 : 0);
  };

const expiryReply =
  (unit: 's' | 'ms', from: 'now' | 'epoch') =>
  ({ args: [key], ks, now }: CommandContext): RespValue => {
    const info = ks.peek(key);
    if (!info) return respInt(-2);
    if (info.expireAt === null) return respInt(-1);
    const ms = Math.max(0, info.expireAt - (from === 'now' ? now : 0));
    return respInt(unit === 's' ? Math.floor((ms + 500) / 1000) : ms);
  };

function persist({ args: [key], ks }: CommandContext): RespValue {
  if (ks.peek(key)?.expireAt == null) return respInt(0);
  return respInt(ks.setExpiry(key, null) ? 1 : 0);
}

// ---------------------------------------------------------------- the whole keyspace

function scan({ args: [rawCursor, ...rest], ks }: CommandContext): RespValue {
  const cursor = scanCursor(rawCursor);
  const { match, count, type } = scanOptions(rest, true);
  const { next, page } = scanStep(ks.keys(), (key) => key, cursor, count);
  const matching = page.filter(match);
  if (type !== undefined) ks.claim(matching, 'shared', false);
  const found = type === undefined ? matching : matching.filter((key) => ks.peek(key)?.type === type);
  return respArray([respBulk(String(next)), respBulks(found)]);
}

function flush({ args, ks }: CommandContext): RespValue {
  if (args.length > 1 || (args.length === 1 && !/^(a?sync)$/i.test(args[0]))) throw syntaxError();
  const keys = [...ks.keys()];
  ks.claim(keys, 'exclusive', true);
  for (const key of keys) ks.delete(key);
  return RESP_OK;
}

// ---------------------------------------------------------------- OBJECT

const inspect = (describe: (value: RedisValue, ctx: CommandContext) => RespValue): Subcommand => ({
  arity: 3,
  run: (ctx) => {
    const value = ctx.ks.readAny(ctx.args[1]);
    return value ? describe(value, ctx) : RESP_NULL;
  }
});

function referenceCount(v: RedisValue): number {
  const n = v.type === 'string' ? parseInt64(v.value) : null;
  return n !== null && n >= 0n && n < SHARED_INTEGERS ? INT32_MAX : 1;
}

const object = dispatch('OBJECT', {
  ENCODING: inspect((value, { server }) => respBulk(encodingOf(value, server.config))),
  REFCOUNT: inspect((value) => respInt(referenceCount(value))),
  // Chests do not record when they were last opened, so every key counts as just used.
  IDLETIME: inspect(() => respInt(0)),
  FREQ: inspect(() => {
    throw new RedisError(
      'ERR An LFU maxmemory policy is not selected, access frequency not tracked. Please note that when switching between policies at runtime LRU and LFU data will take some time to adjust.'
    );
  })
});

/** Bytes the key takes up as items: its data, and what every item carries besides. */
const ITEM_OVERHEAD = 48;

const memory = dispatch('MEMORY', {
  USAGE: {
    arity: -3,
    run: ({ args: [, key, ...options], ks }) => {
      for (let i = 0; i < options.length; i += 2) {
        if (options[i].toUpperCase() !== 'SAMPLES' || options[i + 1] === undefined) throw syntaxError();
        if (int64Arg(options[i + 1]) < 0n) throw syntaxError();
      }
      const value = ks.readAny(key);
      if (!value) return RESP_NULL;
      let bytes = key.length + ITEM_OVERHEAD;
      for (const [id, data] of toElements(value)) bytes += id.length + data.length + ITEM_OVERHEAD;
      return respInt(bytes);
    }
  }
});

// ---------------------------------------------------------------- table

const command = (name: string, arity: number, flags: CommandFlag[], keys: KeySpec | undefined, run: DataCommand['run']): DataCommand => ({
  name,
  arity,
  flags,
  keys,
  run
});

export const keyCommands: DataCommand[] = [
  command('DEL', -2, ['write'], ALL_KEYS, remove),
  command('UNLINK', -2, ['write', 'fast'], ALL_KEYS, remove),
  command('EXISTS', -2, ['readonly', 'fast'], ALL_KEYS, countExisting),
  command('TOUCH', -2, ['readonly', 'fast'], ALL_KEYS, countExisting),
  command('TYPE', 2, ['readonly', 'fast'], ONE_KEY, ({ args, ks }) => respSimple(ks.peek(args[0])?.type ?? 'none')),
  command('RENAME', 3, ['write'], TWO_KEYS, (ctx) => rename(ctx, false)),
  command('RENAMENX', 3, ['write', 'fast'], TWO_KEYS, (ctx) => rename(ctx, true)),
  command('COPY', -3, ['write', 'denyoom'], TWO_KEYS, copy),
  command('MOVE', 3, ['write', 'fast'], ONE_KEY, ({ args }) => {
    checkDatabase(args[1]);
    throw sameObject();
  }),
  command('EXPIRE', -3, ['write', 'fast'], ONE_KEY, expire('expire', 's', 'now')),
  command('PEXPIRE', -3, ['write', 'fast'], ONE_KEY, expire('pexpire', 'ms', 'now')),
  command('EXPIREAT', -3, ['write', 'fast'], ONE_KEY, expire('expireat', 's', 'epoch')),
  command('PEXPIREAT', -3, ['write', 'fast'], ONE_KEY, expire('pexpireat', 'ms', 'epoch')),
  command('TTL', 2, ['readonly', 'fast'], ONE_KEY, expiryReply('s', 'now')),
  command('PTTL', 2, ['readonly', 'fast'], ONE_KEY, expiryReply('ms', 'now')),
  command('EXPIRETIME', 2, ['readonly', 'fast'], ONE_KEY, expiryReply('s', 'epoch')),
  command('PEXPIRETIME', 2, ['readonly', 'fast'], ONE_KEY, expiryReply('ms', 'epoch')),
  command('PERSIST', 2, ['write', 'fast'], ONE_KEY, persist),
  command('KEYS', 2, ['readonly'], undefined, ({ args, ks }) => respBulks([...ks.keys()].filter(globMatcher(args[0])))),
  command('SCAN', -2, ['readonly'], undefined, scan),
  command('RANDOMKEY', 1, ['readonly'], undefined, (ctx) => {
    const keys = [...ctx.ks.keys()];
    return respBulk(keys[Math.floor(ctx.random() * keys.length)] ?? null);
  }),
  command('DBSIZE', 1, ['readonly', 'fast'], undefined, ({ ks }) => respInt([...ks.keys()].length)),
  command('FLUSHDB', -1, ['write'], undefined, flush),
  command('FLUSHALL', -1, ['write'], undefined, flush),
  command('OBJECT', -2, ['readonly'], { first: 2, last: 2, step: 1 }, object),
  command('MEMORY', -2, ['readonly'], { first: 2, last: 2, step: 1 }, memory)
];
