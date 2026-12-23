import net from 'node:net';
import { encodeCommand, ReplyParser, type Reply } from './resp.js';

export interface Endpoint {
  host: string;
  port: number;
}

/** How long a command may take before it counts as unanswered. */
export const REPLY_TIMEOUT_MS = 5_000;

/** One client connection that hands out replies strictly in arrival order. */
export class Connection {
  private readonly parser = new ReplyParser();
  private readonly arrived: Reply[] = [];
  private waiting: ((reply: Reply) => void) | undefined;
  private closed = false;

  private constructor(private readonly socket: net.Socket) {
    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.receive(chunk));
    // A reset is followed by 'close', which is what callers observe.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.closed = true;
      this.waiting?.({ type: 'closed' });
    });
  }

  static open({ host, port }: Endpoint): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(port, host);
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.off('error', reject);
        resolve(new Connection(socket));
      });
    });
  }

  send(...commands: ReadonlyArray<readonly string[]>): void {
    if (!this.closed) this.socket.write(Buffer.concat(commands.map(encodeCommand)));
  }

  /** The next reply, `no-reply` after the timeout, or `closed` once the server hung up. */
  next(timeoutMs = REPLY_TIMEOUT_MS): Promise<Reply> {
    const ready = this.arrived.shift();
    if (ready) return Promise.resolve(ready);
    if (this.closed) return Promise.resolve({ type: 'closed' });
    return new Promise((resolve) => {
      const settle = (reply: Reply): void => {
        clearTimeout(timer);
        this.waiting = undefined;
        resolve(reply);
      };
      const timer = setTimeout(() => settle({ type: 'no-reply' }), timeoutMs);
      this.waiting = settle;
    });
  }

  call(...argv: string[]): Promise<Reply> {
    this.send(argv);
    return this.next();
  }

  close(): void {
    this.socket.destroy();
  }

  private receive(chunk: Buffer): void {
    let replies: Reply[];
    try {
      replies = this.parser.push(chunk);
    } catch {
      // Unparseable output is a conformance failure of the server; the caller sees `closed`.
      this.socket.destroy();
      return;
    }
    for (const reply of replies) {
      if (this.waiting) this.waiting(reply);
      else this.arrived.push(reply);
    }
  }
}
