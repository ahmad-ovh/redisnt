import { respArray, respSimple, type RespValue } from '../../resp/codec.js';
import { RedisError } from '../errors.js';
import { COMMAND_HELP } from './commandCatalog.js';
import { arityMatches } from '../engine.js';
import type { CommandContext, DataCommand } from './spec.js';

export interface Subcommand {
  /** Counted like a command's arity, with both the command and the subcommand name. */
  arity: number;
  run: (ctx: CommandContext) => RespValue;
}

/** Builds the `run` of a command such as CONFIG, whose first argument selects what it does. */
export function dispatch(command: string, subcommands: Record<string, Subcommand>): DataCommand['run'] {
  const table = new Map(Object.entries(subcommands));
  table.set('HELP', { arity: 2, run: () => respArray((COMMAND_HELP[command] ?? []).map(respSimple)) });
  const find = (argv: string[]): Subcommand => {
    const name = argv[1];
    const subcommand = table.get(name.toUpperCase());
    if (!subcommand) {
      throw new RedisError(`ERR unknown subcommand '${name.slice(0, 128)}'. Try ${command} HELP.`);
    }
    if (!arityMatches(subcommand.arity, argv.length)) {
      throw new RedisError(`ERR wrong number of arguments for '${command.toLowerCase()}|${name.toLowerCase()}' command`);
    }
    return subcommand;
  };
  return Object.assign((ctx: CommandContext) => find(ctx.argv).run(ctx), { check: (argv: string[]) => void find(argv) });
}
