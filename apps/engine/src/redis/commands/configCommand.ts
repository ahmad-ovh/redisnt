import { RESP_OK, respBulk, respMap, type RespValue } from '../../resp/codec.js';
import { RedisError, syntaxError } from '../errors.js';
import { globMatcher } from '../glob.js';
import { inInt64, parseInt64 } from '../numbers.js';
import type { CommandContext } from './spec.js';
import { dispatch } from './subcommands.js';

/** Turns a setting into its canonical form, or throws a message that says what is wrong with it. */
type Setting = (raw: string) => string;

const INT32_MAX = 2n ** 31n - 1n;
const INT64_MAX = 2n ** 63n - 1n;
const MEMORY_UNITS: Record<string, bigint> = {
  '': 1n,
  b: 1n,
  k: 1000n,
  kb: 1024n,
  m: 1000n ** 2n,
  mb: 1024n ** 2n,
  g: 1000n ** 3n,
  gb: 1024n ** 3n
};
const EVICTION_POLICIES = [
  'volatile-lru',
  'volatile-lfu',
  'volatile-random',
  'volatile-ttl',
  'allkeys-lru',
  'allkeys-lfu',
  'allkeys-random',
  'noeviction'
];

function inRange(n: bigint, min: bigint, max: bigint): string {
  if (n < min || n > max) throw new RedisError(`argument must be between ${min} and ${max} inclusive`);
  return String(n);
}

const integer =
  (min = 0n, max = INT64_MAX): Setting =>
  (raw) => {
    const n = parseInt64(raw);
    if (n === null) throw new RedisError("argument couldn't be parsed into an integer");
    return inRange(n, min, max);
  };

const memory =
  (min = 0n): Setting =>
  (raw) => {
    const [, digits, unit] = /^(\d+)([a-z]*)$/i.exec(raw) ?? [];
    const factor = unit === undefined ? undefined : MEMORY_UNITS[unit.toLowerCase()];
    if (factor === undefined || !inInt64(BigInt(digits) * factor)) throw new RedisError('argument must be a memory value');
    return inRange(BigInt(digits) * factor, min, INT64_MAX);
  };

const oneOf =
  (choices: string[], message: string): Setting =>
  (raw) => {
    const value = raw.toLowerCase();
    if (!choices.includes(value)) throw new RedisError(message);
    return value;
  };

const save: Setting = (raw) => {
  if (raw !== '' && !/^\s*[1-9]\d*\s+\d+(\s+[1-9]\d*\s+\d+)*\s*$/.test(raw)) throw new RedisError('Invalid save parameters');
  return raw.trim().replace(/\s+/g, ' ');
};

const SETTINGS: Record<string, Setting> = {
  appendonly: oneOf(['yes', 'no'], "argument must be 'yes' or 'no'"),
  'busy-reply-threshold': integer(),
  'hash-max-listpack-entries': integer(),
  'hash-max-listpack-value': memory(),
  // Lists lie in chests uncompressed whatever this says, which no reply reveals.
  'list-compress-depth': integer(0n, INT32_MAX),
  'list-max-listpack-size': integer(-INT32_MAX - 1n, INT32_MAX),
  maxclients: integer(1n, 2n ** 32n - 1n),
  maxmemory: memory(),
  'maxmemory-policy': oneOf(EVICTION_POLICIES, `argument(s) must be one of the following: ${EVICTION_POLICIES.join(', ')}`),
  'proto-max-bulk-len': memory(1024n * 1024n),
  save,
  'set-max-intset-entries': integer(),
  'stream-node-max-bytes': memory(),
  'stream-node-max-entries': integer(),
  timeout: integer(0n, INT32_MAX),
  'zset-max-listpack-entries': integer(),
  'zset-max-listpack-value': memory()
};

/** Old names Redis still accepts for the same setting. */
const ALIASES: Array<[name: string, alias: string]> = [
  ['busy-reply-threshold', 'lua-time-limit'],
  ['hash-max-listpack-entries', 'hash-max-ziplist-entries'],
  ['hash-max-listpack-value', 'hash-max-ziplist-value'],
  ['list-max-listpack-size', 'list-max-ziplist-size'],
  ['zset-max-listpack-entries', 'zset-max-ziplist-entries'],
  ['zset-max-listpack-value', 'zset-max-ziplist-value']
];
const canonicalName = (name: string): string => ALIASES.find(([, alias]) => alias === name)?.[0] ?? name;
const allNames = (name: string): string[] => [name, ...ALIASES.filter(([own]) => own === name).map(([, alias]) => alias)];

function getConfig({ args, server }: CommandContext): RespValue {
  const patterns = args.slice(1).map((pattern) => globMatcher(pattern.toLowerCase()));
  const found = [...server.config].filter(([name]) => patterns.some((matches) => matches(name)));
  return respMap(found.map(([name, value]) => [respBulk(name), respBulk(value)]));
}

function setConfig(ctx: CommandContext): RespValue {
  const { args, server } = ctx;
  const pairs = args.slice(1);
  if (pairs.length % 2 !== 0) throw syntaxError();
  const changes = new Map<string, string>();
  const names = pairs.filter((_, i) => i % 2 === 0);
  const unknown = names.find((name) => !server.config.has(name.toLowerCase()));
  if (unknown !== undefined) {
    throw new RedisError(`ERR Unknown option or number of arguments for CONFIG SET - '${unknown}'`);
  }
  names.forEach((given, i) => {
    const name = canonicalName(given.toLowerCase());
    const fail = (reason: string) =>
      new RedisError(`ERR CONFIG SET failed (possibly related to argument '${given}') - ${reason}`);
    if (changes.has(name)) throw fail('duplicate parameter');
    const setting = SETTINGS[name];
    if (!setting) throw fail("can't set immutable config");
    try {
      changes.set(name, setting(pairs[i * 2 + 1]));
    } catch (err) {
      throw err instanceof RedisError ? fail(err.message) : err;
    }
  });
  ctx.afterCommit(() => {
    for (const [name, value] of changes) for (const each of allNames(name)) server.config.set(each, value);
  });
  return RESP_OK;
}

export const config = dispatch('CONFIG', {
  GET: { arity: -3, run: getConfig },
  SET: { arity: -4, run: setConfig },
  RESETSTAT: {
    arity: 2,
    run: (ctx) => {
      ctx.afterCommit(() => Object.assign(ctx.server.stats, { commands: 0, expired: 0, hits: 0, misses: 0 }));
      return RESP_OK;
    }
  },
  REWRITE: {
    arity: 2,
    run: () => {
      throw new RedisError('ERR The server is running without a config file');
    }
  }
});
