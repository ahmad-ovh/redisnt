import type { RoomBlueprint } from '@redisnt/shared';
import {
  RESP_NULL,
  RESP_OK,
  RESP_QUEUED,
  respArray,
  respBulk,
  respError,
  respSimple,
  type RespValue
} from '../resp/codec.js';
import { chestsFor } from '../storage/placement.js';
import type { LockMode } from '../storage/resourceLocks.js';
import type { PhysicalStorageDriver } from '../storage/storageInterface.js';
import { BlockedClients } from './blockedClients.js';
import { CONNECTION_COMMANDS } from './commands/connection.js';
import { DATA_COMMANDS } from './commands/index.js';
import { CommandContext, keysOf, type DataCommand } from './commands/spec.js';
import { DEFAULT_CONFIG } from './config.js';
import type { Directory } from './directory.js';
import { RedisError, wrongArity } from './errors.js';
import type { Keyspace } from './keyspace.js';
import { memoryUsage } from './processStats.js';
import { PubSub } from './pubsub.js';
import { ScriptCache, ScriptRunner } from './scripting.js';
import type { ServerState } from './serverState.js';
import type { Session } from './session.js';
import { expectedLocks, TransactionExecutor, type TransactionTrace } from './transaction.js';

/** Commands a RESP2 connection may still send while it is subscribed. */
const ALLOWED_WHILE_SUBSCRIBED = new Set([
  'SUBSCRIBE',
  'PSUBSCRIBE',
  'UNSUBSCRIBE',
  'PUNSUBSCRIBE',
  'PING',
  'QUIT',
  'RESET'
]);

/** Commands MULTI does not queue. */
const NEVER_QUEUED = new Set(['EXEC', 'DISCARD', 'MULTI', 'WATCH', 'QUIT', 'RESET']);

const OUT_OF_MEMORY = "OOM command not allowed when used memory > 'maxmemory'.";

const NO_TRANSACTION_STATE = { canBlock: false } as const;

/**
 * Turns commands into transactions. Knows about clients, MULTI, WATCH, blocking and scripts;
 * knows nothing about what single commands do (`commands/`) or how chests work (`storage/`).
 */
export class RedisEngine implements ServerState {
  readonly startedAt = Date.now();
  readonly runId = Array.from({ length: 40 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  readonly pubsub = new PubSub();
  readonly scripts = new ScriptCache();
  readonly scriptRunner = new ScriptRunner();
  readonly sessions = new Set<Session>();
  readonly config = new Map(DEFAULT_CONFIG);
  readonly stats = { commands: 0, expired: 0, hits: 0, misses: 0, reconstructions: 0 };
  readonly transactions: TransactionExecutor;
  lastSaveAt = Date.now();
  private readonly blocked = new BlockedClients();

  constructor(
    readonly directory: Directory,
    private readonly driver: PhysicalStorageDriver,
    private readonly blueprint: RoomBlueprint,
    readonly describe: ServerState['describe']
  ) {
    this.transactions = new TransactionExecutor(driver, directory, blueprint);
    this.transactions.onKeysChanged((keys) => this.blocked.wake(keys));
  }

  get blockedClients(): number {
    return this.blocked.size;
  }

  /** Nothing is ever evicted, whatever the policy: chests are the limit that counts. */
  private get outOfMemory(): boolean {
    const limit = Number(this.config.get('maxmemory'));
    return limit > 0 && memoryUsage().heapUsed > limit;
  }

  /** Returns null when the client must not get a reply (`CLIENT REPLY OFF`, or it is gone). */
  async execute(session: Session, argv: string[], trace: TransactionTrace): Promise<RespValue | null> {
    const name = argv[0].toUpperCase();
    session.lastActiveAt = Date.now();
    session.lastCommand = name.toLowerCase();
    this.stats.commands++;
    this.feedMonitors(session, argv);

    let reply: RespValue | null;
    try {
      reply = await this.route(session, name, argv, trace);
    } catch (err) {
      if (!(err instanceof RedisError)) throw err;
      reply = respError(err.message);
    }
    const mode = session.replyMode;
    if (mode === 'skip-next') session.replyMode = 'skip';
    else if (mode === 'skip') session.replyMode = 'on';
    return mode === 'on' && !session.closed ? reply : null;
  }

  private async route(
    session: Session,
    name: string,
    argv: string[],
    trace: TransactionTrace
  ): Promise<RespValue | null> {
    const connection = CONNECTION_COMMANDS.get(name);
    const data = DATA_COMMANDS.get(name);
    const command = connection ?? data;
    const refuse = (error: RedisError): never => {
      if (session.queue) session.queueBroken = true;
      throw error;
    };
    if (!command) return refuse(unknownCommand(argv));
    if (!arityMatches(command.arity, argv.length)) {
      if (name !== 'EXEC') return refuse(wrongArity(name));
      session.endTransaction();
      throw new RedisError(`EXECABORT Transaction discarded because of: ${wrongArity(name).message.replace('ERR ', '')}`);
    }
    if (session.protocol === 2 && session.subscriptions > 0 && !ALLOWED_WHILE_SUBSCRIBED.has(name)) {
      throw new RedisError(
        `ERR Can't execute '${name.toLowerCase()}': only (P|S)SUBSCRIBE / (P|S)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context`
      );
    }

    if (data?.flags.includes('denyoom') && this.outOfMemory) return refuse(new RedisError(OUT_OF_MEMORY));

    if (session.queue && !NEVER_QUEUED.has(name)) {
      if (command.flags.includes('no_multi')) return refuse(new RedisError('ERR Command not allowed inside a transaction'));
      try {
        data?.run.check?.(argv);
      } catch (err) {
        if (err instanceof RedisError) refuse(err);
        throw err;
      }
      session.queue.push(argv);
      return RESP_QUEUED;
    }
    switch (name) {
      case 'MULTI':
        if (session.queue) throw new RedisError('ERR MULTI calls can not be nested');
        session.queue = [];
        return RESP_OK;
      case 'DISCARD':
        if (!session.queue) throw new RedisError('ERR DISCARD without MULTI');
        session.endTransaction();
        return RESP_OK;
      case 'WATCH':
        if (session.queue) throw new RedisError('ERR WATCH inside MULTI is not allowed');
        await this.watch(session, argv.slice(1), trace);
        return RESP_OK;
      case 'UNWATCH':
        session.watched.clear();
        return RESP_OK;
      case 'EXEC':
        return this.exec(session, trace);
    }
    if (connection) return connection.run({ argv, args: argv.slice(1), session, engine: this, trace });
    return this.runData(session, data!, argv, trace);
  }

  // ---------------------------------------------------------------- data commands

  private async runData(session: Session, command: DataCommand, argv: string[], trace: TransactionTrace): Promise<RespValue> {
    const mayBlock = command.flags.includes('blocking');
    let ticket: number | undefined;
    let deadline: number | null = null;
    let wokenBy: readonly string[] | undefined;

    for (;;) {
      let waiting: ReturnType<BlockedClients['wait']> | undefined;
      const outcome = await this.transactions.run(
        (ks) => {
          // Hung up between being woken and being served: the element is for the next in line.
          if (wokenBy && session.closed) return { reply: RESP_NULL };
          const afterCommit: Array<() => void> = [];
          const reply = this.call(command, argv, ks, session, afterCommit, { canBlock: mayBlock, wokenBy });
          return { reply, afterCommit };
        },
        this.locksFor([[command, argv]]),
        trace,
        {
          urgent: wokenBy !== undefined,
          onBlocked: (on) => {
            if (on.timeoutMs > 0) deadline ??= Date.now() + on.timeoutMs;
            waiting = this.blocked.wait(session, on.keys, deadline, ticket);
            ticket = waiting.ticket;
          }
        }
      );
      if (outcome.kind === 'done') return outcome.reply;
      const woken = await waiting!.promise;
      if (woken === 'timeout' || woken === 'closed') return outcome.on.otherwise;
      if (woken === 'error') throw new RedisError('UNBLOCKED client unblocked via CLIENT UNBLOCK');
      wokenBy = woken;
      argv = outcome.on.resumeAs ?? argv;
    }
  }

  /** Runs one command inside an open transaction. Its errors become replies, as in EXEC and scripts. */
  call(
    command: DataCommand,
    argv: string[],
    ks: Keyspace,
    session: Session,
    afterCommit: Array<() => void>,
    env: { canBlock: boolean; inScript?: boolean; random?: () => number; wokenBy?: readonly string[] } = NO_TRANSACTION_STATE
  ): RespValue {
    try {
      if (env.inScript && command.flags.includes('denyoom') && this.outOfMemory) throw new RedisError(OUT_OF_MEMORY);
      return command.run(
        new CommandContext(argv, ks, session, this, {
          random: Math.random,
          ...env,
          afterCommit: (effect) => afterCommit.push(effect),
          call: (inner, innerArgv, protocol) =>
            this.call(inner, innerArgv, ks, speaking(session, protocol), afterCommit, { canBlock: false, inScript: true })
        })
      );
    } catch (err) {
      if (err instanceof RedisError) return respError(err.message);
      throw err;
    } finally {
      ks.settle();
    }
  }

  private locksFor(commands: Array<[DataCommand, string[]]>): Map<string, LockMode> {
    const request = new Map<string, LockMode>();
    for (const [command, argv] of commands) {
      const mode = command.lockMode?.(argv, this) ?? (command.flags.includes('write') ? 'exclusive' : 'shared');
      const chestsOf = (key: string): string[] => {
        const entry = this.directory.get(key, Date.now());
        const chests = entry ? entry.places.map((p) => p.containerId) : [];
        if (entry?.book) chests.push(entry.book.containerId);
        if (command.home && command.home !== entry?.type) chests.push(chestsFor(command.home, key, this.blueprint)[0]);
        return chests;
      };
      for (const [resource, wanted] of expectedLocks(keysOf(command, argv), mode, chestsOf)) {
        if (request.get(resource) !== 'exclusive') request.set(resource, wanted);
      }
    }
    return request;
  }

  // ---------------------------------------------------------------- transactions

  private async watch(session: Session, keys: string[], trace: TransactionTrace): Promise<void> {
    // The lock waits for commits in flight, so the version cannot be from before one of them.
    await this.transactions.run(
      () => {
        for (const key of keys) {
          if (!session.watched.has(key)) session.watched.set(key, this.transactions.version(key, Date.now()));
        }
        return { reply: RESP_OK };
      },
      expectedLocks(keys, 'shared', () => []),
      trace
    );
  }

  private async exec(session: Session, trace: TransactionTrace): Promise<RespValue> {
    const { queue, queueBroken } = session;
    const watched = new Map(session.watched);
    if (!queue) throw new RedisError('ERR EXEC without MULTI');
    session.endTransaction();
    if (queueBroken) throw new RedisError('EXECABORT Transaction discarded because of previous errors.');

    const replies = new Array<RespValue | null>(queue.length).fill(null);
    const steps = queue.map((argv) => {
      const name = argv[0].toUpperCase();
      return { argv, data: DATA_COMMANDS.get(name), connection: CONNECTION_COMMANDS.get(name) };
    });
    if (steps.some(({ data }) => data?.flags.includes('denyoom')) && this.outOfMemory) {
      throw new RedisError(`EXECABORT Transaction discarded because of: ${OUT_OF_MEMORY}`);
    }
    const locks = this.locksFor(steps.flatMap(({ argv, data }) => (data ? [[data, argv] as [DataCommand, string[]]] : [])));
    for (const key of watched.keys()) if (!locks.has(`key:${key}`)) locks.set(`key:${key}`, 'shared');

    let aborted = false;
    const outcome = await this.transactions.run(
      (ks) => {
        aborted = [...watched].some(([key, version]) => this.transactions.version(key, ks.now) !== version);
        const afterCommit: Array<() => void> = [];
        if (aborted) return { reply: respArray(null) };
        steps.forEach(({ argv, data }, i) => {
          if (data) replies[i] = this.call(data, argv, ks, session, afterCommit);
        });
        return { reply: RESP_OK, afterCommit };
      },
      locks,
      trace
    );
    if (aborted) return respArray(null);
    // An error here means the commit itself was refused (a full chest), so nothing was applied.
    if (outcome.kind === 'done' && outcome.reply.kind === 'error') return outcome.reply;

    // Connection commands touch no data. They run after the commit, in their place in the reply.
    for (const [i, { argv, connection }] of steps.entries()) {
      if (!connection) continue;
      try {
        replies[i] = await connection.run({ argv, args: argv.slice(1), session, engine: this, trace });
      } catch (err) {
        if (!(err instanceof RedisError)) throw err;
        replies[i] = respError(err.message);
      }
    }
    return respArray(replies.map((r) => r ?? respBulk(null)));
  }

  // ---------------------------------------------------------------- clients

  connect(session: Session): void {
    this.sessions.add(session);
  }

  /** Asks the server that owns the socket to hang up. */
  onCloseSession: (session: Session) => void = () => {};

  closeSession(session: Session): void {
    this.disconnect(session);
    this.onCloseSession(session);
  }

  disconnect(session: Session): void {
    session.closed = true;
    session.endTransaction();
    session.interruptBlock?.('closed');
    this.pubsub.drop(session);
    this.sessions.delete(session);
  }

  async save(): Promise<void> {
    await this.driver.saveWorld();
    this.lastSaveAt = Date.now();
  }

  private feedMonitors(from: Session, argv: string[]): void {
    for (const session of this.sessions) {
      if (!session.monitoring || session === from) continue;
      const quoted = argv.map((a) => `"${a.replace(/[\\"]/g, '\\$&').replace(/[^\x20-\x7e]/g, hexEscape)}"`);
      session.push(respSimple(`${(Date.now() / 1000).toFixed(6)} [0 ${from.address}] ${quoted.join(' ')}`));
    }
  }
}

/** A script chooses its own protocol, whatever its client speaks. */
const speaking = (session: Session, protocol: Session['protocol']): Session =>
  session.protocol === protocol ? session : Object.create(session, { protocol: { value: protocol } });

const hexEscape = (ch: string): string => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`;

export function arityMatches(arity: number, argc: number): boolean {
  return arity >= 0 ? argc === arity : argc >= -arity;
}

export function unknownCommand(argv: string[]): RedisError {
  let shown = '';
  for (const arg of argv.slice(1)) if (shown.length < 128) shown += `'${arg.slice(0, 128 - shown.length)}' `;
  return new RedisError(`ERR unknown command '${argv[0].slice(0, 128)}', with args beginning with: ${shown}`);
}

