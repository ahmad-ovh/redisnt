import {
  RESP_OK,
  respArray,
  respBulk,
  respInt,
  respMap,
  respSimple,
  respVerbatim,
  type RespValue
} from '../../resp/codec.js';
import type { RedisEngine } from '../engine.js';
import { RedisError, syntaxError } from '../errors.js';
import { int64Arg, intArg } from '../numbers.js';
import { subscriptionReply } from '../pubsub.js';
import type { Session } from '../session.js';
import type { TransactionTrace } from '../transaction.js';
import type { CommandFlag, KeySpec } from './spec.js';

export const REDIS_VERSION = '7.0.15';

export interface ConnectionContext {
  argv: string[];
  args: string[];
  session: Session;
  engine: RedisEngine;
  trace: TransactionTrace;
}

/** A command about the connection or the server. It never touches a chest and may be async. */
export interface ConnectionCommand {
  name: string;
  arity: number;
  flags: CommandFlag[];
  keys?: KeySpec;
  /** Null when the replies were already pushed one by one, as SUBSCRIBE does. */
  run: (ctx: ConnectionContext) => RespValue | null | Promise<RespValue | null>;
}

const handledByEngine = (): never => {
  throw new Error('handled in RedisEngine.route');
};

function hello({ args, session }: ConnectionContext): RespValue {
  let { protocol, name } = session;
  let i = 0;
  if (args.length > 0) {
    const version = int64Arg(args[i++], new RedisError('ERR Protocol version is not an integer or out of range'));
    if (version !== 2n && version !== 3n) throw new RedisError('NOPROTO unsupported protocol version');
    protocol = version === 3n ? 3 : 2;
  }
  while (i < args.length) {
    const option = args[i].toUpperCase();
    if (option === 'AUTH' && i + 2 < args.length) {
      checkPassword(args[i + 1]);
      i += 3;
    } else if (option === 'SETNAME' && i + 1 < args.length) {
      name = validName(args[i + 1]);
      i += 2;
    } else {
      throw new RedisError(`ERR Syntax error in HELLO option '${args[i]}'`);
    }
  }
  session.protocol = protocol;
  session.name = name;
  return respMap([
    [respBulk('server'), respBulk('redis')],
    [respBulk('version'), respBulk(REDIS_VERSION)],
    [respBulk('proto'), respInt(protocol)],
    [respBulk('id'), respInt(session.id)],
    [respBulk('mode'), respBulk('standalone')],
    [respBulk('role'), respBulk('master')],
    [respBulk('modules'), respArray([])]
  ]);
}

/** There are no users and no password. Like Redis without one, only `default` may log in. */
function checkPassword(user: string): void {
  if (user !== 'default') throw new RedisError('WRONGPASS invalid username-password pair or user is disabled.');
}

function validName(name: string): string {
  if (/[^!-~]/.test(name)) {
    throw new RedisError('ERR Client names cannot contain spaces, newlines or special characters.');
  }
  return name;
}

function describeClient(s: Session): string {
  const now = Date.now();
  const seconds = (since: number) => Math.floor((now - since) / 1000);
  const flags = `${s.subscriptions > 0 ? 'P' : ''}${s.queue ? 'x' : ''}${s.interruptBlock ? 'b' : ''}${s.monitoring ? 'O' : ''}`;
  return [
    `id=${s.id}`,
    `addr=${s.address}`,
    `laddr=127.0.0.1:6379`,
    `fd=8`,
    `name=${s.name}`,
    `age=${seconds(s.connectedAt)}`,
    `idle=${seconds(s.lastActiveAt)}`,
    `flags=${flags || 'N'}`,
    `db=0`,
    `sub=${s.channels.size}`,
    `psub=${s.patterns.size}`,
    `ssub=0`,
    `multi=${s.queue ? s.queue.length : -1}`,
    `cmd=${s.lastCommand}`,
    `user=default`,
    `resp=${s.protocol}`
  ].join(' ');
}

function client(ctx: ConnectionContext): RespValue | null {
  const { args, session, engine } = ctx;
  const sub = args[0].toUpperCase();
  const arity = (ok: boolean) => {
    if (!ok) throw new RedisError(`ERR wrong number of arguments for 'client|${sub.toLowerCase()}' command`);
  };
  switch (sub) {
    case 'ID':
      return respInt(session.id);
    case 'GETNAME':
      return respBulk(session.name || null);
    case 'SETNAME':
      arity(args.length === 2);
      session.name = validName(args[1]);
      return RESP_OK;
    case 'SETINFO': {
      // Newer than 7.0, but current client libraries send it on every connect.
      arity(args.length === 3);
      const field = args[1].toUpperCase();
      if (field === 'LIB-NAME') session.libName = args[2];
      else if (field === 'LIB-VER') session.libVersion = args[2];
      else throw new RedisError(`ERR Unrecognized option '${args[1]}'`);
      return RESP_OK;
    }
    case 'INFO':
      return respVerbatim(`${describeClient(session)}\n`);
    case 'LIST':
      return respVerbatim(listed(args.slice(1), engine).map((s) => `${describeClient(s)}\n`).join(''));
    case 'REPLY': {
      arity(args.length === 2);
      const mode = args[1].toUpperCase();
      if (mode === 'ON') session.replyMode = 'on';
      else if (mode === 'OFF') session.replyMode = 'off';
      else if (mode === 'SKIP') {
        if (session.replyMode !== 'off') session.replyMode = 'skip-next';
      } else throw syntaxError();
      return mode === 'ON' ? RESP_OK : null;
    }
    case 'KILL':
      return killClients(ctx);
    case 'UNBLOCK': {
      arity(args.length === 2 || args.length === 3);
      const reason = (args[2] ?? 'TIMEOUT').toUpperCase();
      if (reason !== 'TIMEOUT' && reason !== 'ERROR') {
        throw new RedisError('ERR CLIENT UNBLOCK reason should be TIMEOUT or ERROR');
      }
      const id = int64Arg(args[1]);
      const target = [...engine.sessions].find((s) => BigInt(s.id) === id);
      if (!target?.interruptBlock) return respInt(0);
      target.interruptBlock(reason === 'ERROR' ? 'error' : 'timeout');
      return respInt(1);
    }
    case 'NO-EVICT':
      // Nothing is ever evicted here, whichever way this is set.
      arity(args.length === 2);
      if (!/^(on|off)$/i.test(args[1])) throw syntaxError();
      return RESP_OK;
    case 'GETREDIR':
      return respInt(-1);
    default:
      throw unknownSubcommand('CLIENT', args[0]);
  }
}

const CLIENT_TYPES = ['normal', 'pubsub', 'master', 'replica', 'slave'];

function clientType(raw: string): (s: Session) => boolean {
  const type = raw.toLowerCase();
  if (!CLIENT_TYPES.includes(type)) throw new RedisError(`ERR Unknown client type '${raw}'`);
  return (s) => (s.subscriptions > 0 ? 'pubsub' : 'normal') === type;
}

/** `CLIENT LIST`, optionally with `TYPE type` or `ID id [id ...]`. */
function listed([option, ...values]: string[], engine: RedisEngine): Session[] {
  const all = [...engine.sessions];
  if (option === undefined) return all;
  if (option.toUpperCase() === 'TYPE' && values.length === 1) return all.filter(clientType(values[0]));
  if (option.toUpperCase() !== 'ID' || values.length === 0) throw syntaxError();
  const ids = values.map((raw) => {
    const id = int64Arg(raw, new RedisError('ERR Invalid client ID'));
    if (id < 1n) throw new RedisError('ERR Invalid client ID');
    return id;
  });
  return all.filter((s) => ids.includes(BigInt(s.id)));
}

function killClients({ args, session, engine }: ConnectionContext): RespValue {
  const close = (s: Session) => {
    s.closeAfterReply = true;
    if (s !== session) engine.closeSession(s);
  };
  if (args.length === 2) {
    const target = [...engine.sessions].find((s) => s.address === args[1]);
    if (!target) throw new RedisError('ERR No such client');
    close(target);
    return RESP_OK;
  }
  if (args.length < 3 || args.length % 2 === 0) throw syntaxError();
  let targets = [...engine.sessions];
  let skipMe = true;
  for (let i = 1; i < args.length; i += 2) {
    const value = args[i + 1];
    switch (args[i].toUpperCase()) {
      case 'ID': {
        const id = int64Arg(value, new RedisError('ERR client-id should be greater than 0'));
        targets = targets.filter((s) => BigInt(s.id) === id);
        break;
      }
      case 'ADDR':
        targets = targets.filter((s) => s.address === value);
        break;
      case 'TYPE':
        targets = targets.filter(clientType(value));
        break;
      case 'SKIPME': {
        const answer = value.toLowerCase();
        if (answer !== 'yes' && answer !== 'no') throw syntaxError();
        skipMe = answer === 'yes';
        break;
      }
      case 'USER':
      case 'LADDR':
        break;
      default:
        throw syntaxError();
    }
  }
  const doomed = targets.filter((s) => !skipMe || s !== session);
  doomed.forEach(close);
  return respInt(doomed.length);
}

export function unknownSubcommand(command: string, sub: string): RedisError {
  return new RedisError(`ERR unknown subcommand '${sub.slice(0, 128)}'. Try ${command} HELP.`);
}

function subscribe(kind: 'channels' | 'patterns', verb: string) {
  return ({ args, session, engine }: ConnectionContext): null => {
    for (const name of args) {
      engine.pubsub.subscribe(session, kind, name);
      session.push(subscriptionReply(verb, name, session.subscriptions));
    }
    return null;
  };
}

function unsubscribe(kind: 'channels' | 'patterns', verb: string) {
  return ({ args, session, engine }: ConnectionContext): null => {
    const names = args.length > 0 ? args : [...session[kind]];
    for (const name of names) {
      engine.pubsub.unsubscribe(session, kind, name);
      session.push(subscriptionReply(verb, name, session.subscriptions));
    }
    if (names.length === 0) session.push(subscriptionReply(verb, null, session.subscriptions));
    return null;
  };
}

const commands: ConnectionCommand[] = [
  { name: 'MULTI', arity: 1, flags: ['noscript', 'loading', 'stale', 'fast'], run: handledByEngine },
  { name: 'EXEC', arity: 1, flags: ['noscript', 'loading', 'stale'], run: handledByEngine },
  { name: 'DISCARD', arity: 1, flags: ['noscript', 'loading', 'stale', 'fast'], run: handledByEngine },
  {
    name: 'WATCH',
    arity: -2,
    flags: ['noscript', 'loading', 'stale', 'fast'],
    keys: { first: 1, last: -1, step: 1 },
    run: handledByEngine
  },
  // Inside MULTI, UNWATCH is queued like any command and does nothing: EXEC has already unwatched.
  { name: 'UNWATCH', arity: 1, flags: ['noscript', 'loading', 'stale', 'fast'], run: () => RESP_OK },
  { name: 'HELLO', arity: -1, flags: ['noscript', 'loading', 'stale', 'fast', 'no_multi'], run: hello },
  {
    name: 'AUTH',
    arity: -2,
    flags: ['noscript', 'loading', 'stale', 'fast'],
    run: ({ args }) => {
      if (args.length > 2) throw syntaxError();
      if (args.length === 1) {
        throw new RedisError(
          'ERR AUTH <password> called without any password configured for the default user. Are you sure your configuration is correct?'
        );
      }
      checkPassword(args[0]);
      return RESP_OK;
    }
  },
  { name: 'CLIENT', arity: -2, flags: ['noscript', 'loading', 'stale'], run: client },
  {
    name: 'QUIT',
    arity: -1,
    flags: ['noscript', 'loading', 'stale', 'fast'],
    run: ({ session }) => {
      session.closeAfterReply = true;
      return RESP_OK;
    }
  },
  {
    name: 'RESET',
    arity: 1,
    flags: ['noscript', 'loading', 'stale', 'fast'],
    run: ({ session, engine }) => {
      session.endTransaction();
      engine.pubsub.drop(session);
      session.monitoring = false;
      session.protocol = 2;
      session.name = '';
      session.replyMode = 'on';
      return respSimple('RESET');
    }
  },
  { name: 'SUBSCRIBE', arity: -2, flags: ['pubsub', 'noscript', 'loading', 'stale'], run: subscribe('channels', 'subscribe') },
  { name: 'PSUBSCRIBE', arity: -2, flags: ['pubsub', 'noscript', 'loading', 'stale'], run: subscribe('patterns', 'psubscribe') },
  { name: 'UNSUBSCRIBE', arity: -1, flags: ['pubsub', 'noscript', 'loading', 'stale'], run: unsubscribe('channels', 'unsubscribe') },
  { name: 'PUNSUBSCRIBE', arity: -1, flags: ['pubsub', 'noscript', 'loading', 'stale'], run: unsubscribe('patterns', 'punsubscribe') },
  {
    name: 'MONITOR',
    arity: 1,
    flags: ['admin', 'noscript', 'loading', 'stale'],
    run: ({ session }) => {
      session.monitoring = true;
      return RESP_OK;
    }
  },
  {
    name: 'SAVE',
    arity: 1,
    flags: ['admin', 'noscript', 'no_multi'],
    run: async ({ engine }) => {
      await engine.save();
      return RESP_OK;
    }
  },
  {
    name: 'BGSAVE',
    arity: -1,
    flags: ['admin', 'noscript'],
    run: ({ args, engine }) => {
      if (args.length > 1 || (args.length === 1 && args[0].toUpperCase() !== 'SCHEDULE')) throw syntaxError();
      void engine.save();
      return respSimple('Background saving started');
    }
  },
  {
    name: 'WAIT',
    arity: 3,
    flags: ['noscript'],
    // There are no replicas to wait for, so the answer is known right away.
    run: ({ args }) => {
      intArg(args[0]);
      if (intArg(args[1], new RedisError('ERR timeout is not an integer or out of range')) < 0) {
        throw new RedisError('ERR timeout is negative');
      }
      return respInt(0);
    }
  }
];

export const CONNECTION_COMMANDS: ReadonlyMap<string, ConnectionCommand> = new Map(commands.map((c) => [c.name, c]));
