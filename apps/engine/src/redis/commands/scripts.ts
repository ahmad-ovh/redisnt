import { RESP_OK, respArray, respBulk, respError, respInt, type RespValue } from '../../resp/codec.js';
import { arityMatches } from '../engine.js';
import { notInteger, RedisError } from '../errors.js';
import { int64Arg } from '../numbers.js';
import type { Script } from '../scripting.js';
import { DATA_COMMANDS } from './index.js';
import { CONNECTION_COMMANDS } from './connection.js';
import { numKeys, type CommandContext, type CommandFlag, type DataCommand } from './spec.js';
import { dispatch } from './subcommands.js';

const noScript = () => new RedisError('NOSCRIPT No matching script. Please use EVAL.');

const isCommand = (name: string): boolean =>
  DATA_COMMANDS.has(name.toUpperCase()) || CONNECTION_COMMANDS.has(name.toUpperCase());

function runScript(ctx: CommandContext, readOnlyCommand: boolean, find: (ctx: CommandContext) => Script): RespValue {
  const [, rawCount, ...rest] = ctx.args;
  const count = int64Arg(rawCount, notInteger());
  if (count > BigInt(rest.length)) throw new RedisError("ERR Number of keys can't be greater than number of args");
  if (count < 0n) throw new RedisError("ERR Number of keys can't be negative");
  const script = find(ctx);
  const readOnly = readOnlyCommand || (script.flags?.has('no-writes') ?? false);
  if (readOnlyCommand && script.flags && !script.flags.has('no-writes')) {
    throw new RedisError('ERR Can not execute a script with write flag using *_ro command.');
  }

  return ctx.server.scriptRunner.run(script, {
    keys: rest.slice(0, Number(count)),
    args: rest.slice(Number(count)),
    isCommand,
    call: (argv, protocol) => {
      const command = DATA_COMMANDS.get(argv[0].toUpperCase());
      if (!command) {
        return respError(
          isCommand(argv[0])
            ? 'ERR This Redis command is not allowed from script'
            : 'ERR Unknown Redis command called from script'
        );
      }
      if (!arityMatches(command.arity, argv.length)) {
        return respError('ERR Wrong number of args calling Redis command from script');
      }
      if (command.flags.includes('noscript')) return respError('ERR This Redis command is not allowed from script');
      const writes = command.flags.includes('write');
      if (readOnly && (writes || command.name === 'PUBLISH' || command.name === 'PFCOUNT')) {
        return respError('ERR Write commands are not allowed from read-only scripts.');
      }
      if (writes) script.hasWritten = true;
      return ctx.call(command, argv, protocol);
    }
  });
}

const fromSource = ({ args, server }: CommandContext): Script => server.scripts.load(args[0]);

const fromCache = ({ args, server }: CommandContext): Script => {
  const script = server.scripts.get(args[0]);
  if (!script) throw noScript();
  return script;
};

function script(name: string, find: (ctx: CommandContext) => Script, readOnly: boolean): DataCommand {
  const flags: CommandFlag[] = ['noscript', 'stale', 'movablekeys', ...(readOnly ? (['readonly'] as const) : [])];
  return {
    name,
    arity: -3,
    flags,
    keys: numKeys(2),
    lockMode: (argv, server) => {
      const known = server.scripts.get(argv[1]) ?? server.scripts.bySource(argv[1]);
      return !readOnly && known?.hasWritten ? 'exclusive' : 'shared';
    },
    run: (ctx) => {
      if (find === fromCache && ctx.args[0].length !== 40) throw noScript();
      return runScript(ctx, readOnly, find);
    }
  };
}

const scriptCommand = dispatch('SCRIPT', {
  LOAD: { arity: 3, run: ({ args, server }) => respBulk(server.scripts.load(args[1]).sha) },
  EXISTS: {
    arity: -3,
    run: ({ args, server }) => respArray(args.slice(1).map((sha) => respInt(server.scripts.get(sha) ? 1 : 0)))
  },
  FLUSH: {
    arity: -2,
    run: ({ args, server }) => {
      const mode = args[1]?.toUpperCase();
      if (args.length > 2 || (mode !== undefined && mode !== 'SYNC' && mode !== 'ASYNC')) {
        throw new RedisError('ERR SCRIPT FLUSH only support SYNC|ASYNC option');
      }
      server.scripts.flush();
      return RESP_OK;
    }
  },
  KILL: {
    arity: 2,
    run: () => {
      throw new RedisError('NOTBUSY No scripts in execution right now.');
    }
  }
});

/** Function libraries are not supported. Test tools and clients still expect to be able to clear them. */
const functionCommand = dispatch('FUNCTION', {
  LIST: { arity: -2, run: () => respArray([]) },
  FLUSH: {
    arity: -2,
    run: ({ args }) => {
      const mode = args[1]?.toUpperCase();
      if (args.length > 2 || (mode !== undefined && mode !== 'SYNC' && mode !== 'ASYNC')) {
        throw new RedisError('ERR FUNCTION FLUSH only supports SYNC|ASYNC option');
      }
      return RESP_OK;
    }
  }
});

export const scriptCommands: DataCommand[] = [
  script('EVAL', fromSource, false),
  script('EVAL_RO', fromSource, true),
  script('EVALSHA', fromCache, false),
  script('EVALSHA_RO', fromCache, true),
  { name: 'SCRIPT', arity: -2, flags: ['noscript'], run: scriptCommand },
  { name: 'FUNCTION', arity: -2, flags: ['noscript'], run: functionCommand }
];
