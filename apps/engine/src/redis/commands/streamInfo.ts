import { RESP_NULL, respArray, respBulk, respInt, respMap, type RespValue } from '../../resp/codec.js';
import { compareBytes } from '../bytes.js';
import { RedisError } from '../errors.js';
import { intArg } from '../numbers.js';
import type { ConsumerGroup, PendingEntry, Stream, StreamNode } from '../stream.js';
import type { CommandContext, DataCommand } from './spec.js';
import { badSubcommand, helpReply, noGroupInKey, respEntry, respId, runSubcommand } from './streamArgs.js';

const DEFAULT_COUNT = 10;

const report = (fields: Record<string, RespValue>): RespValue =>
  respMap(Object.entries(fields).map(([name, value]) => [respBulk(name), value]));

/** Redis prints its unsigned counters as signed. */
const respCounter = (n: bigint | null): RespValue => (n === null ? RESP_NULL : respInt(BigInt.asIntN(64, n)));

const byName = <T>(items: ReadonlyMap<string, T>): Array<[string, T]> =>
  [...items].sort(([a], [b]) => compareBytes(a, b));

/** Number of nodes in the radix tree Redis would index these stream nodes with. */
function radixTreeSize(nodes: readonly StreamNode[]): number {
  const hex = (n: bigint) => n.toString(16).padStart(16, '0');
  const size = (keys: string[], from: number): number => {
    if (keys.length === 0 || from === 32) return 1;
    const [first] = keys;
    const last = keys[keys.length - 1];
    let to = from;
    while (to < 32 && first.slice(to, to + 2) === last.slice(to, to + 2)) to += 2;
    if (to > from) return 1 + size(keys, to);
    const bytes = new Set(keys.map((key) => key.slice(from, from + 2)));
    return Array.from(bytes, (byte) => keys.filter((key) => key.startsWith(byte, from))).reduce(
      (sum, branch) => sum + size(branch, from + 2),
      1
    );
  };
  return size(nodes.map(({ id }) => hex(id.ms) + hex(id.seq)), 0);
}

function requireStream({ args, ks }: CommandContext): Stream {
  const stream = ks.read(args[1], 'stream');
  if (!stream) throw new RedisError('ERR no such key');
  return stream;
}

/** Null for the short report, otherwise how many items to show per list (0 for all). */
function fullCount([sub, , ...options]: string[]): number | null {
  if (options.length === 0) return null;
  const [full, count, raw] = options;
  const wellFormed = full.toUpperCase() === 'FULL' && (options.length === 1 || (options.length === 3 && count.toUpperCase() === 'COUNT'));
  if (!wellFormed) throw badSubcommand('XINFO', sub);
  const n = raw === undefined ? DEFAULT_COUNT : intArg(raw);
  return n < 0 ? DEFAULT_COUNT : n;
}

function streamReport(ctx: CommandContext): RespValue {
  const stream = requireStream(ctx);
  const count = fullCount(ctx.args);
  const { entries } = stream;
  const common = {
    length: respInt(entries.length),
    'radix-tree-keys': respInt(stream.nodes.length),
    'radix-tree-nodes': respInt(radixTreeSize(stream.nodes)),
    'last-generated-id': respId(stream.lastId),
    'max-deleted-entry-id': respId(stream.maxDeletedId),
    'entries-added': respCounter(stream.entriesAdded),
    'recorded-first-entry-id': respId(stream.firstId)
  };
  if (count === null) {
    return report({
      ...common,
      groups: respInt(stream.groups.size),
      'first-entry': entries.length > 0 ? respEntry(entries[0]) : RESP_NULL,
      'last-entry': entries.length > 0 ? respEntry(entries[entries.length - 1]) : RESP_NULL
    });
  }
  const most = count || Infinity;
  return report({
    ...common,
    entries: respArray(entries.slice(0, most).map(respEntry)),
    groups: respArray(byName(stream.groups).map(([name, group]) => fullGroupReport(stream, name, group, most)))
  });
}

function fullGroupReport(stream: Stream, name: string, group: ConsumerGroup, most: number): RespValue {
  const delivery = (p: PendingEntry) => [respInt(p.deliveredAt), respInt(p.deliveries)];
  return report({
    name: respBulk(name),
    'last-delivered-id': respId(group.lastDelivered),
    'entries-read': respCounter(group.entriesRead),
    lag: respCounter(stream.lagOf(group)),
    'pel-count': respInt(group.pending.length),
    pending: respArray(
      group.pending.slice(0, most).map((p) => respArray([respId(p.id), respBulk(p.consumer), ...delivery(p)]))
    ),
    consumers: respArray(
      byName(group.consumers).map(([consumer, { seenAt }]) => {
        const mine = group.pending.filter((p) => p.consumer === consumer);
        return report({
          name: respBulk(consumer),
          'seen-time': respInt(seenAt),
          'pel-count': respInt(mine.length),
          pending: respArray(mine.slice(0, most).map((p) => respArray([respId(p.id), ...delivery(p)])))
        });
      })
    )
  });
}

function groupsReport(ctx: CommandContext): RespValue {
  const stream = requireStream(ctx);
  return respArray(
    byName(stream.groups).map(([name, group]) =>
      report({
        name: respBulk(name),
        consumers: respInt(group.consumers.size),
        pending: respInt(group.pending.length),
        'last-delivered-id': respId(group.lastDelivered),
        'entries-read': respCounter(group.entriesRead),
        lag: respCounter(stream.lagOf(group))
      })
    )
  );
}

function consumersReport(ctx: CommandContext): RespValue {
  const group = requireStream(ctx).groups.get(ctx.args[2]);
  if (!group) throw noGroupInKey(ctx.args[1], ctx.args[2]);
  return respArray(
    byName(group.consumers).map(([name, { seenAt }]) =>
      report({
        name: respBulk(name),
        pending: respInt(group.pending.filter((p) => p.consumer === name).length),
        idle: respInt(Math.max(0, ctx.now - seenAt))
      })
    )
  );
}

const XINFO_HELP = [
  'CONSUMERS <key> <groupname>',
  '    Show consumers of <groupname>.',
  'GROUPS <key>',
  '    Show the stream consumer groups.',
  'STREAM <key> [FULL [COUNT <count>]',
  '    Show information about the stream.'
];

const XINFO = {
  STREAM: { arity: -3, run: streamReport },
  GROUPS: { arity: 3, run: groupsReport },
  CONSUMERS: { arity: 4, run: consumersReport },
  HELP: { arity: 2, run: () => helpReply('XINFO', XINFO_HELP) }
};

export const streamInfoCommands: DataCommand[] = [
  {
    name: 'XINFO',
    arity: -2,
    flags: ['readonly'],
    keys: { first: 2, last: 2, step: 1 },
    home: 'stream',
    run: (ctx) => runSubcommand('XINFO', XINFO, ctx)
  }
];
