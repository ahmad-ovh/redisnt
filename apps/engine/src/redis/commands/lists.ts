import { RESP_NULL, RESP_NULL_ARRAY, RESP_OK, respArray, respBulk, respBulks, respInt, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError, wrongArity } from '../errors.js';
import type { Keyspace } from '../keyspace.js';
import { intArg, positiveIntArg, timeoutArg } from '../numbers.js';
import type { RedisList } from '../values.js';
import { numKeys, ONE_KEY, type CommandContext, type DataCommand, type KeySpec } from './spec.js';

type End = 'LEFT' | 'RIGHT';

const TWO_KEYS: KeySpec = { first: 1, last: 2, step: 1 };
const KEYS_THEN_TIMEOUT: KeySpec = { first: 1, last: -2, step: 1 };

function endArg(raw: string): End {
  const end = raw.toUpperCase();
  if (end !== 'LEFT' && end !== 'RIGHT') throw syntaxError();
  return end;
}

function countArg(raw: string, message: string): number {
  const n = intArg(raw, new RedisError(message));
  if (n < 1) throw new RedisError(message);
  return n;
}

/** Turns inclusive Redis indexes, negative from the end, into the bounds `slice` takes. */
function sliceBounds(start: number, stop: number, length: number): [number, number] {
  const from = Math.max(0, start < 0 ? start + length : start);
  const to = Math.min(length, (stop < 0 ? stop + length : stop) + 1);
  return from < to ? [from, to] : [0, 0];
}

function insertAt(list: RedisList, end: End, values: string[]): void {
  // LPUSH a b c pushes one at a time, so c ends up first.
  list.replace(end === 'LEFT' ? [...values].reverse().concat(list.items) : list.items.concat(values));
}

function take(list: RedisList, end: End, count: number): string[] {
  const { items } = list;
  const cut = end === 'LEFT' ? Math.min(count, items.length) : Math.max(0, items.length - count);
  const [left, right] = [items.slice(0, cut), items.slice(cut)];
  list.replace(end === 'LEFT' ? right : left);
  return end === 'LEFT' ? left : right.reverse();
}

const push =
  (end: End, onlyExisting = false) =>
  ({ args: [key, ...values], ks }: CommandContext): RespValue => {
    const list = onlyExisting ? ks.modify(key, 'list') : ks.upsert(key, 'list');
    if (!list) return respInt(0);
    insertAt(list, end, values);
    return respInt(list.items.length);
  };

const pop =
  (end: End) =>
  ({ argv, args: [key, rawCount], ks }: CommandContext): RespValue => {
    if (argv.length > 3) throw wrongArity(argv[0]);
    if (rawCount === undefined) {
      const list = ks.modify(key, 'list');
      return list ? respBulk(take(list, end, 1)[0]) : RESP_NULL;
    }
    const count = positiveIntArg(rawCount);
    const list = count === 0 ? ks.read(key, 'list') : ks.modify(key, 'list');
    if (!list) return RESP_NULL_ARRAY;
    return respBulks(count === 0 ? [] : take(list, end, count));
  };

function index({ args: [key, raw], ks }: CommandContext): RespValue {
  const list = ks.read(key, 'list');
  return list ? respBulk(list.items.at(intArg(raw)) ?? null) : RESP_NULL;
}

function set({ args: [key, raw, value], ks }: CommandContext): RespValue {
  const length = ks.read(key, 'list')?.items.length;
  if (length === undefined) throw new RedisError('ERR no such key');
  const at = intArg(raw);
  if (at >= length || at < -length) throw new RedisError('ERR index out of range');
  const list = ks.modify(key, 'list')!;
  const items = [...list.items];
  items[at < 0 ? at + length : at] = value;
  list.replace(items);
  return RESP_OK;
}

function range({ args: [key, start, stop], ks }: CommandContext): RespValue {
  const [from, to] = [intArg(start), intArg(stop)];
  const items = ks.read(key, 'list')?.items ?? [];
  return respBulks(items.slice(...sliceBounds(from, to, items.length)));
}

function trim({ args: [key, start, stop], ks }: CommandContext): RespValue {
  const [from, to] = [intArg(start), intArg(stop)];
  const list = ks.modify(key, 'list');
  list?.replace(list.items.slice(...sliceBounds(from, to, list.items.length)));
  return RESP_OK;
}

function remove({ args: [key, rawCount, value], ks }: CommandContext): RespValue {
  const count = intArg(rawCount);
  const items = ks.read(key, 'list')?.items ?? [];
  let matches = items.flatMap((item, i) => (item === value ? [i] : []));
  if (count > 0) matches = matches.slice(0, count);
  if (count < 0) matches = matches.slice(count);
  if (matches.length > 0) {
    const doomed = new Set(matches);
    ks.modify(key, 'list')!.replace(items.filter((_, i) => !doomed.has(i)));
  }
  return respInt(matches.length);
}

function insert({ args: [key, rawWhere, pivot, value], ks }: CommandContext): RespValue {
  const where = rawWhere.toUpperCase();
  if (where !== 'BEFORE' && where !== 'AFTER') throw syntaxError();
  const items = ks.read(key, 'list')?.items;
  if (!items) return respInt(0);
  const found = items.indexOf(pivot);
  if (found === -1) return respInt(-1);
  const at = where === 'AFTER' ? found + 1 : found;
  ks.modify(key, 'list')!.replace([...items.slice(0, at), value, ...items.slice(at)]);
  return respInt(items.length + 1);
}

function position({ args: [key, value, ...options], ks }: CommandContext): RespValue {
  let rank = 1;
  let count: number | undefined;
  let maxLength = 0;
  for (let i = 0; i < options.length; i += 2) {
    const option = options[i].toUpperCase();
    const raw = options[i + 1];
    if (raw === undefined) throw syntaxError();
    if (option === 'RANK') {
      rank = intArg(raw);
      if (rank === 0) {
        throw new RedisError(
          "ERR RANK can't be zero: use 1 to start from the first match, 2 from the second ... or use negative to start from the end of the list"
        );
      }
    } else if (option === 'COUNT') count = positiveIntArg(raw, "ERR COUNT can't be negative");
    else if (option === 'MAXLEN') maxLength = positiveIntArg(raw, "ERR MAXLEN can't be negative");
    else throw syntaxError();
  }

  const items = ks.read(key, 'list')?.items ?? [];
  const wanted = count === undefined ? 1 : count || Infinity;
  const steps = Math.min(maxLength || Infinity, items.length);
  const found: number[] = [];
  // The lowest integer has no absolute value in C, and Redis then skips nothing.
  let toSkip = rank === Number.MIN_SAFE_INTEGER ? 0 : Math.abs(rank) - 1;
  for (let step = 0; step < steps && found.length < wanted; step++) {
    const at = rank > 0 ? step : items.length - 1 - step;
    if (items[at] === value && toSkip-- <= 0) found.push(at);
  }
  if (count !== undefined) return respArray(found.map(respInt));
  return found.length > 0 ? respInt(found[0]) : RESP_NULL;
}

/** Moves one element. The caller has made sure that `source` is a list. */
function moveElement(ks: Keyspace, source: string, target: string, from: End, to: End): RespValue {
  ks.read(target, 'list');
  const [element] = take(ks.modify(source, 'list')!, from, 1);
  // A list rotated onto itself may be empty for a moment, which `upsert` does not mind.
  insertAt(ks.upsert(target, 'list'), to, [element]);
  return respBulk(element);
}

function move(ctx: CommandContext, from: End, to: End): RespValue {
  const [source, target] = ctx.args;
  return ctx.ks.read(source, 'list') ? moveElement(ctx.ks, source, target, from, to) : RESP_NULL;
}

function blockingMove(ctx: CommandContext, from: End, to: End, rawTimeout: string): RespValue {
  const timeout = timeoutArg(rawTimeout);
  const [source, target] = ctx.args;
  const ready = ctx.blockingCandidates([source], 'list').some((key) => ctx.ks.read(key, 'list'));
  // Redis answers with a null array when the wait times out, yet with a null string inside MULTI.
  return ready ? moveElement(ctx.ks, source, target, from, to) : ctx.block([source], timeout, ctx.canBlock ? RESP_NULL_ARRAY : RESP_NULL);
}

const blockingPop =
  (end: End) =>
  (ctx: CommandContext): RespValue => {
    const keys = ctx.args.slice(0, -1);
    const timeout = timeoutArg(ctx.args.at(-1)!);
    for (const key of ctx.blockingCandidates(keys, 'list')) {
      const list = ctx.ks.modify(key, 'list');
      if (list) return respBulks([key, take(list, end, 1)[0]]);
    }
    return ctx.block(keys, timeout, RESP_NULL_ARRAY);
  };

interface MultiPop {
  keys: string[];
  end: End;
  count: number;
}

/** Parses `numkeys key [key ...] LEFT|RIGHT [COUNT count]`. */
function multiPopArgs(args: string[]): MultiPop {
  const total = countArg(args[0], 'ERR numkeys should be greater than 0');
  const rawEnd = args[total + 1];
  if (rawEnd === undefined) throw syntaxError();
  const end = endArg(rawEnd);
  const options = args.slice(total + 2);
  if (options.length === 0) return { keys: args.slice(1, total + 1), end, count: 1 };
  if (options[0].toUpperCase() !== 'COUNT' || options.length === 1) throw syntaxError();
  const count = countArg(options[1], 'ERR count should be greater than 0');
  if (options.length > 2) throw syntaxError();
  return { keys: args.slice(1, total + 1), end, count };
}

function popFirst(ks: Keyspace, keys: string[], { end, count }: MultiPop): RespValue | undefined {
  for (const key of keys) {
    const list = ks.modify(key, 'list');
    if (list) return respArray([respBulk(key), respBulks(take(list, end, count))]);
  }
  return undefined;
}

function multiPop({ args, ks }: CommandContext): RespValue {
  const request = multiPopArgs(args);
  return popFirst(ks, request.keys, request) ?? RESP_NULL_ARRAY;
}

function blockingMultiPop(ctx: CommandContext): RespValue {
  const timeout = timeoutArg(ctx.args[0]);
  const request = multiPopArgs(ctx.args.slice(1));
  const popped = popFirst(ctx.ks, ctx.blockingCandidates(request.keys, 'list'), request);
  return popped ?? ctx.block(request.keys, timeout, RESP_NULL_ARRAY);
}

const command = (
  name: string,
  arity: number,
  flags: DataCommand['flags'],
  run: DataCommand['run'],
  keys: KeySpec = ONE_KEY
): DataCommand => ({ name, arity, flags, keys, home: 'list', run });

export const listCommands: DataCommand[] = [
  command('LPUSH', -3, ['write', 'denyoom', 'fast'], push('LEFT')),
  command('RPUSH', -3, ['write', 'denyoom', 'fast'], push('RIGHT')),
  command('LPUSHX', -3, ['write', 'denyoom', 'fast'], push('LEFT', true)),
  command('RPUSHX', -3, ['write', 'denyoom', 'fast'], push('RIGHT', true)),
  command('LPOP', -2, ['write', 'fast'], pop('LEFT')),
  command('RPOP', -2, ['write', 'fast'], pop('RIGHT')),
  command('LLEN', 2, ['readonly', 'fast'], ({ args, ks }) => respInt(ks.read(args[0], 'list')?.items.length ?? 0)),
  command('LINDEX', 3, ['readonly'], index),
  command('LSET', 4, ['write', 'denyoom'], set),
  command('LRANGE', 4, ['readonly'], range),
  command('LTRIM', 4, ['write'], trim),
  command('LREM', 4, ['write'], remove),
  command('LINSERT', 5, ['write', 'denyoom'], insert),
  command('LPOS', -3, ['readonly'], position),
  command('LMOVE', 5, ['write', 'denyoom'], (ctx) => move(ctx, endArg(ctx.args[2]), endArg(ctx.args[3])), TWO_KEYS),
  command('RPOPLPUSH', 3, ['write', 'denyoom'], (ctx) => move(ctx, 'RIGHT', 'LEFT'), TWO_KEYS),
  command('LMPOP', -4, ['write', 'movablekeys'], multiPop, numKeys(1)),
  command('BLPOP', -3, ['write', 'noscript', 'blocking'], blockingPop('LEFT'), KEYS_THEN_TIMEOUT),
  command('BRPOP', -3, ['write', 'noscript', 'blocking'], blockingPop('RIGHT'), KEYS_THEN_TIMEOUT),
  command(
    'BLMOVE',
    6,
    ['write', 'denyoom', 'noscript', 'blocking'],
    (ctx) => blockingMove(ctx, endArg(ctx.args[2]), endArg(ctx.args[3]), ctx.args[4]),
    TWO_KEYS
  ),
  command(
    'BRPOPLPUSH',
    4,
    ['write', 'denyoom', 'noscript', 'blocking'],
    (ctx) => blockingMove(ctx, 'RIGHT', 'LEFT', ctx.args[2]),
    TWO_KEYS
  ),
  command('BLMPOP', -5, ['write', 'blocking', 'movablekeys'], blockingMultiPop, numKeys(2))
];
