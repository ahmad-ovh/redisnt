import { respArray, respBulk, respBulks, respInt, type RespValue } from '../../resp/codec.js';
import { describeCommands } from './commandCommand.js';
import { config } from './configCommand.js';
import { info } from './info.js';
import type { CommandContext, CommandFlag, DataCommand } from './spec.js';
import { dispatch } from './subcommands.js';

function publish(ctx: CommandContext): RespValue {
  const [channel, message] = ctx.args;
  const { pubsub } = ctx.server;
  ctx.afterCommit(() => pubsub.publish(channel, message));
  return respInt(pubsub.receivers(channel));
}

/** Sharded channels only exist in a cluster, so here they never have subscribers. */
const pubsub = dispatch('PUBSUB', {
  CHANNELS: { arity: -2, run: ({ args, server }) => respBulks(server.pubsub.channels(args[1])) },
  NUMPAT: { arity: 2, run: ({ server }) => respInt(server.pubsub.patternCount()) },
  NUMSUB: {
    arity: -2,
    run: ({ args, server }) =>
      respArray(args.slice(1).flatMap((name) => [respBulk(name), respInt(server.pubsub.channelSubscribers(name))]))
  },
  SHARDCHANNELS: { arity: -2, run: () => respArray([]) },
  SHARDNUMSUB: { arity: -2, run: ({ args }) => respArray(args.slice(1).flatMap((name) => [respBulk(name), respInt(0)])) }
});

function time({ now }: CommandContext): RespValue {
  return respBulks([String(Math.floor(now / 1000)), String((now % 1000) * 1000)]);
}

const command = (name: string, arity: number, flags: CommandFlag[], run: DataCommand['run']): DataCommand => ({
  name,
  arity,
  flags,
  run
});

export const serverCommands: DataCommand[] = [
  command('PUBLISH', 3, ['pubsub', 'loading', 'stale', 'fast'], publish),
  command('PUBSUB', -2, [], pubsub),
  command('TIME', 1, ['loading', 'stale', 'fast'], time),
  command('LASTSAVE', 1, ['loading', 'stale', 'fast'], ({ server }) => respInt(Math.floor(server.lastSaveAt / 1000))),
  command('INFO', -1, ['loading', 'stale'], info),
  command('CONFIG', -2, [], config),
  command('COMMAND', -1, ['loading', 'stale'], describeCommands),
  command('ROLE', 1, ['noscript', 'loading', 'stale', 'fast'], () => respArray([respBulk('master'), respInt(0), respArray([])]))
];
