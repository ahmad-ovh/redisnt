import type { Session } from './session.js';

/** The keys that changed, in the order they were written, or why the wait ended without one. */
type Wake = readonly string[] | 'timeout' | 'error' | 'closed';

interface Waiter {
  ticket: number;
  keys: ReadonlySet<string>;
  resolve: (wake: Wake) => void;
}

/**
 * Clients parked by BLPOP, XREAD BLOCK and friends. A changed key wakes everyone waiting for it,
 * longest wait first, and they queue for its lock in that order. Whoever finds nothing left waits
 * again with the ticket it already had, so nobody loses their place.
 */
export class BlockedClients {
  private readonly waiters: Waiter[] = [];
  private nextTicket = 1;

  get size(): number {
    return this.waiters.length;
  }

  wait(
    session: Session,
    keys: string[],
    deadline: number | null,
    ticket = this.nextTicket++
  ): { ticket: number; promise: Promise<Wake> } {
    const promise = new Promise<Wake>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: Waiter = {
        ticket,
        keys: new Set(keys),
        resolve: (wake) => {
          clearTimeout(timer);
          const at = this.waiters.indexOf(waiter);
          if (at !== -1) this.waiters.splice(at, 1);
          session.interruptBlock = null;
          resolve(wake);
        }
      };
      const position = this.waiters.findIndex((w) => w.ticket > ticket);
      this.waiters.splice(position === -1 ? this.waiters.length : position, 0, waiter);
      session.interruptBlock = waiter.resolve;
      if (session.closed) waiter.resolve('closed');
      else if (deadline !== null) {
        // setTimeout overflows past 2^31 ms, and 24 days is as good as forever here.
        timer = setTimeout(() => waiter.resolve('timeout'), Math.min(Math.max(0, deadline - Date.now()), 2 ** 31 - 1));
      }
    });
    return { ticket, promise };
  }

  wake(keys: string[]): void {
    for (const waiter of [...this.waiters]) {
      const changed = keys.filter((key) => waiter.keys.has(key));
      if (changed.length > 0) waiter.resolve(changed);
    }
  }
}
