import type { WorkerSnapshot } from '@redisnt/shared';
import type { PubSub } from './pubsub.js';
import type { ScriptCache, ScriptRunner } from './scripting.js';
import type { Session } from './session.js';

/** What commands may know about the server around them. Implemented by `RedisEngine`. */
export interface ServerState {
  readonly startedAt: number;
  readonly runId: string;
  readonly pubsub: PubSub;
  readonly scripts: ScriptCache;
  readonly scriptRunner: ScriptRunner;
  readonly sessions: ReadonlySet<Session>;
  readonly config: Map<string, string>;
  readonly stats: { commands: number; expired: number; hits: number; misses: number; reconstructions: number };
  readonly blockedClients: number;
  lastSaveAt: number;
  describe(): { dbId: string; regionIndex: number; origin: string; backend: string; chests: number; workers: WorkerSnapshot[]; expiresAt: number };
}
