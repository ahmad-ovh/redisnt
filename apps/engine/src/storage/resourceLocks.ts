export type LockMode = 'shared' | 'exclusive';
export type LockRequest = ReadonlyMap<string, LockMode>;

interface Waiter {
  request: LockRequest;
  urgent: boolean;
  grant: () => void;
}

/**
 * Locks a whole set of keys and chests in one step. A transaction either gets everything it asked
 * for or waits holding nothing, so two transactions can never deadlock on each other's locks.
 *
 * Grants are first come, first served: a waiter is only overtaken by requests it does not
 * conflict with, so a big transaction cannot starve behind a stream of small ones. The exception
 * is an urgent request, which queues behind other urgent ones only.
 */
export class ResourceLocks {
  private readonly held = new Map<string, { mode: LockMode; count: number }>();
  private readonly waiters: Waiter[] = [];

  async acquire(request: LockRequest, urgent = false): Promise<() => void> {
    const ahead = urgent ? this.waiters.filter((w) => w.urgent) : this.waiters;
    if (this.available(request) && !ahead.some((w) => conflicts(w.request, request))) {
      this.take(request);
    } else {
      await new Promise<void>((grant) => this.waiters.splice(ahead.length, 0, { request, urgent, grant }));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(request);
    };
  }

  private available(request: LockRequest): boolean {
    for (const [resource, mode] of request) {
      const held = this.held.get(resource);
      if (held && (held.mode === 'exclusive' || mode === 'exclusive')) return false;
    }
    return true;
  }

  private take(request: LockRequest): void {
    for (const [resource, mode] of request) {
      const held = this.held.get(resource);
      if (held) held.count++;
      else this.held.set(resource, { mode, count: 1 });
    }
  }

  private release(request: LockRequest): void {
    for (const resource of request.keys()) {
      const held = this.held.get(resource);
      if (held && --held.count === 0) this.held.delete(resource);
    }
    const stillWaiting: Waiter[] = [];
    for (const waiter of this.waiters.splice(0)) {
      const blocked =
        !this.available(waiter.request) || stillWaiting.some((w) => conflicts(w.request, waiter.request));
      if (blocked) {
        stillWaiting.push(waiter);
      } else {
        this.take(waiter.request);
        waiter.grant();
      }
    }
    this.waiters.push(...stillWaiting);
  }
}

function conflicts(a: LockRequest, b: LockRequest): boolean {
  for (const [resource, mode] of a) {
    const other = b.get(resource);
    if (other && (mode === 'exclusive' || other === 'exclusive')) return true;
  }
  return false;
}
