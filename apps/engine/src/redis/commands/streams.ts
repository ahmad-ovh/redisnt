import { RESP_NULL, RESP_NULL_ARRAY, RESP_OK, respArray, respInt, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError, wrongArity } from '../errors.js';
import { int64Arg, intArg } from '../numbers.js';
import {
  compareStreamIds,
  MAX_STREAM_ID,
  MIN_STREAM_ID,
  nextStreamId,
  type NodeLimits,
  type Stream,
  type StreamId,
  type TrimRule
} from '../stream.js';
import { ONE_KEY, type CommandContext, type DataCommand } from './spec.js';
import { idArg, rangeEndArg, rangeStartArg, readOptions, respEntry, respId } from './streamArgs.js';
import { streamGroupCommands } from './streamGroups.js';
import { streamInfoCommands } from './streamInfo.js';
import { streamReadCommands } from './streamRead.js';

/** `*`, `ms-*` or a full ID. */
type NewId = { ms: bigint; seq: bigint | null } | null;

interface AddOrTrimArgs {
  trim: TrimRule | null;
  createKey: boolean;
  /** Where the ID is in args. Past the end if there is none. */
  idAt: number;
  id: NewId;
}

const nodeLimits = ({ server }: CommandContext): NodeLimits => ({
  maxBytes: Number(server.config.get('stream-node-max-bytes')),
  maxEntries: Number(server.config.get('stream-node-max-entries'))
});

const defaultTrimLimit = (ctx: CommandContext): number =>
  Math.min(100 * nodeLimits(ctx).maxEntries || 10_000, 1_000_000);

function newIdArg(raw: string): NewId {
  if (raw === '*') return null;
  const partial = /^(\d+)-\*$/.exec(raw);
  return partial ? { ms: idArg(partial[1]).ms, seq: null } : idArg(raw);
}

function addOrTrimArgs(ctx: CommandContext, adding: boolean): AddOrTrimArgs {
  const { args } = ctx;
  let keep: TrimRule['keep'] | null = null;
  let approximate = false;
  let limit: number | null = null;
  let createKey = true;
  let id: NewId = null;
  let i = 1;
  for (; i < args.length; i++) {
    const option = args[i].toUpperCase();
    const hasValue = i + 1 < args.length;
    if ((option === 'MAXLEN' || option === 'MINID') && hasValue) {
      if (keep) throw new RedisError('ERR syntax error, MAXLEN and MINID options at the same time are not compatible');
      if (i + 2 < args.length && (args[i + 1] === '~' || args[i + 1] === '=')) approximate = args[++i] === '~';
      const raw = args[++i];
      if (option === 'MINID') keep = { minId: idArg(raw) };
      else {
        const maxLength = intArg(raw);
        if (maxLength < 0) throw new RedisError('ERR The MAXLEN argument must be >= 0.');
        keep = { maxLength };
      }
    } else if (option === 'LIMIT' && hasValue) {
      limit = intArg(args[++i]);
      if (limit < 0) throw new RedisError('ERR The LIMIT argument must be >= 0.');
    } else if (adding && option === 'NOMKSTREAM') {
      createKey = false;
    } else if (adding) {
      id = newIdArg(args[i]);
      break;
    } else {
      throw syntaxError();
    }
  }
  if (limit && !keep) throw new RedisError('ERR syntax error, LIMIT cannot be used without specifying a trimming strategy');
  if (!adding && !keep) throw new RedisError('ERR syntax error, XTRIM must be called with a trimming strategy');
  if (limit !== null && !approximate) {
    throw new RedisError('ERR syntax error, LIMIT cannot be used without the special ~ option');
  }
  const trim = keep && { keep, approximate, limit: approximate ? limit ?? defaultTrimLimit(ctx) : 0 };
  return { trim, createKey, idAt: i, id };
}

function chooseId(wanted: NewId, last: StreamId, now: number): StreamId {
  if (compareStreamIds(last, MAX_STREAM_ID) === 0) {
    throw new RedisError('ERR The stream has exhausted the last possible ID, unable to add more items');
  }
  if (!wanted) return BigInt(now) > last.ms ? { ms: BigInt(now), seq: 0n } : nextStreamId(last)!;
  const { ms, seq } = wanted;
  const id = { ms, seq: seq ?? (ms === last.ms ? last.seq + 1n : 0n) };
  // Redis reports a sequence that ran out with this unrelated message.
  if (id.seq > MAX_STREAM_ID.seq) throw new RedisError('ERR Elements are too large to be stored');
  if (compareStreamIds(id, last) <= 0) {
    throw new RedisError('ERR The ID specified in XADD is equal or smaller than the target stream top item');
  }
  return id;
}

function xadd(ctx: CommandContext): RespValue {
  const { args, ks } = ctx;
  const { trim, createKey, idAt, id: wanted } = addOrTrimArgs(ctx, true);
  const fields = args.slice(idAt + 1);
  if (fields.length < 2 || fields.length % 2 === 1) throw wrongArity('xadd');
  if (wanted && wanted.ms === 0n && wanted.seq === 0n) {
    throw new RedisError('ERR The ID specified in XADD must be greater than 0-0');
  }
  const existing = ks.read(args[0], 'stream');
  if (!existing && !createKey) return RESP_NULL;
  const id = chooseId(wanted, existing?.lastId ?? MIN_STREAM_ID, ctx.now);
  const stream = ks.upsert(args[0], 'stream');
  stream.append(id, fields, nodeLimits(ctx));
  if (trim) stream.trim(trim);
  return respId(id);
}

function xtrim(ctx: CommandContext): RespValue {
  const [key] = ctx.args;
  const trim = addOrTrimArgs(ctx, false).trim!;
  const removes = ctx.ks.read(key, 'stream')?.planTrim(trim).entries ?? 0;
  return respInt(removes > 0 ? ctx.ks.modify(key, 'stream')!.trim(trim) : 0);
}

function xrange({ args, ks }: CommandContext, reverse: boolean): RespValue {
  const [key, first, second, ...options] = args;
  const start = rangeStartArg(reverse ? second : first);
  const end = rangeEndArg(reverse ? first : second);
  let count = Infinity;
  readOptions(options, (name, value) => {
    if (name !== 'COUNT') return false;
    count = Math.max(0, intArg(value()));
  });
  const stream = ks.read(key, 'stream');
  if (!stream) return respArray([]);
  if (count === 0) return RESP_NULL_ARRAY;
  const entries = stream.range(start, end);
  if (reverse) entries.reverse();
  return respArray(entries.slice(0, count).map(respEntry));
}

function xdel({ args: [key, ...raw], ks }: CommandContext): RespValue {
  const found = ks.read(key, 'stream');
  if (!found) return respInt(0);
  const ids = raw.map((id) => idArg(id));
  if (!ids.some((id) => found.find(id))) return respInt(0);
  const stream = ks.modify(key, 'stream')!;
  return respInt(ids.filter((id) => stream.delete(id)).length);
}

function checkNewLastId(stream: Stream, id: StreamId, entriesAdded: bigint | null): void {
  if (stream.entries.length === 0) return;
  if (stream.hasAfter(id)) {
    throw new RedisError('ERR The ID specified in XSETID is smaller than the target stream top item');
  }
  if (entriesAdded !== null && BigInt(stream.entries.length) > entriesAdded) {
    throw new RedisError('ERR The entries_added specified in XSETID is smaller than the target stream length');
  }
}

function xsetid({ args: [key, rawId, ...options], ks }: CommandContext): RespValue {
  const id = idArg(rawId);
  let entriesAdded: bigint | null = null;
  let maxDeletedId = MIN_STREAM_ID;
  readOptions(options, (name, value) => {
    if (name === 'ENTRIESADDED') {
      entriesAdded = int64Arg(value());
      if (entriesAdded < 0n) throw new RedisError('ERR entries_added must be positive');
    } else if (name === 'MAXDELETEDID') {
      maxDeletedId = idArg(value());
      if (compareStreamIds(id, maxDeletedId) < 0) {
        throw new RedisError('ERR The ID specified in XSETID is smaller than the provided max_deleted_entry_id');
      }
    } else return false;
  });
  const found = ks.read(key, 'stream');
  if (!found) throw new RedisError('ERR no such key');
  checkNewLastId(found, id, entriesAdded);
  const stream = ks.modify(key, 'stream')!;
  stream.lastId = id;
  if (entriesAdded !== null) stream.entriesAdded = entriesAdded;
  if (compareStreamIds(maxDeletedId, MIN_STREAM_ID) > 0) stream.maxDeletedId = maxDeletedId;
  return RESP_OK;
}

export const streamCommands: DataCommand[] = [
  { name: 'XADD', arity: -5, flags: ['write', 'denyoom', 'fast'], keys: ONE_KEY, home: 'stream', run: xadd },
  {
    name: 'XLEN',
    arity: 2,
    flags: ['readonly', 'fast'],
    keys: ONE_KEY,
    home: 'stream',
    run: ({ args, ks }) => respInt(ks.read(args[0], 'stream')?.entries.length ?? 0)
  },
  { name: 'XRANGE', arity: -4, flags: ['readonly'], keys: ONE_KEY, home: 'stream', run: (ctx) => xrange(ctx, false) },
  { name: 'XREVRANGE', arity: -4, flags: ['readonly'], keys: ONE_KEY, home: 'stream', run: (ctx) => xrange(ctx, true) },
  { name: 'XDEL', arity: -3, flags: ['write', 'fast'], keys: ONE_KEY, home: 'stream', run: xdel },
  { name: 'XTRIM', arity: -4, flags: ['write'], keys: ONE_KEY, home: 'stream', run: xtrim },
  { name: 'XSETID', arity: -3, flags: ['write', 'denyoom', 'fast'], keys: ONE_KEY, home: 'stream', run: xsetid },
  ...streamReadCommands,
  ...streamGroupCommands,
  ...streamInfoCommands
];
