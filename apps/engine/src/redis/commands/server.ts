import { RESP_OK, RESP_PONG, respArray, respBulk, respBulks, respInt, type RespValue } from '../../resp/codec.js';
import { describeCommands } from './commandCommand.js';
import { config } from './configCommand.js';
import { info } from './info.js';
import { RedisError, wrongArity } from '../errors.js';
import { intArg } from '../numbers.js';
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

function ping({ args, session }: CommandContext): RespValue {
  if (args.length > 1) throw wrongArity('ping');
  if (session.protocol === 2 && session.subscriptions > 0) return respBulks(['pong', args[0] ?? '']);
  return args.length === 1 ? respBulk(args[0]) : RESP_PONG;
}

function select({ args }: CommandContext): RespValue {
  if (intArg(args[0]) !== 0) throw new RedisError('ERR DB index is out of range');
  return RESP_OK;
}

const command = (name: string, arity: number, flags: CommandFlag[], run: DataCommand['run']): DataCommand => ({
  name,
  arity,
  flags,
  run
});

export const serverCommands: DataCommand[] = [
  command('PING', -1, ['fast'], ping),
  command('ECHO', 2, ['fast'], ({ args }) => respBulk(args[0])),
  command('SELECT', 2, ['loading', 'stale', 'fast'], select),
  command('PUBLISH', 3, ['pubsub', 'loading', 'stale', 'fast'], publish),
  command('PUBSUB', -2, [], pubsub),
  command('TIME', 1, ['loading', 'stale', 'fast'], time),
  command('LASTSAVE', 1, ['loading', 'stale', 'fast'], ({ server }) => respInt(Math.floor(server.lastSaveAt / 1000))),
  command('INFO', -1, ['loading', 'stale'], info),
  command('CONFIG', -2, [], config),
  command('COMMAND', -1, ['loading', 'stale'], describeCommands),
  command('ROLE', 1, ['noscript', 'loading', 'stale', 'fast'], () => respArray([respBulk('master'), respInt(0), respArray([])]))
];
