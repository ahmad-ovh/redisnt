import type { RespValue, RespVersion } from '../resp/codec.js';

let nextId = 1;

/** One client connection: everything Redis remembers about a client between two commands. */
export class Session {
  readonly id = nextId++;
  readonly connectedAt = Date.now();
  protocol: RespVersion = 2;
  name = '';
  libName = '';
  libVersion = '';
  lastCommand = 'NULL';
  lastActiveAt = Date.now();

  /** Commands queued by MULTI, or null outside a transaction. */
  queue: string[][] | null = null;
  /** A command was refused while queueing, so EXEC must refuse the whole transaction. */
  queueBroken = false;
  /** Watched keys and the version each had when it was watched. */
  watched = new Map<string, string>();

  readonly channels = new Set<string>();
  readonly patterns = new Set<string>();
  monitoring = false;
  replyMode: 'on' | 'off' | 'skip-next' | 'skip' = 'on';
  closeAfterReply = false;
  closed = false;

  /** Set while a blocking command waits; ends the wait early. */
  interruptBlock: ((reason: 'timeout' | 'error' | 'closed') => void) | null = null;

  constructor(
    readonly address: string,
    /** Delivers a message the client did not ask for: pub/sub and MONITOR. */
    readonly push: (message: RespValue) => void = () => {}
  ) {}

  get subscriptions(): number {
    return this.channels.size + this.patterns.size;
  }

  endTransaction(): void {
    this.queue = null;
    this.queueBroken = false;
    this.watched.clear();
  }
}
