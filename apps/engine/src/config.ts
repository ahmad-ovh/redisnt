import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

// Load .env from repo root first, then local app directory if present
for (const envFile of [path.join(repoRoot, '.env'), path.join(repoRoot, 'apps/engine/.env')]) {
  if (fs.existsSync(envFile)) {
    dotenv.config({ path: envFile });
  }
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw.toLowerCase() === 'true' || raw === '1';
}

export interface EngineConfig {
  mcHost: string;
  mcPort: number;
  mcVersion: string;
  mcSeedOpUser: string;
  mcWorkerPrefix: string;
  mcMaxWorkers: number;
  mcWorkersPerDb: number;
  mcWorkerIdleMs: number;
  mcWorldBase: { x: number; y: number; z: number };
  mcRegionSpacing: number;
  engineHost: string;
  enginePort: number;
  corsOrigin: string;
  sessionCookieName: string;
  sessionCookieSecure: boolean;
  sessionSecret: string;
  dbTtlHours: number;
  cleanupIntervalMs: number;
  respTcpEnabled: boolean;
  respTcpHost: string;
  respTcpPort: number;
}

export function loadConfig(): EngineConfig {
  return {
    mcHost: process.env.MC_HOST || '127.0.0.1',
    mcPort: intEnv('MC_PORT', 25565),
    mcVersion: process.env.MC_VERSION || '1.20.4',
    mcSeedOpUser: process.env.MC_SEED_OP_USER || 'redisnt_1',
    mcWorkerPrefix: process.env.MC_WORKER_PREFIX || 'redisnt_',
    mcMaxWorkers: intEnv('MC_MAX_WORKERS', 12),
    mcWorkersPerDb: intEnv('MC_WORKERS_PER_DB', 3),
    mcWorkerIdleMs: intEnv('MC_WORKER_IDLE_MS', 300_000),
    mcWorldBase: {
      x: intEnv('MC_WORLD_BASE_X', 0),
      y: intEnv('MC_WORLD_BASE_Y', 64),
      z: intEnv('MC_WORLD_BASE_Z', 0)
    },
    mcRegionSpacing: intEnv('MC_REGION_SPACING', 80),
    engineHost: process.env.ENGINE_HOST || '127.0.0.1',
    enginePort: intEnv('ENGINE_PORT', 4000),
    corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    sessionCookieName: process.env.SESSION_COOKIE_NAME || 'redisnt_sid',
    sessionCookieSecure: boolEnv('SESSION_COOKIE_SECURE', false),
    sessionSecret: process.env.SESSION_SECRET || 'dev-ephemeral-session-secret',
    dbTtlHours: intEnv('DB_TTL_HOURS', 24),
    cleanupIntervalMs: intEnv('CLEANUP_INTERVAL_MS', 60_000),
    respTcpEnabled: boolEnv('RESP_TCP_ENABLED', true),
    respTcpHost: process.env.RESP_TCP_HOST || '127.0.0.1',
    respTcpPort: intEnv('RESP_TCP_PORT', 6379)
  };
}
