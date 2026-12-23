import {
  RESP_NULL,
  respArray,
  respBulk,
  respBulks,
  respInt,
  respMap,
  respSimple,
  type RespValue
} from '../../resp/codec.js';
import { arityMatches } from '../engine.js';
import { RedisError, syntaxError } from '../errors.js';
import { globMatcher } from '../glob.js';
import { COMMAND_DOCS, COMMAND_INFO, type CatalogValue } from './commandCatalog.js';
import { CONNECTION_COMMANDS } from './connection.js';
import { DATA_COMMANDS } from './index.js';
import { keysOf, type CommandContext } from './spec.js';
import { dispatch } from './subcommands.js';

const ACL_CATEGORIES_AT = 6;
const SUBCOMMANDS_AT = 9;

const find = (name: string) => DATA_COMMANDS.get(name.toUpperCase()) ?? CONNECTION_COMMANDS.get(name.toUpperCase());
const names = (): string[] => [...DATA_COMMANDS.keys(), ...CONNECTION_COMMANDS.keys()].map((name) => name.toLowerCase());

/** The catalog marks what JSON cannot express: `{ set }` is a set and `{ s }` a simple string. */
function catalogReply(value: CatalogValue): RespValue {
  if (value === null) return respBulk(null);
  if (typeof value === 'number') return respInt(value);
  if (typeof value === 'string') return respBulk(value);
  if (Array.isArray(value)) return respArray(value.map(catalogReply));
  if (typeof value.s === 'string') return respSimple(value.s);
  if (Array.isArray(value.set)) return { kind: 'set', value: value.set.map(catalogReply) };
  return respMap(Object.entries(value).map(([name, v]) => [respBulk(name), catalogReply(v)]));
}

/** Commands without subcommands have an empty set in this place instead of a list. */
function subcommandsOf(entry: CatalogValue[] | undefined): CatalogValue[][] {
  const list = entry?.[SUBCOMMANDS_AT];
  return Array.isArray(list) ? (list as CatalogValue[][]) : [];
}

/** `config|get` is found inside the entry of `config`. */
function catalogEntry(name: string): CatalogValue[] | undefined {
  const [parent, child] = name.toLowerCase().split('|');
  const entry = find(parent) && COMMAND_INFO[parent];
  if (!entry || child === undefined) return entry;
  return subcommandsOf(entry).find((sub) => sub[0] === name.toLowerCase());
}

const infoReply = (name: string): RespValue => {
  const entry = catalogEntry(name);
  return entry ? catalogReply(entry) : RESP_NULL;
};

function list({ args }: CommandContext): RespValue {
  const all = names().flatMap((name) => [name, ...subcommandsOf(COMMAND_INFO[name]).map((sub) => String(sub[0]))]);
  if (args.length === 1) return respBulks(all);
  const [, filterBy, kind, value] = args;
  if (args.length !== 4 || filterBy.toUpperCase() !== 'FILTERBY') throw syntaxError();
  switch (kind.toUpperCase()) {
    case 'PATTERN':
      return respBulks(all.filter(globMatcher(value.toLowerCase())));
    case 'ACLCAT': {
      const category = `"@${value.toLowerCase()}"`;
      return respBulks(all.filter((name) => JSON.stringify(catalogEntry(name)?.[ACL_CATEGORIES_AT] ?? null).includes(category)));
    }
    case 'MODULE':
      return respArray([]);
    default:
      throw syntaxError();
  }
}

function getKeys({ args }: CommandContext): RespValue {
  const argv = args.slice(1);
  const command = find(argv[0]);
  if (!command) throw new RedisError('ERR Invalid command specified');
  if (!command.keys) throw new RedisError('ERR The command has no key arguments');
  if (!arityMatches(command.arity, argv.length)) {
    throw new RedisError('ERR Invalid number of arguments specified for command');
  }
  return respBulks(keysOf(command, argv));
}

function docs({ args }: CommandContext): RespValue {
  const wanted = args.length > 1 ? args.slice(1).map((name) => name.toLowerCase()) : names();
  return respMap(
    wanted.flatMap((name): Array<[RespValue, RespValue]> => {
      const entry = find(name) && COMMAND_DOCS[name];
      return entry ? [[respBulk(name), catalogReply(entry)]] : [];
    })
  );
}

const withSubcommand = dispatch('COMMAND', {
  COUNT: { arity: 2, run: () => respInt(names().length) },
  LIST: { arity: -2, run: list },
  INFO: { arity: -2, run: ({ args }) => respArray((args.length > 1 ? args.slice(1) : names()).map(infoReply)) },
  DOCS: { arity: -2, run: docs },
  GETKEYS: { arity: -4, run: getKeys }
});

export const describeCommands = (ctx: CommandContext): RespValue =>
  ctx.args.length === 0 ? respArray(names().map(infoReply)) : withSubcommand(ctx);
