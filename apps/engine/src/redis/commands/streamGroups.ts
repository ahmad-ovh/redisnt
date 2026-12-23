import {
  RESP_NULL,
  RESP_NULL_ARRAY,
  RESP_OK,
  respArray,
  respBulk,
  respInt,
  type RespValue
} from '../../resp/codec.js';
import { compareBytes } from '../bytes.js';
import { RedisError, syntaxError } from '../errors.js';
import { int64Arg, intArg } from '../numbers.js';
import {
  compareStreamIds,
  indexOfId,
  insertById,
  lowerBound,
  MIN_STREAM_ID,
  type ConsumerGroup,
  type PendingEntry,
  type StreamId
} from '../stream.js';
import { ONE_KEY, type CommandContext, type DataCommand } from './spec.js';
import {
  badSubcommand,
  edgeIdArg,
  helpReply,
  idArg,
  noGroup,
  noGroupInKey,
  parseId,
  rangeEndArg,
  rangeStartArg,
  readOptions,
  respEntry,
  respId,
  runSubcommand
} from './streamArgs.js';

const MAX_AUTOCLAIM_COUNT = (2n ** 63n - 1n) / 16n;
/** XAUTOCLAIM looks at this many pending entries for each one it may return. */
const AUTOCLAIM_ATTEMPTS = 10;

// ---------------------------------------------------------------- XGROUP

function groupOptions({ args }: CommandContext): { makeStream: boolean; entriesRead: bigint | null } {
  const creating = args[0].toUpperCase() === 'CREATE';
  let makeStream = false;
  let entriesRead: bigint | null = null;
  readOptions(
    args.slice(4),
    (name, value) => {
      if (creating && name === 'MKSTREAM') makeStream = true;
      else if (name === 'ENTRIESREAD') {
        const n = int64Arg(value());
        if (n < -1n) throw new RedisError('ERR value for ENTRIESREAD must be positive or -1');
        entriesRead = n === -1n ? null : n;
      } else return false;
    },
    () => badSubcommand('XGROUP', args[0])
  );
  return { makeStream, entriesRead };
}

const streamFor = ({ args, ks }: CommandContext) => {
  const stream = ks.read(args[1], 'stream');
  if (stream) return stream;
  throw new RedisError(
    'ERR The XGROUP subcommand requires the key to exist. Note that for CREATE you may want to use the MKSTREAM option to create an empty stream automatically.'
  );
};

function groupFor(ctx: CommandContext): ConsumerGroup {
  const group = streamFor(ctx).groups.get(ctx.args[2]);
  if (!group) throw noGroupInKey(ctx.args[1], ctx.args[2]);
  return group;
}

const changeGroup = ({ args, ks }: CommandContext): ConsumerGroup => ks.modify(args[1], 'stream')!.groups.get(args[2])!;

function createGroup(ctx: CommandContext): RespValue {
  const { args, ks } = ctx;
  const { makeStream, entriesRead } = groupOptions(ctx);
  const stream = makeStream ? ks.read(args[1], 'stream') : streamFor(ctx);
  if (args.length > 7) throw badSubcommand('XGROUP', args[0]);
  const lastDelivered = args[3] === '$' ? stream?.lastId ?? MIN_STREAM_ID : idArg(args[3]);
  if (stream?.groups.has(args[2])) throw new RedisError('BUSYGROUP Consumer Group name already exists');
  ks.upsert(args[1], 'stream').groups.set(args[2], { lastDelivered, entriesRead, pending: [], consumers: new Map() });
  return RESP_OK;
}

function setGroupId(ctx: CommandContext): RespValue {
  const { args } = ctx;
  const { entriesRead } = groupOptions(ctx);
  groupFor(ctx);
  if (args.length !== 4 && args.length !== 6) throw badSubcommand('XGROUP', args[0]);
  const lastDelivered = args[3] === '$' ? streamFor(ctx).lastId : edgeIdArg(args[3]);
  Object.assign(changeGroup(ctx), { lastDelivered, entriesRead });
  return RESP_OK;
}

function destroyGroup(ctx: CommandContext): RespValue {
  const { args, ks } = ctx;
  if (!streamFor(ctx).groups.has(args[2])) return respInt(0);
  ks.modify(args[1], 'stream')!.groups.delete(args[2]);
  return respInt(1);
}

function createConsumer(ctx: CommandContext): RespValue {
  const name = ctx.args[3];
  if (groupFor(ctx).consumers.has(name)) return respInt(0);
  changeGroup(ctx).consumers.set(name, { seenAt: ctx.now });
  return respInt(1);
}

function deleteConsumer(ctx: CommandContext): RespValue {
  const name = ctx.args[3];
  if (!groupFor(ctx).consumers.has(name)) return respInt(0);
  const group = changeGroup(ctx);
  const before = group.pending.length;
  group.pending = group.pending.filter((p) => p.consumer !== name);
  group.consumers.delete(name);
  return respInt(before - group.pending.length);
}

const XGROUP_HELP = [
  'CREATE <key> <groupname> <id|$> [option]',
  '    Create a new consumer group. Options are:',
  '    * MKSTREAM',
  '      Create the empty stream if it does not exist.',
  '    * ENTRIESREAD entries_read',
  "      Set the group's entries_read counter (internal use).",
  'CREATECONSUMER <key> <groupname> <consumer>',
  '    Create a new consumer in the specified group.',
  'DELCONSUMER <key> <groupname> <consumer>',
  '    Remove the specified consumer.',
  'DESTROY <key> <groupname>',
  '    Remove the specified group.',
  'SETID <key> <groupname> <id|$> [ENTRIESREAD entries_read]',
  '    Set the current group ID and entries_read counter.'
];

const XGROUP = {
  CREATE: { arity: -5, run: createGroup },
  SETID: { arity: -5, run: setGroupId },
  DESTROY: { arity: 4, run: destroyGroup },
  CREATECONSUMER: { arity: 5, run: createConsumer },
  DELCONSUMER: { arity: 5, run: deleteConsumer },
  HELP: { arity: 2, run: () => helpReply('XGROUP', XGROUP_HELP) }
};

// ---------------------------------------------------------------- pending entries

function xack({ args: [key, name, ...raw], ks }: CommandContext): RespValue {
  const found = ks.read(key, 'stream')?.groups.get(name);
  if (!found) return respInt(0);
  const ids = raw.map((id) => idArg(id));
  if (!ids.some((id) => indexOfId(found.pending, id) !== -1)) return respInt(0);
  const { pending } = ks.modify(key, 'stream')!.groups.get(name)!;
  let acknowledged = 0;
  for (const id of ids) {
    const at = indexOfId(pending, id);
    if (at === -1) continue;
    pending.splice(at, 1);
    acknowledged++;
  }
  return respInt(acknowledged);
}

function pendingSummary({ pending }: ConsumerGroup): RespValue {
  if (pending.length === 0) return respArray([respInt(0), RESP_NULL, RESP_NULL, RESP_NULL_ARRAY]);
  const counts = new Map<string, number>();
  for (const { consumer } of pending) counts.set(consumer, (counts.get(consumer) ?? 0) + 1);
  const consumers = [...counts].sort(([a], [b]) => compareBytes(a, b));
  return respArray([
    respInt(pending.length),
    respId(pending[0].id),
    respId(pending.at(-1)!.id),
    respArray(consumers.map(([name, count]) => respArray([respBulk(name), respBulk(String(count))])))
  ]);
}

function xpending({ args: [key, name, ...filter], ks, now }: CommandContext): RespValue {
  const summary = filter.length === 0;
  if (!summary && (filter.length < 3 || filter.length > 6)) throw syntaxError();
  let minIdle = 0;
  let rest = filter;
  if (filter[0]?.toUpperCase() === 'IDLE') {
    minIdle = intArg(filter[1]);
    if (filter.length < 5) throw syntaxError();
    rest = filter.slice(2);
  }
  const count = summary ? 0 : Math.max(0, intArg(rest[2]));
  const start = summary ? MIN_STREAM_ID : rangeStartArg(rest[0]);
  const end = summary ? MIN_STREAM_ID : rangeEndArg(rest[1]);
  const consumer: string | undefined = rest[3];

  const group = ks.read(key, 'stream')?.groups.get(name);
  if (!group) throw noGroup(key, name);
  if (summary) return pendingSummary(group);
  const matches = group.pending.filter(
    (p) =>
      compareStreamIds(p.id, start) >= 0 &&
      compareStreamIds(p.id, end) <= 0 &&
      (consumer === undefined || p.consumer === consumer) &&
      (minIdle === 0 || now - p.deliveredAt >= minIdle)
  );
  return respArray(
    matches
      .slice(0, count)
      .map((p) =>
        respArray([
          respId(p.id),
          respBulk(p.consumer),
          respInt(Math.max(0, now - p.deliveredAt)),
          respInt(p.deliveries)
        ])
      )
  );
}

// ---------------------------------------------------------------- claiming

interface ClaimOptions {
  force: boolean;
  justId: boolean;
  deliveredAt: number;
  deliveries: number | null;
  lastId: StreamId;
}

function claimOptions(options: string[], now: number): ClaimOptions {
  const out: ClaimOptions = { force: false, justId: false, deliveredAt: now, deliveries: null, lastId: MIN_STREAM_ID };
  const number = (option: string, raw: string) =>
    intArg(raw, new RedisError(`ERR Invalid ${option} option argument for XCLAIM`));
  readOptions(
    options,
    (name, value) => {
      switch (name) {
        case 'FORCE':
          out.force = true;
          return;
        case 'JUSTID':
          out.justId = true;
          return;
        case 'IDLE':
          out.deliveredAt = now - number(name, value());
          return;
        case 'TIME':
          out.deliveredAt = number(name, value());
          return;
        case 'RETRYCOUNT': {
          const n = number(name, value());
          out.deliveries = n >= 0 ? n : null;
          return;
        }
        case 'LASTID':
          out.lastId = idArg(value());
          return;
        default:
          return false;
      }
    },
    (raw) => new RedisError(`ERR Unrecognized XCLAIM option '${raw}'`)
  );
  // Clients compute these from their own clock, so nonsense is corrected instead of refused.
  if (out.deliveredAt < 0 || out.deliveredAt > now) out.deliveredAt = now;
  return out;
}

function xclaim({ args, ks, now }: CommandContext): RespValue {
  const [key, name, consumer, rawIdle, ...rest] = args;
  const found = ks.read(key, 'stream');
  const foundGroup = found?.groups.get(name);
  if (!found || !foundGroup) throw noGroup(key, name);
  const minIdle = intArg(rawIdle, new RedisError('ERR Invalid min-idle-time argument for XCLAIM'));
  const firstOption = rest.findIndex((raw) => !parseId(raw));
  const idCount = firstOption === -1 ? rest.length : firstOption;
  const ids = rest.slice(0, idCount).map((raw) => idArg(raw));
  const options = claimOptions(rest.slice(idCount), now);

  const isFresh = (p: PendingEntry) => minIdle > 0 && now - p.deliveredAt < minIdle;
  const changes = ids.some((id) => {
    const pending = foundGroup.pending[indexOfId(foundGroup.pending, id)];
    if (!found.find(id)) return pending !== undefined;
    return pending ? !isFresh(pending) : options.force;
  });
  const movesGroup = compareStreamIds(options.lastId, foundGroup.lastDelivered) > 0;
  if (!changes && !movesGroup) return respArray([]);

  const stream = ks.modify(key, 'stream')!;
  const group = stream.groups.get(name)!;
  if (movesGroup) group.lastDelivered = options.lastId;
  const claimed: RespValue[] = [];
  for (const id of ids) {
    const at = indexOfId(group.pending, id);
    let pending: PendingEntry | undefined = group.pending[at];
    const entry = stream.find(id);
    if (!entry) {
      if (pending) group.pending.splice(at, 1);
      continue;
    }
    if (pending ? isFresh(pending) : !options.force) continue;
    if (!pending) {
      pending = { id, consumer, deliveredAt: now, deliveries: 1 };
      insertById(group.pending, pending);
    }
    group.consumers.set(consumer, { seenAt: now });
    pending.consumer = consumer;
    pending.deliveredAt = options.deliveredAt;
    pending.deliveries = options.deliveries ?? pending.deliveries + (options.justId ? 0 : 1);
    claimed.push(options.justId ? respId(id) : respEntry(entry));
  }
  return respArray(claimed);
}

function autoClaimCount(raw: string): number {
  const error = new RedisError('ERR COUNT must be > 0');
  const n = int64Arg(raw, error);
  if (n < 1n || n > MAX_AUTOCLAIM_COUNT) throw error;
  return Number(n);
}

function xautoclaim({ args, ks, now }: CommandContext): RespValue {
  const [key, name, consumer, rawIdle, rawStart, ...options] = args;
  const minIdle = intArg(rawIdle, new RedisError('ERR Invalid min-idle-time argument for XAUTOCLAIM'));
  const start = rangeStartArg(rawStart);
  let count = 100;
  let justId = false;
  readOptions(options, (option, value) => {
    if (option === 'COUNT') count = autoClaimCount(value());
    else if (option === 'JUSTID') justId = true;
    else return false;
  });
  const stream = ks.read(key, 'stream');
  const found = stream?.groups.get(name);
  if (!stream || !found) throw noGroup(key, name);

  const claimed: StreamId[] = [];
  const deleted: StreamId[] = [];
  let at = lowerBound(found.pending, start);
  for (let attempts = count * AUTOCLAIM_ATTEMPTS; attempts > 0 && at < found.pending.length; attempts--, at++) {
    if (claimed.length + deleted.length === count) break;
    const { id, deliveredAt } = found.pending[at];
    if (!stream.find(id)) deleted.push(id);
    else if (minIdle <= 0 || now - deliveredAt >= minIdle) claimed.push(id);
  }
  const cursor = found.pending[at]?.id ?? MIN_STREAM_ID;

  if (claimed.length + deleted.length > 0) {
    const group = ks.modify(key, 'stream')!.groups.get(name)!;
    for (const id of deleted) group.pending.splice(indexOfId(group.pending, id), 1);
    if (claimed.length > 0) group.consumers.set(consumer, { seenAt: now });
    for (const id of claimed) {
      const pending = group.pending[indexOfId(group.pending, id)];
      pending.consumer = consumer;
      pending.deliveredAt = now;
      if (!justId) pending.deliveries++;
    }
  }
  return respArray([
    respId(cursor),
    respArray(claimed.map((id) => (justId ? respId(id) : respEntry(stream.find(id)!)))),
    respArray(deleted.map(respId))
  ]);
}

export const streamGroupCommands: DataCommand[] = [
  {
    name: 'XGROUP',
    arity: -2,
    // Redis lists these per subcommand. The engine needs them here to lock the key for writing.
    flags: ['write'],
    keys: { first: 2, last: 2, step: 1 },
    home: 'stream',
    run: (ctx) => runSubcommand('XGROUP', XGROUP, ctx)
  },
  { name: 'XACK', arity: -4, flags: ['write', 'fast'], keys: ONE_KEY, home: 'stream', run: xack },
  { name: 'XPENDING', arity: -3, flags: ['readonly'], keys: ONE_KEY, home: 'stream', run: xpending },
  { name: 'XCLAIM', arity: -6, flags: ['write', 'fast'], keys: ONE_KEY, home: 'stream', run: xclaim },
  { name: 'XAUTOCLAIM', arity: -6, flags: ['write', 'fast'], keys: ONE_KEY, home: 'stream', run: xautoclaim }
];
