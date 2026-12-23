import type { RedisDataType } from '@redisnt/shared';
import type { RespValue, RespVersion } from '../../resp/codec.js';
import type { Keyspace } from '../keyspace.js';
import type { Session } from '../session.js';
import { BlockOnKeys } from '../transaction.js';
import type { ServerState } from '../serverState.js';
import type { LockMode } from '../../storage/resourceLocks.js';

export type CommandFlag =
  | 'write'
  | 'readonly'
  | 'denyoom'
  | 'admin'
  | 'pubsub'
  | 'noscript'
  | 'blocking'
  | 'loading'
  | 'stale'
  | 'fast'
  | 'no_multi'
  | 'movablekeys';

/** Positions in argv, counted from the command name at 0. A negative `last` counts from the end. */
export type KeySpec = { first: number; last: number; step: number } | ((argv: string[]) => number[]);

export const ONE_KEY: KeySpec = { first: 1, last: 1, step: 1 };
export const ALL_KEYS: KeySpec = { first: 1, last: -1, step: 1 };

interface CommandInfo {
  name: string;
  /** Redis style: exact argc including the name, or a minimum when negative. */
  arity: number;
  flags: CommandFlag[];
  keys?: KeySpec;
  /** Type of the values it works on, so bots can be sent to the right chests at once. */
  home?: RedisDataType;
}

/** A command that reads or changes data. It runs inside a transaction and must be synchronous. */
export interface DataCommand extends CommandInfo {
  /** For commands whose flags do not tell whether they write. A wrong guess only costs a restart. */
  lockMode?: (argv: string[], server: ServerState) => LockMode;
  run: ((ctx: CommandContext) => RespValue) & {
    /** Refuses a wrong subcommand or argument count, which MULTI does before it queues a command. */
    check?: (argv: string[]) => void;
  };
}

export class CommandContext {
  /** Arguments without the command name. */
  readonly args: string[];

  constructor(
    readonly argv: string[],
    readonly ks: Keyspace,
    readonly session: Session,
    readonly server: ServerState,
    private readonly env: {
      canBlock: boolean;
      /** Runs once the transaction is in the chests; dropped if it is retried or fails. */
      afterCommit: (effect: () => void) => void;
      random: () => number;
      inScript?: boolean;
      /** Runs another command as part of this one. */
      call: (command: DataCommand, argv: string[], protocol: RespVersion) => RespValue;
      /** Set when a blocked command runs again: the keys that changed, in the order they were written. */
      wokenBy?: readonly string[];
    }
  ) {
    this.args = argv.slice(1);
  }

  get now(): number {
    return this.ks.now;
  }

  get inScript(): boolean {
    return this.env.inScript ?? false;
  }

  /** True when the command runs again because a key it was blocked on changed. */
  get resumed(): boolean {
    return this.env.wokenBy !== undefined;
  }

  get canBlock(): boolean {
    return this.env.canBlock;
  }

  /** Runs another command in the same transaction. Its errors come back as replies. */
  call(command: DataCommand, argv: string[], protocol: RespVersion): RespValue {
    return this.env.call(command, argv, protocol);
  }

  random(): number {
    return this.env.random();
  }

  afterCommit(effect: () => void): void {
    this.env.afterCommit(effect);
  }

  /**
   * The keys a blocking command should try, in order. At first that is simply `keys`. After a wait
   * Redis serves the key written first, and ignores keys of another type instead of failing.
   */
  blockingCandidates(keys: string[], type: RedisDataType): string[] {
    const { wokenBy } = this.env;
    if (!wokenBy) return keys;
    return [...new Set([...wokenBy, ...keys])].filter((key) => keys.includes(key) && this.ks.peek(key)?.type === type);
  }

  /**
   * Nothing to return yet: waits until one of `keys` changes, then runs the command again.
   * Answers `otherwise` when `timeoutMs` runs out (0 waits forever), and right away inside MULTI
   * and scripts, where nothing may wait. `resumeAs` replaces argv for the next run, for arguments
   * that mean "as of now" and must not be looked up again, like `$` in XREAD.
   */
  block(keys: string[], timeoutMs: number, otherwise: RespValue, resumeAs?: string[]): RespValue {
    if (!this.env.canBlock) return otherwise;
    throw new BlockOnKeys(keys, timeoutMs, otherwise, resumeAs);
  }
}

export function keyPositions(spec: KeySpec | undefined, argv: string[]): number[] {
  if (!spec) return [];
  if (typeof spec === 'function') return spec(argv);
  const last = spec.last < 0 ? argv.length + spec.last : spec.last;
  const out: number[] = [];
  for (let i = spec.first; i <= last && i < argv.length; i += spec.step) out.push(i);
  return out;
}

export const keysOf = (command: CommandInfo, argv: string[]): string[] =>
  keyPositions(command.keys, argv).map((i) => argv[i]);

/** Key positions for the `numkeys key [key ...]` form. */
export const numKeys = (countAt: number, alsoAt: number[] = []): KeySpec => (argv) => {
  const count = Number(argv[countAt]);
  if (!Number.isInteger(count) || count < 0) return alsoAt;
  const listed = Array.from({ length: count }, (_, i) => countAt + 1 + i).filter((i) => i < argv.length);
  return [...alsoAt, ...listed];
};

/** The key at `argv[1]`, plus the one that follows the last option called `option`. */
export const withStoreKey = (option: RegExp, optionsAt: number): KeySpec => (argv) => {
  for (let i = argv.length - 2; i >= optionsAt; i--) if (option.test(argv[i])) return [1, i + 1];
  return [1];
};
