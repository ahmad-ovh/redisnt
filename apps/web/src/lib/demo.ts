import type { DemoEngine } from '@engine/simulation/demoEngine';

/**
 * `NEXT_PUBLIC_DEMO_MODE=true` swaps the network engine for an in-browser simulation of the
 * engine, bots and Minecraft server. In this mode the app never contacts a real server.
 */
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

export const REPO_URL = 'https://github.com/ahmad-ovh/redisnt';

const STORAGE_KEY = 'redisnt_demo_v1';

let enginePromise: Promise<DemoEngine> | null = null;

/** One engine per tab, loaded on first use so real deployments never download it. */
export function getDemoEngine(): Promise<DemoEngine> {
  enginePromise ??= import('@engine/simulation/demoEngine').then(({ DemoEngine }) => {
    const engine = new DemoEngine({
      storage: {
        load: () => attempt(() => window.localStorage.getItem(STORAGE_KEY)),
        save: (value) => attempt(() => window.localStorage.setItem(STORAGE_KEY, value)),
        clear: () => attempt(() => window.localStorage.removeItem(STORAGE_KEY))
      }
    });
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY) void engine.syncFromStorage();
    });
    return engine;
  });
  return enginePromise;
}

/** Storage can be blocked or full; the demo then simply lasts until the tab closes. */
function attempt<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** The part of `WebSocket` the playground uses. */
export interface EngineSocket {
  onopen: ((ev: Event) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  close(): void;
}

export function openDemoSocket(dbId: string): EngineSocket {
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  const socket: EngineSocket = {
    onopen: null,
    onclose: null,
    onmessage: null,
    close() {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      socket.onclose?.(new CloseEvent('close'));
    }
  };
  void getDemoEngine().then(async (engine) => {
    if (closed) return;
    socket.onopen?.(new Event('open'));
    const stop = await engine.subscribe(dbId, (data) => {
      if (!closed) socket.onmessage?.(new MessageEvent('message', { data }));
    });
    if (closed) stop();
    else unsubscribe = stop;
  });
  return socket;
}
