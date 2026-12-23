import { memoryUsage } from './processStats.js';
import {
  arrayTable,
  compile,
  createState,
  formatNumber,
  HostAbort,
  LuaError,
  LuaTable,
  parseNumber,
  recordTable,
  type Chunk,
  type HostCallback,
  type LuaState,
  type LuaValue
} from '../lua/index.js';
import {
  RESP_NULL,
  respArray,
  respBulk,
  respDouble,
  respError,
  respInt,
  respMap,
  respSimple,
  type RespValue,
  type RespVersion
} from '../resp/codec.js';
import { RedisError } from './errors.js';
import { formatDouble, inInt64 } from './numbers.js';
import { sha1hex } from './sha1.js';

/** Redis lets a slow script run on and refuses other clients meanwhile. Here it is stopped and undone. */
/** Scripts hold up everyone, but never wait for a chest: those are read before the script runs. */
const MAX_RUN_MS = 1_000;
const MAX_HEAP_GROWTH = 512 * 1024 * 1024;
const MAX_REPLY_DEPTH = 1_000;

const SCRIPT_FLAGS = new Set(['no-writes', 'allow-oom', 'allow-stale', 'no-cluster', 'allow-cross-slot-keys']);

export interface Script {
  sha: string;
  chunk: Chunk;
  /** Null for a script without a `#!lua` line, which may do anything. */
  flags: ReadonlySet<string> | null;
  /** Learned from earlier runs, so that later ones ask for write locks right away. */
  hasWritten: boolean;
}

/** Runs one Redis command for a script and returns its reply. */
export type ScriptCall = (argv: string[], protocol: RespVersion) => RespValue;

export interface ScriptRun {
  keys: string[];
  args: string[];
  call: ScriptCall;
  isCommand: (name: string) => boolean;
}

/** Scripts by SHA1, for EVALSHA. Like real Redis, the cache does not survive a restart. */
export class ScriptCache {
  private readonly scripts = new Map<string, Script>();

  get(sha: string): Script | undefined {
    return this.scripts.get(sha.toLowerCase());
  }

  load(source: string): Script {
    const sha = sha1hex(source);
    const known = this.scripts.get(sha);
    if (known) return known;
    const { flags, body } = readShebang(source);
    let chunk: Chunk;
    try {
      chunk = compile(body, '@user_script');
    } catch (err) {
      if (!(err instanceof LuaError)) throw err;
      throw new RedisError(`ERR Error compiling script (new function): ${err.message}`);
    }
    const script: Script = { sha, chunk, flags, hasWritten: false };
    this.scripts.set(sha, script);
    return script;
  }

  /** Looks a script up by its text, without compiling or keeping it. */
  bySource(source: string): Script | undefined {
    return this.scripts.get(sha1hex(source));
  }

  flush(): void {
    this.scripts.clear();
  }
}

/** Splits off a first line such as `#!lua flags=no-writes`. Its line feed stays, to keep line numbers right. */
function readShebang(source: string): { flags: Set<string> | null; body: string } {
  if (!source.startsWith('#!')) return { flags: null, body: source };
  const end = source.indexOf('\n');
  if (end === -1) throw new RedisError('ERR Invalid script shebang');
  const [engine, ...options] = source.slice(0, end).split(/\s+/).filter(Boolean);
  if (engine !== '#!lua') throw new RedisError(`ERR Unexpected engine in script shebang: ${engine}`);
  const flags = new Set<string>();
  for (const option of options) {
    if (!option.startsWith('flags=')) throw new RedisError(`ERR Unknown lua shebang option: ${option}`);
    for (const flag of option.slice('flags='.length).split(',').filter(Boolean)) {
      if (!SCRIPT_FLAGS.has(flag)) throw new RedisError(`ERR Unexpected flag in script shebang: ${flag}`);
      flags.add(flag);
    }
  }
  return { flags, body: source.slice(end) };
}

/**
 * The Lua world scripts run in. One is enough: scripts run to the end without giving way, and
 * they cannot change globals, so nothing leaks from one run into the next.
 */
export class ScriptRunner {
  private readonly state: LuaState;
  private current: ScriptRun | null = null;
  private protocol: RespVersion = 2;
  private deadline = 0;
  private maxHeap = 0;

  constructor() {
    this.state = createState({
      globals: { redis: this.redisTable() },
      onInterrupt: () => {
        if (Date.now() > this.deadline) throw new ScriptTimeout();
        if (memoryUsage().heapUsed > this.maxHeap) throw new ScriptTooBig();
      }
    });
  }

  run(script: Script, run: ScriptRun): RespValue {
    this.current = run;
    this.protocol = 2;
    this.deadline = Date.now() + MAX_RUN_MS;
    this.maxHeap = memoryUsage().heapUsed + MAX_HEAP_GROWTH;
    this.state.resetRandom();
    this.state.setGlobal('KEYS', arrayTable(run.keys));
    this.state.setGlobal('ARGV', arrayTable(run.args));
    try {
      const [result] = this.state.call(script.chunk);
      return toReply(result, this.protocol, this.state);
    } catch (err) {
      if (err instanceof LuaError) return respError(describeFailure(err, script.sha));
      throw err;
    } finally {
      this.current = null;
    }
  }

  private redisTable(): LuaTable {
    const invoke = (args: LuaValue[]): LuaValue => {
      if (args.length === 0) throw raise('Please specify at least one argument for this redis lib call');
      const argv = args.map((arg) => {
        if (typeof arg === 'string') return arg;
        if (typeof arg === 'number') return formatDouble(arg);
        throw raise('Lua redis lib command arguments must be strings or integers');
      });
      return toLua(this.current!.call(argv, this.protocol), this.protocol);
    };
    const functions: Record<string, HostCallback> = {
      call: (args) => {
        const reply = invoke(args);
        if (reply instanceof LuaTable && typeof reply.get('err') === 'string') throw new LuaError(reply);
        return [reply];
      },
      pcall: (args) => {
        try {
          return [invoke(args)];
        } catch (err) {
          if (err instanceof LuaError) return [err.value];
          throw err;
        }
      },
      error_reply: ([message, ...rest]) => [
        typeof message === 'string' && rest.length === 0
          ? errorTable(message.replace(/^-/, ''))
          : errorTable('ERR wrong number or type of arguments')
      ],
      status_reply: ([message, ...rest]) => [
        typeof message === 'string' && rest.length === 0
          ? recordTable({ ok: message })
          : errorTable('ERR wrong number or type of arguments')
      ],
      sha1hex: (args) => {
        if (args.length !== 1) throw raise('wrong number of arguments');
        return [sha1hex(asText(args[0]) ?? '')];
      },
      log: (args) => {
        if (args.length < 2) throw raise('redis.log() requires two arguments or more.');
        const level = asNumber(args[0]);
        if (level === undefined) throw raise('First argument must be a number (log level).');
        if (level < 0 || level > 3) throw raise('Invalid debug level.');
        return [];
      },
      setresp: (args) => {
        if (args.length !== 1) throw raise('redis.setresp() requires one argument.');
        const version = Math.trunc(asNumber(args[0]) ?? 0);
        if (version !== 2 && version !== 3) throw raise('RESP version must be 2 or 3.');
        this.protocol = version;
        return [];
      },
      set_repl: (args) => {
        if (args.length !== 1) throw raise('redis.set_repl() requires two arguments.');
        if ((Math.trunc(asNumber(args[0]) ?? 0) & ~3) !== 0) {
          throw raise('Invalid replication flags. Use REPL_AOF, REPL_REPLICA, REPL_ALL or REPL_NONE.');
        }
        return [];
      },
      acl_check_cmd: (args) => {
        const name = asText(args[0]);
        if (name === undefined) throw raise('Please specify at least one argument for this redis lib call');
        if (!this.current!.isCommand(name)) throw raise('Invalid command passed to redis.acl_check_cmd()');
        return [true];
      },
      replicate_commands: () => [true],
      breakpoint: () => [false],
      debug: () => []
    };
    return recordTable({
      ...functions,
      LOG_DEBUG: 0,
      LOG_VERBOSE: 1,
      LOG_NOTICE: 2,
      LOG_WARNING: 3,
      REPL_NONE: 0,
      REPL_AOF: 1,
      REPL_SLAVE: 2,
      REPL_REPLICA: 2,
      REPL_ALL: 3,
      REDIS_VERSION: '7.0.15',
      REDIS_VERSION_NUM: 0x0007000f
    });
  }
}

/** Not a LuaError, so a script cannot catch it with `pcall` and carry on. */
export class ScriptTimeout extends HostAbort {
  constructor() {
    super(`ERR Script ran longer than ${MAX_RUN_MS / 1000} second and was stopped. Nothing it did was kept.`);
  }
}

export class ScriptTooBig extends HostAbort {
  constructor() {
    super('ERR Script used too much memory and was stopped. Nothing it did was kept.');
  }
}

const raise = (message: string): LuaError => new LuaError(errorTable(`ERR ${message}`));

/** Errors are tables with an `err` field. Text without an error code gets the generic one. */
function errorTable(message: string): LuaTable {
  const text = message.replace(/^[\r\n]+|[\r\n]+$/g, '');
  return recordTable({ err: text.includes(' ') ? text : `ERR ${text}` });
}

function describeFailure({ value, line, source }: LuaError, sha: string): string {
  let message: string;
  if (value instanceof LuaTable) {
    message = asText(value.get('err')) ?? '';
  } else {
    message = `ERR ${asText(value) ?? (value === undefined ? 'nil' : String(value))}`;
  }
  return line === undefined ? message : `${message} script: ${sha}, on @${source}:${line}.`;
}

/** `lua_tostring`: numbers count as text, everything else does not. */
function asText(value: LuaValue): string | undefined {
  if (typeof value === 'number') return formatNumber(value);
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: LuaValue): number | undefined {
  if (typeof value === 'number') return value;
  return typeof value === 'string' ? parseNumber(value) ?? undefined : undefined;
}

function toLua(reply: RespValue, protocol: RespVersion): LuaValue {
  const convert = (value: RespValue): LuaValue => toLua(value, protocol);
  const resp3 = protocol === 3;
  switch (reply.kind) {
    case 'simple':
      return recordTable({ ok: reply.value });
    case 'error': {
      const table = errorTable(reply.value);
      table.set('ignore_error_stats_update', true);
      return table;
    }
    case 'integer':
      return Number(reply.value);
    case 'bulk':
      return reply.value ?? (resp3 ? undefined : false);
    case 'array':
      return reply.value ? arrayTable(reply.value.map(convert)) : resp3 ? undefined : false;
    case 'push':
      return arrayTable(reply.value.map(convert));
    case 'map': {
      if (!resp3) return arrayTable(reply.value.flat().map(convert));
      const map = new LuaTable();
      for (const [key, value] of reply.value) map.set(convert(key), convert(value));
      return recordTable({ map });
    }
    case 'set': {
      if (!resp3) return arrayTable(reply.value.map(convert));
      const set = new LuaTable();
      for (const member of reply.value) set.set(convert(member), true);
      return recordTable({ set });
    }
    case 'double':
      return resp3 ? recordTable({ double: reply.value }) : reply.text ?? formatDouble(reply.value);
    case 'boolean':
      return resp3 ? reply.value : Number(reply.value);
    case 'bignum':
      return resp3 ? recordTable({ big_number: reply.value }) : reply.value;
    case 'verbatim':
      return resp3 ? recordTable({ verbatim_string: recordTable({ string: reply.value, format: 'txt' }) }) : reply.value;
  }
}

const oneLine = (text: string): string => text.replace(/[\r\n]/g, ' ');

function toReply(value: LuaValue, protocol: RespVersion, meter: Pick<LuaState, 'spend'>, depth = 0): RespValue {
  meter.spend(1);
  if (depth > MAX_REPLY_DEPTH) return respError('ERR reached lua stack limit');
  const convert = (inner: LuaValue): RespValue => toReply(inner, protocol, meter, depth + 1);
  if (typeof value === 'string') return respBulk(value);
  if (typeof value === 'number') return respInt(toInteger(value));
  if (typeof value === 'boolean') {
    if (protocol === 3) return { kind: 'boolean', value };
    return value ? respInt(1) : RESP_NULL;
  }
  if (!(value instanceof LuaTable)) return RESP_NULL;

  const err = value.get('err');
  if (typeof err === 'string') return respError(err);
  const ok = value.get('ok');
  if (typeof ok === 'string') return respSimple(oneLine(ok));
  const double = value.get('double');
  if (typeof double === 'number') return respDouble(double);
  const bignum = value.get('big_number');
  if (typeof bignum === 'string') return { kind: 'bignum', value: oneLine(bignum) };
  const verbatim = value.get('verbatim_string');
  if (verbatim instanceof LuaTable) {
    const text = verbatim.get('string');
    if (typeof verbatim.get('format') === 'string' && typeof text === 'string') return { kind: 'verbatim', value: text };
  }
  const map = value.get('map');
  if (map instanceof LuaTable) return respMap(Array.from(map.entries(), ([k, v]) => [convert(k), convert(v)]));
  const set = value.get('set');
  if (set instanceof LuaTable) return { kind: 'set', value: Array.from(set.entries(), ([k]) => convert(k)) };

  const items: RespValue[] = [];
  for (let i = 1; ; i++) {
    const item = value.get(i);
    if (item === undefined) return respArray(items);
    items.push(convert(item));
  }
}

/** C's cast to a 64-bit integer. Numbers that do not fit come out as the smallest one. */
function toInteger(n: number): bigint {
  const whole = Number.isFinite(n) ? BigInt(Math.trunc(n)) : null;
  return whole !== null && inInt64(whole) ? whole : -(2n ** 63n);
}
