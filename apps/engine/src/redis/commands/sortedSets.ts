import {
  RESP_NULL,
  RESP_NULL_ARRAY,
  respArray,
  respBulk,
  respBulks,
  respDouble,
  respInt,
  type RespValue
} from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import { floatArg, formatDouble, int64Arg, intArg, positiveIntArg, timeoutArg } from '../numbers.js';
import { scanCursor, scanOptions, scanStep } from '../scan.js';
import type { ScoredMember, SortedSet } from '../sortedSet.js';
import { sortedSetAlgebraCommands } from './sortedSetAlgebra.js';
import { repeats } from '../sampling.js';
import { scoredPair, scoredPairs, scoredReply, sortedSetRangeCommands } from './sortedSetRanges.js';
import { numKeys, ONE_KEY, type CommandContext, type DataCommand } from './spec.js';

type End = 'MIN' | 'MAX';

// ---------------------------------------------------------------- ZADD

const ADD_FLAGS = new Set(['NX', 'XX', 'GT', 'LT', 'CH', 'INCR']);

function checkAddFlags(flags: ReadonlySet<string>, pairs: number): void {
  const [nx, gt, lt] = ['NX', 'GT', 'LT'].map((flag) => flags.has(flag));
  if (nx && flags.has('XX')) throw new RedisError('ERR XX and NX options at the same time are not compatible');
  if ((nx && (gt || lt)) || (gt && lt)) {
    throw new RedisError('ERR GT, LT, and/or NX options at the same time are not compatible');
  }
  if (flags.has('INCR') && pairs > 1) throw new RedisError('ERR INCR option supports a single increment-element pair');
}

/** The score a member ends up with, or null when the flags forbid touching it. */
function nextScore(current: number | undefined, given: number, flags: ReadonlySet<string>): number | null {
  if (current === undefined) return flags.has('XX') ? null : given;
  if (flags.has('NX')) return null;
  const score = flags.has('INCR') ? current + given : given;
  if (Number.isNaN(score)) throw new RedisError('ERR resulting score is not a number (NaN)');
  if ((flags.has('LT') && score >= current) || (flags.has('GT') && score <= current)) return null;
  return score;
}

function addScores({ ks }: CommandContext, key: string, entries: ScoredMember[], flags: ReadonlySet<string>): RespValue {
  const zset = ks.read(key, 'zset');
  const changes = new Map<string, number>();
  let added = 0;
  let updated = 0;
  let last: number | null = null;
  for (const { member, score } of entries) {
    const current = changes.get(member) ?? zset?.score(member);
    last = nextScore(current, score, flags);
    if (last === null || last === current) continue;
    if (current === undefined) added++;
    else updated++;
    changes.set(member, last);
  }
  if (changes.size > 0) {
    const live = ks.upsert(key, 'zset');
    for (const [member, score] of changes) live.set(member, score);
  }
  if (flags.has('INCR')) return last === null ? RESP_NULL : respDouble(last);
  return respInt(flags.has('CH') ? added + updated : added);
}

function add(ctx: CommandContext): RespValue {
  const [key, ...rest] = ctx.args;
  const flags = new Set<string>();
  while (rest.length > 0 && ADD_FLAGS.has(rest[0].toUpperCase())) flags.add(rest.shift()!.toUpperCase());
  if (rest.length === 0 || rest.length % 2 !== 0) throw syntaxError();
  checkAddFlags(flags, rest.length / 2);
  const entries: ScoredMember[] = [];
  for (let i = 0; i < rest.length; i += 2) entries.push({ score: floatArg(rest[i]), member: rest[i + 1] });
  return addScores(ctx, key, entries, flags);
}

function remove({ args, ks }: CommandContext): RespValue {
  const [key, ...members] = args;
  const zset = ks.read(key, 'zset');
  const present = new Set(members.filter((member) => zset?.has(member)));
  if (present.size === 0) return respInt(0);
  const live = ks.modify(key, 'zset');
  for (const member of present) live?.delete(member);
  return respInt(present.size);
}

const scoreReply = (score: number | undefined): RespValue => (score === undefined ? RESP_NULL : respDouble(score));

// ---------------------------------------------------------------- popping

function pop({ ks }: CommandContext, key: string, end: End, count: number): ScoredMember[] {
  const zset = ks.modify(key, 'zset');
  if (!zset) return [];
  const popped = end === 'MIN' ? zset.slice(0, count) : zset.slice(Math.max(0, zset.size - count), zset.size).reverse();
  for (const { member } of popped) zset.delete(member);
  return popped;
}

/** The first of `keys` that has something to pop. */
const firstFilled = ({ ks }: CommandContext, keys: string[]): string | undefined =>
  keys.find((key) => (ks.read(key, 'zset')?.size ?? 0) > 0);

const popEnd = (end: End) => (ctx: CommandContext): RespValue => {
  const [key, rawCount] = ctx.args;
  if (ctx.args.length > 2) throw syntaxError();
  const count = rawCount === undefined ? 1 : positiveIntArg(rawCount);
  const popped = ctx.ks.read(key, 'zset') && count > 0 ? pop(ctx, key, end, count) : [];
  // Without a count RESP3 gets one flat pair, not a list of pairs.
  return rawCount === undefined ? respArray(popped.flatMap(scoredPair)) : scoredReply(popped, true, ctx.session.protocol);
};

const blockingPopEnd = (end: End) => (ctx: CommandContext): RespValue => {
  const keys = ctx.args.slice(0, -1);
  const timeout = timeoutArg(ctx.args[keys.length]);
  const key = firstFilled(ctx, ctx.blockingCandidates(keys, 'zset'));
  if (key === undefined) return ctx.block(keys, timeout, RESP_NULL_ARRAY);
  return respArray([respBulk(key), ...pop(ctx, key, end, 1).flatMap(scoredPair)]);
};

function multiPopArgs(args: string[]): { keys: string[]; end: End; count: number } {
  const wantedKeys = new RedisError('ERR numkeys should be greater than 0');
  const wantedCount = new RedisError('ERR count should be greater than 0');
  const keyCount = intArg(args[0], wantedKeys);
  if (keyCount < 1) throw wantedKeys;
  const [rawEnd, ...options] = args.slice(1 + keyCount);
  const end = rawEnd?.toUpperCase();
  if (end !== 'MIN' && end !== 'MAX') throw syntaxError();
  if (options.length === 0) return { keys: args.slice(1, 1 + keyCount), end, count: 1 };
  if (options[0].toUpperCase() !== 'COUNT' || options.length < 2) throw syntaxError();
  const count = intArg(options[1], wantedCount);
  if (count < 1) throw wantedCount;
  if (options.length > 2) throw syntaxError();
  return { keys: args.slice(1, 1 + keyCount), end, count };
}

function multiPop(ctx: CommandContext, args: string[], onNothing: (keys: string[]) => RespValue): RespValue {
  const { keys, end, count } = multiPopArgs(args);
  const key = firstFilled(ctx, ctx.blockingCandidates(keys, 'zset'));
  if (key === undefined) return onNothing(keys);
  return respArray([respBulk(key), scoredPairs(pop(ctx, key, end, count))]);
}

function blockingMultiPop(ctx: CommandContext): RespValue {
  const timeout = timeoutArg(ctx.args[0]);
  return multiPop(ctx, ctx.args.slice(1), (keys) => ctx.block(keys, timeout, RESP_NULL_ARRAY));
}

// ---------------------------------------------------------------- sampling and scanning

function sample(ctx: CommandContext, zset: SortedSet, count: number): ScoredMember[] {
  const pick = (from: ScoredMember[]): number => Math.floor(ctx.random() * from.length);
  const pool = [...zset];
  if (count < 0) return Array.from({ length: repeats(count) }, () => pool[pick(pool)]);
  if (count >= pool.length) return pool;
  return Array.from({ length: count }, () => pool.splice(pick(pool), 1)[0]);
}

function randomMember(ctx: CommandContext): RespValue {
  const [key, rawCount, option, ...extra] = ctx.args;
  if (rawCount === undefined) {
    const zset = ctx.ks.read(key, 'zset');
    return zset ? respBulk(sample(ctx, zset, 1)[0].member) : RESP_NULL;
  }
  const count = int64Arg(rawCount);
  const max = 2n ** 63n - 1n;
  if (count < -max) throw new RedisError(`ERR value is out of range, value must between -${max} and ${max}`);
  if (extra.length > 0 || (option !== undefined && option.toUpperCase() !== 'WITHSCORES')) throw syntaxError();
  const withScores = option !== undefined;
  if (withScores && (count < -max / 2n || count > max / 2n)) throw new RedisError('ERR value is out of range');
  const zset = ctx.ks.read(key, 'zset');
  return scoredReply(zset ? sample(ctx, zset, Number(count)) : [], withScores, ctx.session.protocol);
}

const LISTPACK_ENTRIES = 128;
const LISTPACK_VALUE = 64;
const LISTPACK_INTEGER_LIMIT = 2 ** 62;

/** ZSCAN shows small sets as stored: whole scores are plain integers, even past 1e17. */
const listpackScore = (score: number): string =>
  Number.isInteger(score) && Math.abs(score) < LISTPACK_INTEGER_LIMIT ? BigInt(score).toString() : formatDouble(score);

function scan({ args, ks }: CommandContext): RespValue {
  const [key, rawCursor, ...options] = args;
  const cursor = scanCursor(rawCursor);
  const zset = ks.read(key, 'zset');
  if (!zset) return respArray([respBulk('0'), respArray([])]);
  const { match, count } = scanOptions(options);
  const entries = [...zset];
  const small = entries.length <= LISTPACK_ENTRIES && entries.every((e) => e.member.length <= LISTPACK_VALUE);
  // Redis returns a small set in one go, whatever COUNT says.
  const { next, page } = small ? { next: 0, page: entries } : scanStep(entries, (e) => e.member, cursor, count);
  const format = small ? listpackScore : formatDouble;
  const matching = page.filter((e) => match(e.member));
  return respArray([respBulk(String(next)), respBulks(matching.flatMap((e) => [e.member, format(e.score)]))]);
}

// ---------------------------------------------------------------- table

const onKey = (name: string, arity: number, flags: DataCommand['flags'], run: DataCommand['run']): DataCommand => ({
  name,
  arity,
  flags,
  keys: ONE_KEY,
  home: 'zset',
  run
});

const blockingPop = (name: string, end: End): DataCommand => ({
  name,
  arity: -3,
  flags: ['write', 'noscript', 'blocking', 'fast'],
  keys: { first: 1, last: -2, step: 1 },
  home: 'zset',
  run: blockingPopEnd(end)
});

export const sortedSetCommands: DataCommand[] = [
  onKey('ZADD', -4, ['write', 'denyoom', 'fast'], add),
  onKey('ZINCRBY', 4, ['write', 'denyoom', 'fast'], (ctx) => {
    const [key, increment, member] = ctx.args;
    return addScores(ctx, key, [{ member, score: floatArg(increment) }], new Set(['INCR']));
  }),
  onKey('ZREM', -3, ['write', 'fast'], remove),
  onKey('ZCARD', 2, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'zset')?.size ?? 0)),
  onKey('ZSCORE', 3, ['readonly', 'fast'], ({ args, ks }) => scoreReply(ks.read(args[0], 'zset')?.score(args[1]))),
  onKey('ZMSCORE', -3, ['readonly', 'fast'], ({ args: [key, ...members], ks }) => {
    const zset = ks.read(key, 'zset');
    return respArray(members.map((member) => scoreReply(zset?.score(member))));
  }),
  onKey('ZPOPMIN', -2, ['write', 'fast'], popEnd('MIN')),
  onKey('ZPOPMAX', -2, ['write', 'fast'], popEnd('MAX')),
  onKey('ZRANDMEMBER', -2, ['readonly'], randomMember),
  onKey('ZSCAN', -3, ['readonly'], scan),
  blockingPop('BZPOPMIN', 'MIN'),
  blockingPop('BZPOPMAX', 'MAX'),
  {
    name: 'ZMPOP',
    arity: -4,
    flags: ['write', 'movablekeys'],
    keys: numKeys(1),
    home: 'zset',
    run: (ctx) => multiPop(ctx, ctx.args, () => RESP_NULL_ARRAY)
  },
  {
    name: 'BZMPOP',
    arity: -5,
    flags: ['write', 'blocking', 'movablekeys'],
    keys: numKeys(2),
    home: 'zset',
    run: blockingMultiPop
  },
  ...sortedSetRangeCommands,
  ...sortedSetAlgebraCommands
];
