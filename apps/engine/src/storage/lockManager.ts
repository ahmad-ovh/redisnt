interface LockQueueEntry {
  workerId: string;
  resolve: () => void;
}

interface LockState {
  holder: string | null;
  queue: LockQueueEntry[];
}

/**
 * Per-container exclusive mutex lock manager.
 * Ensures two Mineflayer workers never manipulate the same Minecraft chest/barrel concurrently,
 * while allowing independent containers (e.g. during parallel MSET) to run simultaneously.
 */
export class ContainerLockManager {
  private readonly locks = new Map<string, LockState>();

  private key(dbId: string, containerId: string): string {
    return `${dbId}::${containerId}`;
  }

  getHolder(dbId: string, containerId: string): string | null {
    return this.locks.get(this.key(dbId, containerId))?.holder ?? null;
  }

  async withLock<T>(
    dbId: string,
    containerId: string,
    workerId: string,
    fn: (queueWaitMs: number) => Promise<T>
  ): Promise<T> {
    const k = this.key(dbId, containerId);
    let state = this.locks.get(k);
    if (!state) {
      state = { holder: null, queue: [] };
      this.locks.set(k, state);
    }

    const waitStart = Date.now();
    if (state.holder !== null) {
      await new Promise<void>((resolve) => {
        state!.queue.push({ workerId, resolve });
      });
    } else {
      state.holder = workerId;
    }
    const queueWaitMs = Date.now() - waitStart;

    try {
      return await fn(queueWaitMs);
    } finally {
      const next = state.queue.shift();
      if (next) {
        state.holder = next.workerId;
        next.resolve();
      } else {
        state.holder = null;
        this.locks.delete(k);
      }
    }
  }
}
