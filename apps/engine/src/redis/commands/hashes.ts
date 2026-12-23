import { RESP_NULL, RESP_OK, respArray, respBulk, respBulks, respInt, respMap, type RespValue } from '../../resp/codec.js';
import { notFloat, RedisError, syntaxError, wrongArity } from '../errors.js';
import { inInt64, int64Arg, parseInt64 } from '../numbers.js';
import { scanCursor, scanOptions, scanStep } from '../scan.js';
import { randomCountArg, sample } from '../sampling.js';
import { addLongDoubles, formatLongDouble, parseLongDouble } from './longDouble.js';
import { ONE_KEY, type CommandContext, type DataCommand } from './spec.js';

const COMPACT_ENTRIES = 128;
const COMPACT_BYTES = 64;

/** Redis keeps small hashes in a listpack, which HSCAN always returns in one page. */
const isCompact = (hash: Map<string, string>): boolean =>
  hash.size <= COMPACT_ENTRIES &&
  [...hash].every(([field, value]) => field.length <= COMPACT_BYTES && value.length <= COMPACT_BYTES);

function setFields({ argv, args: [key, ...pairs], ks }: CommandContext): number {
  if (pairs.length % 2 !== 0) throw wrongArity(argv[0]);
  const hash = ks.upsert(key, 'hash');
  const before = hash.size;
  for (let i = 0; i < pairs.length; i += 2) hash.set(pairs[i], pairs[i + 1]);
  return hash.size - before;
}

function setIfMissing({ args: [key, field, value], ks }: CommandContext): RespValue {
  if (ks.read(key, 'hash')?.has(field)) return respInt(0);
  ks.upsert(key, 'hash').set(field, value);
  return respInt(1);
}

function getMany({ args: [key, ...fields], ks }: CommandContext): RespValue {
  const hash = ks.read(key, 'hash');
  return respArray(fields.map((field) => respBulk(hash?.get(field) ?? null)));
}

function remove({ args: [key, ...fields], ks }: CommandContext): RespValue {
  const hash = ks.read(key, 'hash');
  const doomed = new Set(fields.filter((field) => hash?.has(field)));
  if (doomed.size > 0) {
    const live = ks.modify(key, 'hash')!;
    for (const field of doomed) live.delete(field);
  }
  return respInt(doomed.size);
}

function increment({ args: [key, field, raw], ks }: CommandContext): RespValue {
  const delta = int64Arg(raw);
  const current = parseInt64(ks.read(key, 'hash')?.get(field) ?? '0');
  if (current === null) throw new RedisError('ERR hash value is not an integer');
  const next = current + delta;
  if (!inInt64(next)) throw new RedisError('ERR increment or decrement would overflow');
  ks.upsert(key, 'hash').set(field, String(next));
  return respInt(next);
}

function incrementFloat({ args: [key, field, raw], ks }: CommandContext): RespValue {
  if (/^[+-]?inf(inity)?$/i.test(raw)) throw new RedisError('ERR value is NaN or Infinity');
  const delta = parseLongDouble(raw);
  if (!delta) throw notFloat();
  const current = parseLongDouble(ks.read(key, 'hash')?.get(field) ?? '0');
  if (!current) throw new RedisError('ERR hash value is not a float');
  const next = addLongDoubles(current, delta);
  if (!next) throw new RedisError('ERR increment would produce NaN or Infinity');
  const text = formatLongDouble(next);
  ks.upsert(key, 'hash').set(field, text);
  return respBulk(text);
}

function randomField(ctx: CommandContext): RespValue {
  const [key, rawCount, ...options] = ctx.args;
  if (rawCount === undefined) {
    const hash = ctx.ks.read(key, 'hash');
    return hash ? respBulk(sample([...hash.keys()], -1, () => ctx.random())[0]) : RESP_NULL;
  }
  const count = randomCountArg(rawCount);
  if (options.length > 1 || (options.length === 1 && options[0].toUpperCase() !== 'WITHVALUES')) throw syntaxError();
  const withValues = options.length === 1;
  if (withValues && Math.abs(count) >= Number.MAX_SAFE_INTEGER) throw new RedisError('ERR value is out of range');
  const picked = sample([...(ctx.ks.read(key, 'hash') ?? [])], count, () => ctx.random());
  if (!withValues) return respBulks(picked.map(([field]) => field));
  return ctx.session.protocol === 3 ? respArray(picked.map(respBulks)) : respBulks(picked.flat());
}

function scan({ args: [key, rawCursor, ...options], ks }: CommandContext): RespValue {
  const cursor = scanCursor(rawCursor);
  const hash = ks.read(key, 'hash');
  if (!hash) return respArray([respBulk('0'), respArray([])]);
  const { match, count } = scanOptions(options);
  const { next, page } = scanStep(hash, ([field]) => field, cursor, isCompact(hash) ? hash.size : count);
  return respArray([respBulk(String(next)), respBulks(page.filter(([field]) => match(field)).flat())]);
}

const command = (name: string, arity: number, flags: DataCommand['flags'], run: DataCommand['run']): DataCommand => ({
  name,
  arity,
  flags,
  keys: ONE_KEY,
  home: 'hash',
  run
});

export const hashCommands: DataCommand[] = [
  command('HSET', -4, ['write', 'denyoom', 'fast'], (ctx) => respInt(setFields(ctx))),
  command('HMSET', -4, ['write', 'denyoom', 'fast'], (ctx) => {
    setFields(ctx);
    return RESP_OK;
  }),
  command('HSETNX', 4, ['write', 'denyoom', 'fast'], setIfMissing),
  command('HGET', 3, ['readonly', 'fast'], ({ args, ks }) => respBulk(ks.read(args[0], 'hash')?.get(args[1]) ?? null)),
  command('HMGET', -3, ['readonly', 'fast'], getMany),
  command('HGETALL', 2, ['readonly'], ({ args, ks }) =>
    respMap(Array.from(ks.read(args[0], 'hash') ?? [], ([field, value]) => [respBulk(field), respBulk(value)]))
  ),
  command('HKEYS', 2, ['readonly'], ({ args, ks }) => respBulks(ks.read(args[0], 'hash')?.keys() ?? [])),
  command('HVALS', 2, ['readonly'], ({ args, ks }) => respBulks(ks.read(args[0], 'hash')?.values() ?? [])),
  command('HLEN', 2, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'hash')?.size ?? 0)),
  command('HEXISTS', 3, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'hash')?.has(args[1]) ? 1 : 0)),
  command('HDEL', -3, ['write', 'fast'], remove),
  command('HSTRLEN', 3, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'hash')?.get(args[1])?.length ?? 0)),
  command('HINCRBY', 4, ['write', 'denyoom', 'fast'], increment),
  command('HINCRBYFLOAT', 4, ['write', 'denyoom', 'fast'], incrementFloat),
  command('HRANDFIELD', -2, ['readonly'], randomField),
  command('HSCAN', -3, ['readonly'], scan)
];
