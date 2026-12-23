import { RESP_NULL_ARRAY, respArray, respBulk, respMap, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import { intArg } from '../numbers.js';
import {
  compareStreamIds,
  formatStreamId,
  indexOfId,
  insertById,
  lowerBound,
  MAX_STREAM_ID,
  MIN_STREAM_ID,
  nextStreamId,
  type ConsumerGroup,
  type Stream,
  type StreamId
} from '../stream.js';
import type { CommandContext, DataCommand, KeySpec } from './spec.js';
import { idArg, noGroup, respDeletedEntry, respEntry } from './streamArgs.js';

/** What a client that had to wait gets at most, unless it gave a COUNT. */
const BLOCKED_COUNT = 1000;

interface ReadArgs {
  /** Null without BLOCK. */
  timeoutMs: number | null;
  /** 0 for everything. */
  count: number;
  noAck: boolean;
  group: { name: string; consumer: string } | null;
  keys: string[];
  ids: string[];
}

function timeoutArg(raw: string): number {
  const ms = intArg(raw, new RedisError('ERR timeout is not an integer or out of range'));
  if (ms < 0) throw new RedisError('ERR timeout is negative');
  return ms;
}

const onlyForGroups = (option: string) =>
  new RedisError(`ERR The ${option} option is only supported by XREADGROUP. You called XREAD instead.`);

function readArgs({ argv, args, inScript }: CommandContext, grouped: boolean): ReadArgs {
  const out: ReadArgs = { timeoutMs: null, count: 0, noAck: false, group: null, keys: [], ids: [] };
  let i = 0;
  let listed = false;
  for (; i < args.length && !listed; i++) {
    const option = args[i].toUpperCase();
    const more = args.length - 1 - i;
    if (option === 'BLOCK' && more > 0) {
      if (inScript) throw new RedisError(`ERR ${argv[0]} command is not allowed with BLOCK option from scripts`);
      out.timeoutMs = timeoutArg(args[++i]);
    } else if (option === 'COUNT' && more > 0) {
      out.count = Math.max(0, intArg(args[++i]));
    } else if (option === 'STREAMS' && more > 0) {
      if (more % 2 !== 0) {
        throw new RedisError(
          "ERR Unbalanced XREAD list of streams: for each stream key an ID or '$' must be specified."
        );
      }
      out.keys = args.slice(i + 1, i + 1 + more / 2);
      out.ids = args.slice(i + 1 + more / 2);
      listed = true;
    } else if (option === 'GROUP' && more > 1) {
      if (!grouped) throw onlyForGroups('GROUP');
      out.group = { name: args[i + 1], consumer: args[i + 2] };
      i += 2;
    } else if (option === 'NOACK') {
      if (!grouped) throw onlyForGroups('NOACK');
      out.noAck = true;
    } else {
      throw syntaxError();
    }
  }
  if (!listed) throw syntaxError();
  if (grouped && !out.group) throw new RedisError('ERR Missing GROUP option for XREADGROUP');
  return out;
}

/** RESP3 has maps for this, RESP2 gets pairs. */
const respStreams = (ctx: CommandContext, found: Array<[string, RespValue]>): RespValue =>
  ctx.session.protocol === 3
    ? respMap(found.map(([key, entries]) => [respBulk(key), entries]))
    : respArray(found.map(([key, entries]) => respArray([respBulk(key), entries])));

/** Indexes of the streams in the order to serve them: after a wait, the one written first. */
const servingOrder = (ctx: CommandContext, keys: string[]): number[] =>
  ctx.resumed ? ctx.blockingCandidates(keys, 'stream').map((key) => keys.indexOf(key)) : [...keys.keys()];

const limited = <T>(items: T[], count: number): T[] => (count > 0 ? items.slice(0, count) : items);

const entriesAfter = (stream: Stream, id: StreamId, count: number) =>
  limited(stream.range(nextStreamId(id) ?? MAX_STREAM_ID, MAX_STREAM_ID), count);

// ---------------------------------------------------------------- XREAD

function xread(ctx: CommandContext): RespValue {
  const { ks, resumed, argv } = ctx;
  const { keys, ids, timeoutMs, count } = readArgs(ctx, false);
  // A client that already waits is not told when its key turns into something else.
  const streams = keys.map((key) =>
    resumed && ks.peek(key) && ks.peek(key)!.type !== 'stream' ? undefined : () => ks.read(key, 'stream')
  );
  const positions = ids.map((raw, i) => {
    const stream = streams[i]?.();
    if (raw === '$') return { stream, after: stream?.lastId ?? MIN_STREAM_ID };
    if (raw === '>') {
      throw new RedisError(
        'ERR The > ID can be specified only when calling XREADGROUP using the GROUP <group> <consumer> option.'
      );
    }
    return { stream, after: idArg(raw) };
  });

  const found: Array<[string, RespValue]> = [];
  for (const i of servingOrder(ctx, keys)) {
    const { stream, after } = positions[i];
    if (!stream?.hasAfter(after) || (resumed && found.length > 0)) continue;
    const most = count || (resumed ? BLOCKED_COUNT : 0);
    found.push([keys[i], respArray(entriesAfter(stream, after, most).map(respEntry))]);
  }
  if (found.length > 0) return respStreams(ctx, found);
  if (timeoutMs === null) return RESP_NULL_ARRAY;
  // `$` means the end of the stream when the client asked, not when it wakes up.
  const resumeAs = [...argv.slice(0, argv.length - ids.length), ...positions.map(({ after }) => formatStreamId(after))];
  return ctx.block(keys, timeoutMs, RESP_NULL_ARRAY, resumeAs);
}

// ---------------------------------------------------------------- XREADGROUP

/** The group must exist. A client that was already waiting for it gets different errors. */
function findGroup({ ks, resumed }: CommandContext, key: string, group: string): ConsumerGroup {
  if (resumed && ks.peek(key)?.type !== 'stream') throw new RedisError('UNBLOCKED the stream key no longer exists');
  const found = ks.read(key, 'stream')?.groups.get(group);
  if (found) return found;
  if (resumed) throw new RedisError('NOGROUP the consumer group this client was blocked on no longer exists');
  throw noGroup(key, group, ' in XREADGROUP with GROUP option');
}

/** Null stands for `>`: entries no consumer of the group has seen. */
function groupPositionArg(raw: string): StreamId | null {
  if (raw === '$') {
    throw new RedisError(
      'ERR The $ ID is meaningless in the context of XREADGROUP: you want to read the history of this consumer by specifying a proper ID, or use the > ID to get new messages. The $ ID would just return an empty result set.'
    );
  }
  if (raw === '>') return null;
  const id = idArg(raw);
  return compareStreamIds(id, MAX_STREAM_ID) === 0 ? null : id;
}

function deliverNew(
  stream: Stream,
  group: ConsumerGroup,
  consumer: string,
  { count, noAck }: { count: number; noAck: boolean },
  now: number
): RespValue {
  const entries = entriesAfter(stream, group.lastDelivered, count);
  for (const { id } of entries) {
    stream.advance(group, id);
    if (noAck) continue;
    const known = group.pending[indexOfId(group.pending, id)];
    // XGROUP SETID can send a group back over entries someone already has.
    if (known) Object.assign(known, { consumer, deliveredAt: now, deliveries: 1 });
    else insertById(group.pending, { id, consumer, deliveredAt: now, deliveries: 1 });
  }
  return respArray(entries.map(respEntry));
}

/** Entries the consumer was given before and has not acknowledged. */
function deliverHistory(
  stream: Stream,
  group: ConsumerGroup,
  consumer: string,
  after: StreamId,
  count: number,
  now: number
): RespValue {
  const mine = group.pending.slice(lowerBound(group.pending, nextStreamId(after)!)).filter((p) => p.consumer === consumer);
  return respArray(
    limited(mine, count).map((pending) => {
      const entry = stream.find(pending.id);
      if (!entry) return respDeletedEntry(pending.id);
      pending.deliveredAt = now;
      pending.deliveries++;
      return respEntry(entry);
    })
  );
}

function xreadgroup(ctx: CommandContext): RespValue {
  const { ks, now, resumed } = ctx;
  const { keys, ids, timeoutMs, count, noAck, group } = readArgs(ctx, true);
  const { name, consumer } = group!;
  const positions = ids.map((raw, i) => {
    findGroup(ctx, keys[i], name);
    return groupPositionArg(raw);
  });

  const found: Array<[string, RespValue]> = [];
  for (const i of servingOrder(ctx, keys)) {
    if (resumed && found.length > 0) break;
    const after = positions[i];
    const current = ks.read(keys[i], 'stream')!;
    if (!after && !current.hasAfter(current.groups.get(name)!.lastDelivered)) continue;
    const stream = ks.modify(keys[i], 'stream')!;
    const target = stream.groups.get(name)!;
    target.consumers.set(consumer, { seenAt: now });
    const most = count || (resumed ? BLOCKED_COUNT : 0);
    found.push([
      keys[i],
      after
        ? deliverHistory(stream, target, consumer, after, most, now)
        : deliverNew(stream, target, consumer, { count: most, noAck }, now)
    ]);
  }
  if (found.length > 0) return respStreams(ctx, found);
  return timeoutMs === null ? RESP_NULL_ARRAY : ctx.block(keys, timeoutMs, RESP_NULL_ARRAY);
}

const OPTION_VALUES: Record<string, number> = { BLOCK: 1, COUNT: 1, GROUP: 2, NOACK: 0 };

const streamKeys: KeySpec = (argv) => {
  for (let i = 1; i < argv.length; i++) {
    const option = argv[i].toUpperCase();
    if (option === 'STREAMS') return Array.from({ length: Math.floor((argv.length - i - 1) / 2) }, (_, k) => i + 1 + k);
    if (!Object.hasOwn(OPTION_VALUES, option)) return [];
    i += OPTION_VALUES[option];
  }
  return [];
};

export const streamReadCommands: DataCommand[] = [
  {
    name: 'XREAD',
    arity: -4,
    flags: ['readonly', 'blocking', 'movablekeys'],
    keys: streamKeys,
    home: 'stream',
    run: xread
  },
  {
    name: 'XREADGROUP',
    arity: -7,
    flags: ['write', 'blocking', 'movablekeys'],
    keys: streamKeys,
    home: 'stream',
    run: xreadgroup
  }
];
