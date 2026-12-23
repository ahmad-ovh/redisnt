import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { ContainerSnapshot, OperationEvent, RoomBlueprint, WorkerSnapshot } from '@redisnt/shared';
import type { EngineConfig } from '../config.js';
import type {
  ContainerMutateResult,
  ContainerReadResult,
  DecodedSlot,
  PhysicalOpContext,
  PhysicalStorageDriver,
  SlotMutation
} from '../storage/storageInterface.js';
import { decodedSlotsToSnapshot } from '../storage/storageInterface.js';
import { decodeRecordFromNbt } from '../storage/itemCodec.js';
import { DatabaseManager } from './sessionManager.js';
import { startHttpWsGateway } from './httpWsServer.js';
import {
  SlidingWindowRateLimiter,
  extractSignedSessionFromCookieHeader,
  isOriginAllowed
} from './security.js';

class MockDriver implements PhysicalStorageDriver {
  private readonly store = new Map<string, Map<string, DecodedSlot[]>>();
  private readonly assigned = new Map<string, number>();
  private readonly maxWorkers: number;
  private readonly workersPerDb: number;

  constructor(maxWorkers = 6, workersPerDb = 3) {
    this.maxWorkers = maxWorkers;
    this.workersPerDb = workersPerDb;
  }

  getPoolCapacity() {
    let busy = 0;
    for (const n of this.assigned.values()) busy += n;
    return {
      busyWorkers: busy,
      maxWorkers: this.maxWorkers,
      availableWorkers: Math.max(0, this.maxWorkers - busy)
    };
  }

  async ensureDatabaseBuilt(
    dbId: string,
    blueprint: RoomBlueprint,
    onProgress: (
      placed: number,
      total: number,
      block: { x: number; y: number; z: number; block: string; facing?: 'north' | 'south' | 'east' | 'west' }
    ) => void
  ): Promise<void> {
    this.assigned.set(dbId, this.workersPerDb);
    if (!this.store.has(dbId)) this.store.set(dbId, new Map());
    const total = blueprint.blocks.length;
    if (total > 0) {
      const b = blueprint.blocks[0];
      onProgress(total, total, { x: b.pos.x, y: b.pos.y, z: b.pos.z, block: b.block, facing: b.facing });
    }
  }

  async readContainer(containerId: string, ctx: PhysicalOpContext): Promise<ContainerReadResult> {
    const dbMap = this.store.get(ctx.dbId) ?? new Map();
    const slots = dbMap.get(containerId) ?? [];
    return {
      slots,
      snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, slots, false, null),
      timing: { workerId: 'worker-1', queueMs: 0, travelMs: 0, containerMs: 1, persistenceMs: 1 }
    };
  }

  async mutateContainer<T>(
    containerId: string,
    ctx: PhysicalOpContext,
    mutator: (currentSlots: DecodedSlot[]) => { mutations: SlotMutation[]; result: T }
  ): Promise<ContainerMutateResult<T>> {
    let dbMap = this.store.get(ctx.dbId);
    if (!dbMap) {
      dbMap = new Map();
      this.store.set(ctx.dbId, dbMap);
    }
    const current = [...(dbMap.get(containerId) ?? [])];
    const { mutations, result } = mutator(current);
    const bySlot = new Map<number, DecodedSlot>(current.map((s) => [s.slot, s]));
    for (const m of mutations) {
      if (m.op === 'clear') {
        bySlot.delete(m.slot);
      } else {
        bySlot.set(m.slot, {
          slot: m.slot,
          itemName: m.item.itemName,
          count: m.item.count,
          displayName: m.item.displayName,
          lore: m.item.lore,
          envelope: decodeRecordFromNbt(m.item.itemName, m.item.nbtData).envelope
        });
      }
    }
    const next = Array.from(bySlot.values()).sort((a, b) => a.slot - b.slot);
    dbMap.set(containerId, next);
    return {
      result,
      slots: next,
      snapshot: decodedSlotsToSnapshot(containerId, ctx.blueprint, next, false, null),
      timing: { workerId: 'worker-1', queueMs: 0, travelMs: 0, containerMs: 1, persistenceMs: 1 }
    };
  }

  async reclaimRegion(dbId: string): Promise<void> {
    this.assigned.delete(dbId);
    this.store.delete(dbId);
  }

  async saveWorld(): Promise<void> {}

  getWorkersForDb(): WorkerSnapshot[] {
    return [];
  }

  releaseDbWorkers(dbId: string): void {
    this.assigned.delete(dbId);
  }
}

function makeTestConfig(overrides: Partial<EngineConfig> = {}): EngineConfig {
  return {
    isProduction: false,
    trustProxy: true,
    mcHost: '127.0.0.1',
    mcPort: 25565,
    mcVersion: '1.20.4',
    mcSeedOpUser: 'redisnt_1',
    mcWorkerPrefix: 'redisnt_',
    mcMaxWorkers: 6,
    mcWorkersPerDb: 3,
    mcWorkerIdleMs: 300_000,
    mcWorldBase: { x: 0, y: 64, z: 0 },
    mcRegionSpacing: 80,
    engineHost: '127.0.0.1',
    enginePort: 0,
    corsOrigin: 'https://redisnt.example.com',
    sessionCookieName: 'redisnt_sid',
    sessionCookieSecure: false,
    sessionCookieSameSite: 'lax',
    sessionSecret: 'test-super-secret-signing-key-32-chars!!',
    allowPublicRecovery: false,
    adminApiToken: 'secret-admin-token-xyz',
    rateLimitMaxDbsPerIp: 1,
    rateLimitProvisionMax: 5,
    rateLimitProvisionWindowMs: 60_000,
    rateLimitCommandMax: 3,
    rateLimitCommandWindowMs: 60_000,
    dbTtlHours: 24,
    cleanupIntervalMs: 60_000,
    respTcpEnabled: false,
    respTcpHost: '127.0.0.1',
    respTcpPort: 6379,
    ...overrides
  };
}

function extractCookiePair(setCookie: string | null): string {
  assert.ok(setCookie, 'Expected Set-Cookie header');
  return setCookie.split(';')[0];
}

test('isOriginAllowed strictly blocks localhost fallback and wildcards in production', () => {
  assert.equal(
    isOriginAllowed('https://redisnt.example.com', 'https://redisnt.example.com', true, true),
    true
  );
  assert.equal(
    isOriginAllowed('http://localhost:3000', 'https://redisnt.example.com', true, true),
    false
  );
  assert.equal(
    isOriginAllowed('http://127.0.0.1:3005', 'https://redisnt.example.com', true, true),
    false
  );
  assert.equal(isOriginAllowed('https://evil.test', '*', true, true), false);
  assert.equal(isOriginAllowed(undefined, 'https://redisnt.example.com', true, true), false);

  // Dev allows localhost
  assert.equal(
    isOriginAllowed('http://localhost:3005', 'https://redisnt.example.com', false, false),
    true
  );
});

test('SlidingWindowRateLimiter enforces limit and reports retryAfterSec', () => {
  const rl = new SlidingWindowRateLimiter(2, 10_000);
  assert.equal(rl.consume('k', 1000).allowed, true);
  assert.equal(rl.consume('k', 2000).allowed, true);
  const blocked = rl.consume('k', 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 8);
  assert.equal(rl.consume('k', 12_000).allowed, true);
});

test('HTTP & WS gateway enforces signed cookies, ownership, recovery gate, rate limits, and 503 capacity', async () => {
  const config = makeTestConfig({ isProduction: true, mcMaxWorkers: 3 });
  const driver = new MockDriver(3, 3); // Capacity = 1 DB (3 workers)
  const dbManager = new DatabaseManager(config, driver);
  const gateway = startHttpWsGateway(
    config,
    dbManager,
    { onWorkerUpdate: () => () => {} },
    { autoListen: false }
  );

  await new Promise<void>((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  const port = (gateway.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. User A gets signed HttpOnly cookie from /api/session
    const sessARes = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: 'https://redisnt.example.com', 'X-Forwarded-For': '10.0.0.1' }
    });
    assert.equal(sessARes.status, 200);
    assert.equal(sessARes.headers.get('access-control-allow-origin'), 'https://redisnt.example.com');
    const setCookieA = sessARes.headers.get('set-cookie');
    assert.ok(setCookieA?.includes('HttpOnly'));
    const cookieA = extractCookiePair(setCookieA);
    assert.ok(
      extractSignedSessionFromCookieHeader(cookieA, config.sessionCookieName, config.sessionSecret)
    );
    const sessABody = (await sessARes.json()) as {
      allowRecovery: boolean;
      capacity: { maxDatabases: number; availableSlots: number };
    };
    assert.equal(sessABody.allowRecovery, false);
    assert.equal(sessABody.capacity.maxDatabases, 1);

    // 2. Disallowed localhost Origin in production receives NO CORS allow header
    const badCorsRes = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: 'http://localhost:3000' }
    });
    assert.equal(badCorsRes.headers.get('access-control-allow-origin'), null);

    // 3. User A provisions DB #1
    const createARes = await fetch(`${baseUrl}/api/databases`, {
      method: 'POST',
      headers: { Cookie: cookieA, 'X-Forwarded-For': '10.0.0.1' }
    });
    assert.equal(createARes.status, 201);
    const createdA = (await createARes.json()) as { dbId: string };
    assert.ok(createdA.dbId);

    // 4. GET /api/health MUST NOT expose active dbIds or mcHost
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.ok, true);
    assert.equal(health.activeDatabases, 1);
    assert.equal(health.atCapacity, true);
    assert.equal('databases' in health, false);
    assert.equal('mcHost' in health, false);
    assert.equal(JSON.stringify(health).includes(createdA.dbId), false);

    // 5. Same IP clearing cookies gets blocked by IP_DB_LIMIT (429)
    const freshSameIpRes = await fetch(`${baseUrl}/api/databases`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '10.0.0.1' }
    });
    assert.equal(freshSameIpRes.status, 429);
    const sameIpErr = (await freshSameIpRes.json()) as { code: string };
    assert.equal(sameIpErr.code, 'IP_DB_LIMIT');

    // 6. Different IP hits global capacity -> 503 AT_CAPACITY (never raw 500)
    const sessBRes = await fetch(`${baseUrl}/api/session`, {
      headers: { 'X-Forwarded-For': '10.0.0.2' }
    });
    const cookieB = extractCookiePair(sessBRes.headers.get('set-cookie'));
    const createBRes = await fetch(`${baseUrl}/api/databases`, {
      method: 'POST',
      headers: { Cookie: cookieB, 'X-Forwarded-For': '10.0.0.2' }
    });
    assert.equal(createBRes.status, 503);
    const capErr = (await createBRes.json()) as { code: string };
    assert.equal(capErr.code, 'AT_CAPACITY');
    assert.ok(createBRes.headers.get('retry-after'));

    // 7. User B cannot access, command, export, reconstruct, or delete User A's DB (403)
    for (const [method, path] of [
      ['GET', `/api/databases/${createdA.dbId}`],
      ['POST', `/api/databases/${createdA.dbId}/command`],
      ['POST', `/api/databases/${createdA.dbId}/reconstruct`],
      ['GET', `/api/databases/${createdA.dbId}/export?format=json`],
      ['DELETE', `/api/databases/${createdA.dbId}`]
    ] as const) {
      const r = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Cookie: cookieB,
          'Content-Type': 'application/json',
          'x-redisnt-session': 'forged-header-attempt'
        },
        body: method === 'POST' ? JSON.stringify({ command: 'PING' }) : undefined
      });
      assert.equal(r.status, 403, `Expected 403 on foreign ${method} ${path}, got ${r.status}`);
    }

    // 8. Tampered or missing cookie returns 401
    const unauthRes = await fetch(`${baseUrl}/api/databases/${createdA.dbId}`, {
      headers: { Cookie: `${config.sessionCookieName}=s%3Afake.invalidsignature` }
    });
    assert.equal(unauthRes.status, 401);

    // 9. Recovery endpoint blocked by default (403 RECOVERY_DISABLED)
    const recBlocked = await fetch(`${baseUrl}/api/databases/recover`, {
      method: 'POST',
      headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ regionIndex: 0 })
    });
    assert.equal(recBlocked.status, 403);

    // 10. Command rate limiting for owner (limit=3 -> 4th returns 429 RATE_LIMITED)
    for (let i = 0; i < 3; i++) {
      const okCmd = await fetch(`${baseUrl}/api/databases/${createdA.dbId}/command`, {
        method: 'POST',
        headers: {
          Cookie: cookieA,
          'Content-Type': 'application/json',
          'X-Forwarded-For': '10.0.0.1'
        },
        body: JSON.stringify({ command: 'PING' })
      });
      assert.equal(okCmd.status, 200);
    }
    const rlCmd = await fetch(`${baseUrl}/api/databases/${createdA.dbId}/command`, {
      method: 'POST',
      headers: {
        Cookie: cookieA,
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.1'
      },
      body: JSON.stringify({ command: 'PING' })
    });
    assert.equal(rlCmd.status, 429);
    assert.equal(((await rlCmd.json()) as { code: string }).code, 'RATE_LIMITED');

    // 11. WebSocket rejects disallowed origin (403), missing cookie (401), and foreign dbId (403)
    const expectWsStatus = (url: string, headers: Record<string, string>, expectedStatus: number) =>
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(url, { headers });
        ws.on('unexpected-response', (_req, res) => {
          assert.equal(res.statusCode, expectedStatus);
          ws.terminate();
          resolve();
        });
        ws.on('open', () => {
          ws.terminate();
          reject(new Error(`Expected WS reject ${expectedStatus}, but connection opened`));
        });
        ws.on('error', () => {
          // expected when unexpected-response fires
        });
      });

    await expectWsStatus(
      `${wsBaseUrl}?dbId=${createdA.dbId}`,
      { Origin: 'http://localhost:3000', Cookie: cookieA },
      403
    );
    await expectWsStatus(
      `${wsBaseUrl}?dbId=${createdA.dbId}`,
      { Origin: 'https://redisnt.example.com' },
      401
    );
    await expectWsStatus(
      `${wsBaseUrl}?dbId=${createdA.dbId}`,
      { Origin: 'https://redisnt.example.com', Cookie: cookieB },
      403
    );

    // 12. Owner with valid Origin + signed cookie connects cleanly to WS and receives snapshot!
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}?dbId=${createdA.dbId}`, {
        headers: { Origin: 'https://redisnt.example.com', Cookie: cookieA }
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string; payload: { dbId: string } };
        assert.equal(msg.type, 'snapshot');
        assert.equal(msg.payload.dbId, createdA.dbId);
        ws.close();
        resolve();
      });
      ws.on('error', reject);
    });
  } finally {
    dbManager.stop();
    gateway.wss.close();
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
});
