import { RESP_NULL, respArray, respBulk, respBulks, respInt, respSet, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import type { Keyspace } from '../keyspace.js';
import { intArg, parseInt64, positiveIntArg } from '../numbers.js';
import { randomCountArg, sample } from '../sampling.js';
import { scanCursor, scanOptions, scanStep } from '../scan.js';
import { ALL_KEYS, numKeys, ONE_KEY, type CommandContext, type DataCommand, type KeySpec } from './spec.js';

const INTSET_ENTRIES = 512;

/** Redis keeps small sets of integers in an intset, which SSCAN always returns in one page. */
const isIntset = (set: Set<string>): boolean =>
  set.size <= INTSET_ENTRIES && [...set].every((member) => parseInt64(member) !== null);

function add({ args: [key, ...members], ks }: CommandContext): RespValue {
  const existing = ks.read(key, 'set');
  const fresh = new Set(members.filter((member) => !existing?.has(member)));
  if (fresh.size > 0) {
    const set = ks.upsert(key, 'set');
    for (const member of fresh) set.add(member);
  }
  return respInt(fresh.size);
}

function removeMembers(ks: Keyspace, key: string, members: Iterable<string>): number {
  const existing = ks.read(key, 'set');
  const doomed = new Set([...members].filter((member) => existing?.has(member)));
  if (doomed.size > 0) {
    const set = ks.modify(key, 'set')!;
    for (const member of doomed) set.delete(member);
  }
  return doomed.size;
}

function areMembers({ args: [key, ...members], ks }: CommandContext): RespValue {
  const set = ks.read(key, 'set');
  return respArray(members.map((member) => respInt(set?.has(member) ? 1 : 0)));
}

function pop(ctx: CommandContext): RespValue {
  const [key, rawCount, ...rest] = ctx.args;
  if (rest.length > 0) throw syntaxError();
  const count = rawCount === undefined ? 1 : positiveIntArg(rawCount);
  const picked = sample([...(ctx.ks.read(key, 'set') ?? [])], count, () => ctx.random());
  removeMembers(ctx.ks, key, picked);
  return rawCount === undefined ? respBulk(picked[0] ?? null) : respSet(picked);
}

function randomMember(ctx: CommandContext): RespValue {
  const [key, rawCount, ...rest] = ctx.args;
  if (rest.length > 0) throw syntaxError();
  const count = rawCount === undefined ? -1 : randomCountArg(rawCount);
  const picked = sample([...(ctx.ks.read(key, 'set') ?? [])], count, () => ctx.random());
  if (rawCount !== undefined) return respBulks(picked);
  return picked.length > 0 ? respBulk(picked[0]) : RESP_NULL;
}

function move({ args: [source, target, member], ks }: CommandContext): RespValue {
  const from = ks.read(source, 'set');
  if (!from) return respInt(0);
  const to = ks.read(target, 'set');
  if (!from.has(member)) return respInt(0);
  if (source === target) return respInt(1);
  removeMembers(ks, source, [member]);
  if (!to?.has(member)) ks.upsert(target, 'set').add(member);
  return respInt(1);
}

type Combine = (sets: Array<ReadonlySet<string>>) => Set<string>;

const intersect: Combine = ([first, ...others]) =>
  new Set([...first].filter((member) => others.every((other) => other.has(member))));
const unite: Combine = (sets) => new Set(sets.flatMap((set) => [...set]));
const subtract: Combine = ([first, ...others]) =>
  new Set([...first].filter((member) => !others.some((other) => other.has(member))));

/** Reads every key even when one is missing, because a wrong type anywhere is an error. */
const combined = (ks: Keyspace, keys: string[], combine: Combine): Set<string> =>
  combine(keys.map((key) => ks.read(key, 'set') ?? new Set<string>()));

const reply =
  (combine: Combine) =>
  ({ args, ks }: CommandContext): RespValue =>
    respSet(combined(ks, args, combine));

const store =
  (combine: Combine) =>
  ({ args: [target, ...keys], ks }: CommandContext): RespValue => {
    const value = combined(ks, keys, combine);
    if (value.size === 0) ks.delete(target);
    else ks.put(target, { type: 'set', value });
    return respInt(value.size);
  };

function intersectionSize({ args: [rawTotal, ...rest], ks }: CommandContext): RespValue {
  const invalid = new RedisError('ERR numkeys should be greater than 0');
  const total = intArg(rawTotal, invalid);
  if (total < 1) throw invalid;
  if (total > rest.length) throw new RedisError("ERR Number of keys can't be greater than number of args");
  let limit = 0;
  for (let i = total; i < rest.length; i += 2) {
    if (rest[i].toUpperCase() !== 'LIMIT' || rest[i + 1] === undefined) throw syntaxError();
    limit = positiveIntArg(rest[i + 1], "ERR LIMIT can't be negative");
  }
  const { size } = combined(ks, rest.slice(0, total), intersect);
  return respInt(limit > 0 ? Math.min(limit, size) : size);
}

function scan({ args: [key, rawCursor, ...options], ks }: CommandContext): RespValue {
  const cursor = scanCursor(rawCursor);
  const set = ks.read(key, 'set');
  if (!set) return respArray([respBulk('0'), respArray([])]);
  const { match, count } = scanOptions(options);
  const { next, page } = scanStep(set, (member) => member, cursor, isIntset(set) ? set.size : count);
  return respArray([respBulk(String(next)), respBulks(page.filter(match))]);
}

const command = (
  name: string,
  arity: number,
  flags: DataCommand['flags'],
  run: DataCommand['run'],
  keys: KeySpec = ONE_KEY
): DataCommand => ({ name, arity, flags, keys, home: 'set', run });

export const setCommands: DataCommand[] = [
  command('SADD', -3, ['write', 'denyoom', 'fast'], add),
  command('SREM', -3, ['write', 'fast'], ({ args: [key, ...members], ks }) => respInt(removeMembers(ks, key, members))),
  command('SMEMBERS', 2, ['readonly'], ({ args, ks }) => respSet(ks.read(args[0], 'set') ?? [])),
  command('SISMEMBER', 3, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'set')?.has(args[1]) ? 1 : 0)),
  command('SMISMEMBER', -3, ['readonly', 'fast'], areMembers),
  command('SCARD', 2, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'set')?.size ?? 0)),
  command('SPOP', -2, ['write', 'fast'], pop),
  command('SRANDMEMBER', -2, ['readonly'], randomMember),
  command('SMOVE', 4, ['write', 'fast'], move, { first: 1, last: 2, step: 1 }),
  command('SINTER', -2, ['readonly'], reply(intersect), ALL_KEYS),
  command('SINTERCARD', -3, ['readonly', 'movablekeys'], intersectionSize, numKeys(1)),
  command('SINTERSTORE', -3, ['write', 'denyoom'], store(intersect), ALL_KEYS),
  command('SUNION', -2, ['readonly'], reply(unite), ALL_KEYS),
  command('SUNIONSTORE', -3, ['write', 'denyoom'], store(unite), ALL_KEYS),
  command('SDIFF', -2, ['readonly'], reply(subtract), ALL_KEYS),
  command('SDIFFSTORE', -3, ['write', 'denyoom'], store(subtract), ALL_KEYS),
  command('SSCAN', -3, ['readonly'], scan)
];
