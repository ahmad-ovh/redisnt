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

function sameSiteEnv(
  name: string,
  fallback: 'lax' | 'none' | 'strict'
): 'lax' | 'none' | 'strict' {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === 'lax' || raw === 'none' || raw === 'strict') return raw;
  return fallback;
}

const INSECURE_SECRETS = new Set([
  'dev-ephemeral-session-secret',
  'change-me-to-a-long-random-secret',
  'secret',
  'changeme'
]);

export interface EngineConfig {
  isProduction: boolean;
  trustProxy: boolean;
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
  sessionCookieSameSite: 'lax' | 'none' | 'strict';
  sessionCookieDomain?: string;
  sessionSecret: string;
  allowPublicRecovery: boolean;
  adminApiToken: string | null;
  rateLimitMaxDbsPerIp: number;
  rateLimitProvisionMax: number;
  rateLimitProvisionWindowMs: number;
  rateLimitCommandMax: number;
  rateLimitCommandWindowMs: number;
  dbTtlHours: number;
  cleanupIntervalMs: number;
  respTcpEnabled: boolean;
  respTcpHost: string;
  respTcpPort: number;
}

export function loadConfig(): EngineConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const sessionCookieSecure = boolEnv('SESSION_COOKIE_SECURE', isProduction);
  const sessionCookieSameSite = sameSiteEnv(
    'SESSION_COOKIE_SAME_SITE',
    sessionCookieSecure ? 'none' : 'lax'
  );
  const sessionSecret = process.env.SESSION_SECRET || 'dev-ephemeral-session-secret';
  const corsOrigin =
    process.env.CORS_ORIGIN ||
    (isProduction ? '' : 'http://localhost:3000,http://localhost:3005');

  if (isProduction) {
    if (!sessionSecret || sessionSecret.length < 24 || INSECURE_SECRETS.has(sessionSecret)) {
      throw new Error(
        '[config] Refusing to start in production with an insecure SESSION_SECRET (must be >= 24 random chars).'
      );
    }
    const allowedList = corsOrigin
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedList.length === 0 || allowedList.includes('*')) {
      throw new Error(
        '[config] Refusing to start in production without explicit CORS_ORIGIN (wildcards are not allowed with credentialed cookies).'
      );
    }
  }

  return {
    isProduction,
    trustProxy: boolEnv('TRUST_PROXY', isProduction),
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
    corsOrigin,
    sessionCookieName: process.env.SESSION_COOKIE_NAME || 'redisnt_sid',
    sessionCookieSecure,
    sessionCookieSameSite,
    sessionCookieDomain: process.env.SESSION_COOKIE_DOMAIN?.trim() || undefined,
    sessionSecret,
    allowPublicRecovery: boolEnv('ALLOW_PUBLIC_RECOVERY', false),
    adminApiToken: process.env.ADMIN_API_TOKEN?.trim() || null,
    rateLimitMaxDbsPerIp: Math.max(1, intEnv('RATE_LIMIT_MAX_DBS_PER_IP', 1)),
    rateLimitProvisionMax: Math.max(1, intEnv('RATE_LIMIT_PROVISION_MAX', 4)),
    rateLimitProvisionWindowMs: Math.max(10_000, intEnv('RATE_LIMIT_PROVISION_WINDOW_MS', 600_000)),
    rateLimitCommandMax: Math.max(1, intEnv('RATE_LIMIT_COMMAND_MAX', 60)),
    rateLimitCommandWindowMs: Math.max(1_000, intEnv('RATE_LIMIT_COMMAND_WINDOW_MS', 60_000)),
    dbTtlHours: intEnv('DB_TTL_HOURS', 24),
    cleanupIntervalMs: intEnv('CLEANUP_INTERVAL_MS', 60_000),
    respTcpEnabled: boolEnv('RESP_TCP_ENABLED', !isProduction),
    respTcpHost: process.env.RESP_TCP_HOST || '127.0.0.1',
    respTcpPort: intEnv('RESP_TCP_PORT', 6379)
  };
}
