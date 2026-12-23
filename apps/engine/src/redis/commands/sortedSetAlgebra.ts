import { respInt, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import type { Keyspace } from '../keyspace.js';
import { floatArg, intArg, positiveIntArg } from '../numbers.js';
import { compareScored, type ScoredMember } from '../sortedSet.js';
import { scoredReply, storeSortedSet } from './sortedSetRanges.js';
import { numKeys, type CommandContext, type DataCommand } from './spec.js';

type Operation = 'union' | 'inter' | 'diff';
type Combine = (a: number, b: number) => number;

interface Source {
  scores: ReadonlyMap<string, number>;
  weight: number;
}

/** Infinity minus infinity, or infinity times a weight of 0. Redis calls all of these 0. */
const nanToZero = (n: number): number => (Number.isNaN(n) ? 0 : n);

const AGGREGATES: ReadonlyMap<string, Combine> = new Map<string, Combine>([
  ['SUM', (a, b) => nanToZero(a + b)],
  ['MIN', (a, b) => (b < a ? b : a)],
  ['MAX', (a, b) => (b > a ? b : a)]
]);

/** Plain sets take part as sorted sets in which every score is 1. */
function readSource(ks: Keyspace, key: string): Map<string, number> {
  if (ks.peek(key)?.type === 'set') return new Map(Array.from(ks.read(key, 'set') ?? [], (member) => [member, 1]));
  return new Map(Array.from(ks.read(key, 'zset') ?? [], ({ member, score }) => [member, score]));
}

function readSources(ctx: CommandContext, raw: string, rest: string[]): Source[] {
  const count = intArg(raw);
  if (count < 1) {
    throw new RedisError(`ERR at least 1 input key is needed for '${ctx.argv[0].toLowerCase()}' command`);
  }
  if (count > rest.length) throw syntaxError();
  return rest.slice(0, count).map((key) => ({ scores: readSource(ctx.ks, key), weight: 1 }));
}

function algebraOptions(options: string[], sources: Source[], allowed: { combine: boolean; withScores: boolean }) {
  let aggregate = AGGREGATES.get('SUM')!;
  let withScores = false;
  for (let i = 0; i < options.length; i++) {
    const option = options[i].toUpperCase();
    if (option === 'WEIGHTS' && allowed.combine && i + sources.length < options.length) {
      for (const source of sources) source.weight = floatArg(options[++i], new RedisError('ERR weight value is not a float'));
    } else if (option === 'AGGREGATE' && allowed.combine && i + 1 < options.length) {
      const named = AGGREGATES.get(options[++i].toUpperCase());
      if (!named) throw syntaxError();
      aggregate = named;
    } else if (option === 'WITHSCORES' && allowed.withScores) withScores = true;
    else throw syntaxError();
  }
  return { aggregate, withScores };
}

/** Smallest first, as in Redis. It is faster, and the order decides how sums of doubles round. */
const bySize = (sources: Source[]): Source[] => [...sources].sort((a, b) => a.scores.size - b.scores.size);

function union(sources: Source[], aggregate: Combine): Map<string, number> {
  const out = new Map<string, number>();
  for (const { scores, weight } of bySize(sources)) {
    for (const [member, raw] of scores) {
      const score = nanToZero(raw * weight);
      const sum = out.get(member);
      out.set(member, sum === undefined ? score : aggregate(sum, score));
    }
  }
  return out;
}

function intersection(sources: Source[], aggregate: Combine): Map<string, number> {
  const [smallest, ...others] = bySize(sources);
  const out = new Map<string, number>();
  for (const [member, raw] of smallest.scores) {
    if (!others.every(({ scores }) => scores.has(member))) continue;
    const start = nanToZero(raw * smallest.weight);
    out.set(member, others.reduce((sum, { scores, weight }) => aggregate(sum, scores.get(member)! * weight), start));
  }
  return out;
}

function difference([first, ...others]: Source[]): Map<string, number> {
  return new Map(Array.from(first.scores).filter(([member]) => !others.some(({ scores }) => scores.has(member))));
}

function evaluate(operation: Operation, sources: Source[], aggregate: Combine): ScoredMember[] {
  const result =
    operation === 'union'
      ? union(sources, aggregate)
      : operation === 'inter'
        ? intersection(sources, aggregate)
        : difference(sources);
  return Array.from(result, ([member, score]) => ({ member, score })).sort(compareScored);
}

const algebra = (operation: Operation, store: boolean) => (ctx: CommandContext): RespValue => {
  const [rawCount, ...rest] = store ? ctx.args.slice(1) : ctx.args;
  const sources = readSources(ctx, rawCount, rest);
  const allowed = { combine: operation !== 'diff', withScores: !store };
  const { aggregate, withScores } = algebraOptions(rest.slice(sources.length), sources, allowed);
  const result = evaluate(operation, sources, aggregate);
  return store ? storeSortedSet(ctx.ks, ctx.args[0], result) : scoredReply(result, withScores, ctx.session.protocol);
};

function intersectionSize(ctx: CommandContext): RespValue {
  const [rawCount, ...rest] = ctx.args;
  const sources = readSources(ctx, rawCount, rest);
  const options = rest.slice(sources.length);
  let limit = 0;
  for (let i = 0; i < options.length; i += 2) {
    if (options[i].toUpperCase() !== 'LIMIT' || i + 1 >= options.length) throw syntaxError();
    limit = positiveIntArg(options[i + 1], "ERR LIMIT can't be negative");
  }
  const { size } = intersection(sources, (a) => a);
  return respInt(limit > 0 ? Math.min(limit, size) : size);
}

const reading = (name: string, run: DataCommand['run']): DataCommand => ({
  name,
  arity: -3,
  flags: ['readonly', 'movablekeys'],
  keys: numKeys(1),
  home: 'zset',
  run
});
const storing = (name: string, operation: Operation): DataCommand => ({
  name,
  arity: -4,
  flags: ['write', 'denyoom', 'movablekeys'],
  keys: numKeys(2, [1]),
  home: 'zset',
  run: algebra(operation, true)
});

export const sortedSetAlgebraCommands: DataCommand[] = [
  reading('ZUNION', algebra('union', false)),
  reading('ZINTER', algebra('inter', false)),
  reading('ZDIFF', algebra('diff', false)),
  reading('ZINTERCARD', intersectionSize),
  storing('ZUNIONSTORE', 'union'),
  storing('ZINTERSTORE', 'inter'),
  storing('ZDIFFSTORE', 'diff')
];
