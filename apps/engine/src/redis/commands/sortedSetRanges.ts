import { RESP_NULL, respArray, respBulk, respBulks, respDouble, respInt, type RespValue } from '../../resp/codec.js';
import { compareBytes } from '../bytes.js';
import { RedisError, syntaxError } from '../errors.js';
import type { Keyspace } from '../keyspace.js';
import { intArg, parseFloat64 } from '../numbers.js';
import { SortedSet, type ScoredMember } from '../sortedSet.js';
import { ONE_KEY, type CommandContext, type DataCommand } from './spec.js';

/** A run of consecutive ranks, `end` not included. */
interface Span {
  start: number;
  end: number;
}
type RangeKind = 'rank' | 'score' | 'lex';
/** Finds the span between two bounds. `reverse` only matters for ranks, which then count from the top. */
type FindSpan = (zset: SortedSet, reverse?: boolean) => Span;

const EMPTY_SPAN: Span = { start: 0, end: 0 };

// ---------------------------------------------------------------- replies

/** Flat in RESP2, a list of pairs in RESP3. */
export function scoredReply(entries: ScoredMember[], withScores: boolean, protocol: number): RespValue {
  if (!withScores) return respBulks(entries.map((e) => e.member));
  return protocol === 3 ? scoredPairs(entries) : respArray(entries.flatMap(scoredPair));
}

export const scoredPair = ({ member, score }: ScoredMember): RespValue[] => [respBulk(member), respDouble(score)];
export const scoredPairs = (entries: ScoredMember[]): RespValue => respArray(entries.map((e) => respArray(scoredPair(e))));

/** Replaces `key` with these members, or removes it when there are none. Answers how many there are. */
export function storeSortedSet(ks: Keyspace, key: string, entries: ScoredMember[]): RespValue {
  if (entries.length === 0) ks.delete(key);
  else ks.put(key, { type: 'zset', value: new SortedSet(entries.map((e) => [e.member, e.score])) });
  return respInt(entries.length);
}

// ---------------------------------------------------------------- bounds

interface ScoreBound {
  score: number;
  exclusive: boolean;
}

function scoreBound(raw: string): ScoreBound {
  const exclusive = raw.startsWith('(');
  // Unlike scores, bounds go straight to strtod: blanks may lead, nothing means 0, 1e999 is infinite.
  const text = (exclusive ? raw.slice(1) : raw).replace(/^[ \t\n\v\f\r]+/, '');
  if (text === '') {
    if (raw === '' || raw === '(') return { score: 0, exclusive };
    throw new RedisError('ERR min or max is not a float');
  }
  const score = parseFloat64(text) ?? (/^[+-]?(\d+\.?\d*|\.\d+)e[+-]?\d+$/i.test(text) ? Number(text) : null);
  if (score === null) throw new RedisError('ERR min or max is not a float');
  return { score, exclusive };
}

function scoreSpan(rawMin: string, rawMax: string): FindSpan {
  const min = scoreBound(rawMin);
  const max = scoreBound(rawMax);
  return (zset) => ({
    start: zset.countWhile(({ score }) => score < min.score || (min.exclusive && score === min.score)),
    end: zset.countWhile(({ score }) => score < max.score || (!max.exclusive && score === max.score))
  });
}

/** Where a member lies relative to a lexicographic bound: below 0, on it, or above 0. */
type LexBound = { compare: (member: string) => number; exclusive: boolean };

function lexBound(raw: string): LexBound {
  if (raw === '-') return { compare: () => 1, exclusive: false };
  if (raw === '+') return { compare: () => -1, exclusive: false };
  if (!/^[[(]/.test(raw)) throw new RedisError('ERR min or max not valid string range item');
  const text = raw.slice(1);
  return { compare: (member) => compareBytes(member, text), exclusive: raw.startsWith('(') };
}

function lexSpan(rawMin: string, rawMax: string): FindSpan {
  const min = lexBound(rawMin);
  const max = lexBound(rawMax);
  return (zset) => ({
    start: zset.countWhile(({ member }) => min.compare(member) < (min.exclusive ? 1 : 0)),
    end: zset.countWhile(({ member }) => max.compare(member) < (max.exclusive ? 0 : 1))
  });
}

function rankSpan(rawStart: string, rawStop: string): FindSpan {
  const first = intArg(rawStart);
  const last = intArg(rawStop);
  return ({ size }, reverse = false) => {
    const start = Math.max(0, first < 0 ? first + size : first);
    const stop = Math.min(size - 1, last < 0 ? last + size : last);
    if (start > stop) return EMPTY_SPAN;
    return reverse ? { start: size - 1 - stop, end: size - start } : { start, end: stop + 1 };
  };
}

const SPANS: Record<RangeKind, (min: string, max: string) => FindSpan> = {
  rank: rankSpan,
  score: scoreSpan,
  lex: lexSpan
};

// ---------------------------------------------------------------- ZRANGE and its older forms

interface RangeForm {
  kind?: RangeKind;
  reverse?: boolean;
  store?: boolean;
}

function rangeOptions(options: string[], form: RangeForm) {
  let { kind, reverse } = form;
  let withScores = false;
  let limit: { offset: number; count: number } | undefined;
  for (let i = 0; i < options.length; i++) {
    const option = options[i].toUpperCase();
    if (option === 'WITHSCORES' && !form.store) withScores = true;
    else if (option === 'LIMIT' && i + 2 < options.length) limit = { offset: intArg(options[++i]), count: intArg(options[++i]) };
    else if (option === 'REV' && reverse === undefined) reverse = true;
    else if (option === 'BYLEX' && kind === undefined) kind = 'lex';
    else if (option === 'BYSCORE' && kind === undefined) kind = 'score';
    else throw syntaxError();
  }
  kind ??= 'rank';
  if (limit && limit.count !== -1 && kind === 'rank') {
    throw new RedisError('ERR syntax error, LIMIT is only supported in combination with either BYSCORE or BYLEX');
  }
  if (withScores && kind === 'lex') {
    throw new RedisError('ERR syntax error, WITHSCORES not supported in combination with BYLEX');
  }
  return { kind, reverse: reverse ?? false, withScores, limit: kind === 'rank' ? undefined : limit };
}

const range = (form: RangeForm) => (ctx: CommandContext): RespValue => {
  const { ks, session } = ctx;
  const [key, from, to, ...rest] = form.store ? ctx.args.slice(1) : ctx.args;
  const { kind, reverse, withScores, limit } = rangeOptions(rest, form);
  const highFirst = reverse && kind !== 'rank';
  const findSpan = highFirst ? SPANS[kind](to, from) : SPANS[kind](from, to);

  const zset = ks.read(key, 'zset');
  let found: ScoredMember[] = [];
  if (zset) {
    const { start, end } = findSpan(zset, reverse);
    found = zset.slice(start, Math.max(start, end));
    if (reverse) found.reverse();
  }
  if (limit) {
    const { offset, count } = limit;
    found = offset < 0 ? [] : found.slice(offset, count < 0 ? undefined : offset + count);
  }
  return form.store ? storeSortedSet(ks, ctx.args[0], found) : scoredReply(found, withScores, session.protocol);
};

const count = (kind: RangeKind) => ({ args, ks }: CommandContext): RespValue => {
  const findSpan = SPANS[kind](args[1], args[2]);
  const zset = ks.read(args[0], 'zset');
  if (!zset) return respInt(0);
  const { start, end } = findSpan(zset);
  return respInt(Math.max(0, end - start));
};

const removeRange = (kind: RangeKind) => ({ args, ks }: CommandContext): RespValue => {
  const [key, min, max] = args;
  const findSpan = SPANS[kind](min, max);
  const zset = ks.read(key, 'zset');
  if (!zset) return respInt(0);
  const { start, end } = findSpan(zset);
  if (end <= start) return respInt(0);
  const doomed = zset.slice(start, end);
  const live = ks.modify(key, 'zset');
  for (const { member } of doomed) live?.delete(member);
  return respInt(doomed.length);
};

const rank = (reverse: boolean) => ({ args, ks }: CommandContext): RespValue => {
  const zset = ks.read(args[0], 'zset');
  const at = zset?.rank(args[1]) ?? -1;
  if (!zset || at === -1) return RESP_NULL;
  return respInt(reverse ? zset.size - 1 - at : at);
};

const reader = (name: string, arity: number, run: DataCommand['run'], fast = false): DataCommand => ({
  name,
  arity,
  flags: fast ? ['readonly', 'fast'] : ['readonly'],
  keys: ONE_KEY,
  home: 'zset',
  run
});
const remover = (name: string, kind: RangeKind): DataCommand => ({
  name,
  arity: 4,
  flags: ['write'],
  keys: ONE_KEY,
  home: 'zset',
  run: removeRange(kind)
});

export const sortedSetRangeCommands: DataCommand[] = [
  reader('ZRANGE', -4, range({})),
  reader('ZREVRANGE', -4, range({ kind: 'rank', reverse: true })),
  reader('ZRANGEBYSCORE', -4, range({ kind: 'score', reverse: false })),
  reader('ZREVRANGEBYSCORE', -4, range({ kind: 'score', reverse: true })),
  reader('ZRANGEBYLEX', -4, range({ kind: 'lex', reverse: false })),
  reader('ZREVRANGEBYLEX', -4, range({ kind: 'lex', reverse: true })),
  {
    name: 'ZRANGESTORE',
    arity: -5,
    flags: ['write', 'denyoom'],
    keys: { first: 1, last: 2, step: 1 },
    home: 'zset',
    run: range({ store: true })
  },
  reader('ZCOUNT', 4, count('score'), true),
  reader('ZLEXCOUNT', 4, count('lex'), true),
  reader('ZRANK', 3, rank(false), true),
  reader('ZREVRANK', 3, rank(true), true),
  remover('ZREMRANGEBYRANK', 'rank'),
  remover('ZREMRANGEBYSCORE', 'score'),
  remover('ZREMRANGEBYLEX', 'lex')
];
