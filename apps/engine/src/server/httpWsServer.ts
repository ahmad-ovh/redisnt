import { toJson } from '../redis/bytes.js';
import crypto from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import express, { type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import type { ServerToClientMessage } from '@redisnt/shared';
import type { EngineConfig } from '../config.js';
import type { MineflayerWorkerPool } from '../minecraft/workerPool.js';
import type { DatabaseListener, RedisDatabase } from '../redis/databaseInstance.js';
import type { DatabaseManager } from './sessionManager.js';
import {
  CapacityError,
  RateLimitError,
  SlidingWindowRateLimiter,
  constantTimeEqual,
  extractSignedSessionFromCookieHeader,
  getClientIp,
  isOriginAllowed
} from './security.js';

export interface HttpWsGatewayOptions {
  /** Set false in unit tests to bind an ephemeral port or control listening manually. */
  autoListen?: boolean;
}

export function startHttpWsGateway(
  config: EngineConfig,
  dbManager: DatabaseManager,
  workerPool: Pick<MineflayerWorkerPool, 'onWorkerUpdate'>,
  options: HttpWsGatewayOptions = {}
): { app: express.Express; server: http.Server; wss: WebSocketServer } {
  const startedAt = Date.now();
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) {
    app.set('trust proxy', 1);
  }

  app.use(
    cors({
      origin: (origin, cb) => {
        if (isOriginAllowed(origin, config.corsOrigin, config.isProduction, false)) {
          return cb(null, true);
        }
        return cb(null, false);
      },
      credentials: true
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser(config.sessionSecret));

  const provisionLimiter = new SlidingWindowRateLimiter(
    config.rateLimitProvisionMax,
    config.rateLimitProvisionWindowMs
  );
  const commandIpLimiter = new SlidingWindowRateLimiter(
    config.rateLimitCommandMax,
    config.rateLimitCommandWindowMs
  );
  const commandSessionLimiter = new SlidingWindowRateLimiter(
    config.rateLimitCommandMax,
    config.rateLimitCommandWindowMs
  );

  function getSignedSession(req: Request): string | null {
    const raw = req.signedCookies?.[config.sessionCookieName];
    if (typeof raw === 'string' && raw.length >= 16) {
      return raw;
    }
    return null;
  }

  function ensureSignedSession(req: Request, res: Response): string {
    let sid = getSignedSession(req);
    if (!sid) {
      sid = crypto.randomBytes(24).toString('hex');
      res.cookie(config.sessionCookieName, sid, {
        signed: true,
        httpOnly: true,
        sameSite: config.sessionCookieSameSite,
        secure: config.sessionCookieSecure,
        domain: config.sessionCookieDomain,
        maxAge: config.dbTtlHours * 3600 * 1000
      });
    }
    return sid;
  }

  function isAdminRequest(req: Request): boolean {
    if (!config.adminApiToken) return false;
    const supplied = req.header('x-redisnt-admin-token');
    if (!supplied) return false;
    return constantTimeEqual(supplied, config.adminApiToken);
  }

  function sendError(res: Response, err: unknown): void {
    if (err instanceof CapacityError) {
      res.setHeader('Retry-After', String(err.retryAfterSec));
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        retryAfterSec: err.retryAfterSec,
        capacity: dbManager.getCapacitySnapshot()
      });
      return;
    }
    if (err instanceof RateLimitError) {
      res.setHeader('Retry-After', String(err.retryAfterSec));
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        retryAfterSec: err.retryAfterSec
      });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg, code: 'INTERNAL_ERROR' });
  }

  function enforceCommandRateLimit(req: Request, res: Response, sessionId: string): boolean {
    const ip = getClientIp(req, config.trustProxy);
    const ipCheck = commandIpLimiter.consume(`cmd:ip:${ip}`);
    if (!ipCheck.allowed) {
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      res.status(429).json({
        error: `Too many commands — slow down and retry in ${ipCheck.retryAfterSec}s.`,
        code: 'RATE_LIMITED',
        retryAfterSec: ipCheck.retryAfterSec
      });
      return false;
    }
    const sessCheck = commandSessionLimiter.consume(`cmd:sid:${sessionId}`);
    if (!sessCheck.allowed) {
      res.setHeader('Retry-After', String(sessCheck.retryAfterSec));
      res.status(429).json({
        error: `Too many commands — slow down and retry in ${sessCheck.retryAfterSec}s.`,
        code: 'RATE_LIMITED',
        retryAfterSec: sessCheck.retryAfterSec
      });
      return false;
    }
    return true;
  }

  function requireOwnedDatabase(
    req: Request,
    res: Response
  ): { db: RedisDatabase; sessionId: string } | null {
    const sessionId = getSignedSession(req);
    const admin = isAdminRequest(req);
    if (!sessionId && !admin) {
      res.status(401).json({
        error: 'Valid session cookie required.',
        code: 'UNAUTHORIZED'
      });
      return null;
    }

    const rawDbId = req.params.dbId;
    const dbId = Array.isArray(rawDbId) ? rawDbId[0] : rawDbId;
    const db = dbManager.getDatabase(dbId);
    if (!db) {
      res.status(404).json({ error: 'Database not found', code: 'NOT_FOUND' });
      return null;
    }

    if (!admin && !dbManager.isSessionOwner(sessionId, dbId)) {
      res.status(403).json({
        error: 'Forbidden: you do not have access to this database.',
        code: 'FORBIDDEN'
      });
      return null;
    }

    return { db, sessionId: sessionId ?? 'admin' };
  }

  // Public health endpoint — aggregate capacity counts only (NEVER exposes active dbIds or host info)
  app.get('/api/health', (_req, res) => {
    const capacity = dbManager.getCapacitySnapshot();
    res.json({
      ok: true,
      mcVersion: config.mcVersion,
      respTcpEnabled: config.respTcpEnabled,
      activeDatabases: capacity.activeDatabases,
      maxDatabases: capacity.maxDatabases,
      availableSlots: capacity.availableSlots,
      atCapacity: capacity.atCapacity,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
    });
  });

  // Current anonymous session (mints signed HttpOnly cookie) & associated database + capacity state
  app.get('/api/session', (req, res) => {
    const sessionId = ensureSignedSession(req, res);
    const db = dbManager.getDatabaseForSession(sessionId);
    res.json({
      hasDatabase: Boolean(db),
      dbId: db?.dbId ?? null,
      snapshot: db ? db.getSnapshot() : null,
      allowRecovery: config.allowPublicRecovery,
      capacity: dbManager.getCapacitySnapshot()
    });
  });

  // Provision a new isolated Minecraft database (triggers live 3-worker construction!)
  app.post('/api/databases', async (req, res) => {
    const sessionId = ensureSignedSession(req, res);
    const clientIp = getClientIp(req, config.trustProxy);

    try {
      const existing = dbManager.getDatabaseForSession(sessionId);
      if (existing && existing.status !== 'expired') {
        return res.json({
          dbId: existing.dbId,
          snapshot: existing.getSnapshot(),
          capacity: dbManager.getCapacitySnapshot()
        });
      }

      // Per-IP provisioning rate limit (skip for explicit admin token)
      if (!isAdminRequest(req)) {
        const rl = provisionLimiter.consume(`prov:ip:${clientIp}`);
        if (!rl.allowed) {
          throw new RateLimitError(
            `Too many database builds from this network — please retry in ${rl.retryAfterSec}s.`,
            rl.retryAfterSec
          );
        }
      }

      // Reserve synchronously (validates capacity & per-IP active-DB cap before spawning)
      const { db, isNew } = dbManager.reserveDatabaseForSession(sessionId, clientIp);
      if (!isNew) {
        return res.json({
          dbId: db.dbId,
          snapshot: db.getSnapshot(),
          capacity: dbManager.getCapacitySnapshot()
        });
      }

      // Async provisioning lets the browser subscribe via WS and watch bots build live
      if (req.query.async === 'true') {
        void db.provision().catch((err) => {
          console.error(`[api] async provision error for ${db.dbId}:`, err);
          db.status = 'error';
          dbManager.cleanupFailedReservation(db.dbId, sessionId);
        });
        return res.status(202).json({
          dbId: db.dbId,
          snapshot: db.getSnapshot(),
          capacity: dbManager.getCapacitySnapshot()
        });
      }

      try {
        await db.provision();
      } catch (err) {
        dbManager.cleanupFailedReservation(db.dbId, sessionId);
        throw err;
      }

      res.status(201).json({
        dbId: db.dbId,
        snapshot: db.getSnapshot(),
        capacity: dbManager.getCapacitySnapshot()
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Cold-recover an existing Minecraft region (gated behind ALLOW_PUBLIC_RECOVERY or ADMIN_API_TOKEN)
  app.post('/api/databases/recover', async (req, res) => {
    if (!config.allowPublicRecovery && !isAdminRequest(req)) {
      return res.status(403).json({
        error: 'Region recovery is disabled on this public instance.',
        code: 'RECOVERY_DISABLED'
      });
    }

    const sessionId = ensureSignedSession(req, res);
    const clientIp = getClientIp(req, config.trustProxy);
    const regionIndex = Number(req.body?.regionIndex ?? 0);
    if (!Number.isInteger(regionIndex) || regionIndex < 0) {
      return res.status(400).json({ error: 'Invalid regionIndex', code: 'BAD_REQUEST' });
    }

    try {
      const db = await dbManager.recoverRegion(regionIndex, sessionId, clientIp);
      res.json({
        dbId: db.dbId,
        recoveredKeys: db.getKeySummaries().length,
        snapshot: db.getSnapshot(),
        capacity: dbManager.getCapacitySnapshot()
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Fetch full database snapshot (owner only)
  app.get('/api/databases/:dbId', (req, res) => {
    const owned = requireOwnedDatabase(req, res);
    if (!owned) return;
    res.json(owned.db.getSnapshot());
  });

  // Execute a Redis command (owner only + rate limited)
  app.post('/api/databases/:dbId/command', async (req, res) => {
    const owned = requireOwnedDatabase(req, res);
    if (!owned) return;
    if (!isAdminRequest(req) && !enforceCommandRateLimit(req, res, owned.sessionId)) return;

    if (owned.db.status !== 'ready') {
      return res.status(409).json({
        error: `Database is currently ${owned.db.status}`,
        code: 'NOT_READY'
      });
    }

    try {
      const { command, argv } = req.body as { command?: string; argv?: string[] };
      const outcome = Array.isArray(argv)
        ? await owned.db.executeArgv(argv, owned.sessionId)
        : await owned.db.executeCli(String(command ?? ''), owned.sessionId);

      res.json({
        ok: outcome.trace.ok,
        formatted: outcome.trace.formattedResult,
        resp: toJson(outcome.resp),
        trace: outcome.trace,
        keys: owned.db.getKeySummaries()
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Physically inspect a specific chest/barrel in Minecraft (owner only + rate limited)
  app.get('/api/databases/:dbId/containers/:containerId', async (req, res) => {
    const owned = requireOwnedDatabase(req, res);
    if (!owned) return;
    if (!isAdminRequest(req) && !enforceCommandRateLimit(req, res, owned.sessionId)) return;

    try {
      const rawContainerId = req.params.containerId;
      const containerId = Array.isArray(rawContainerId) ? rawContainerId[0] : rawContainerId;
      const snap = await owned.db.inspectContainer(containerId);
      res.json(snap);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Trigger cold reconstruction from Minecraft on demand (owner only + rate limited)
  app.post('/api/databases/:dbId/reconstruct', async (req, res) => {
    const owned = requireOwnedDatabase(req, res);
    if (!owned) return;
    if (!isAdminRequest(req) && !enforceCommandRateLimit(req, res, owned.sessionId)) return;

    try {
      const summary = await owned.db.reconstructFromMinecraft();
      res.json({ ...summary, snapshot: owned.db.getSnapshot() });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Export database as JSON or raw RESP (owner only)
  app.get('/api/databases/:dbId/export', async (req, res) => {
    const owned = requireOwnedDatabase(req, res);
    if (!owned) return;
    const format = req.query.format === 'resp' ? 'resp' : 'json';

    try {
      const data = await owned.db.exportData(format);
      if (format === 'resp') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${owned.db.dbId}.resp"`);
      } else {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${owned.db.dbId}.json"`);
      }
      res.send(data);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Destroy / reset a user's database region (owner only)
  app.delete('/api/databases/:dbId', async (req, res) => {
    const owned = requireOwnedDatabase(req, res);
    if (!owned) return;

    try {
      const ok = await dbManager.destroyDatabase(owned.db.dbId);
      res.json({ deleted: ok, capacity: dbManager.getCapacitySnapshot() });
    } catch (err) {
      sendError(res, err);
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  const dbSubscriptions = new Map<string, Set<WebSocket>>();
  const attachedDbListeners = new Map<string, () => void>();

  function broadcastToDb(dbId: string, msg: ServerToClientMessage): void {
    const subs = dbSubscriptions.get(dbId);
    if (!subs || subs.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const ws of subs) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }

  function ensureDbHook(db: RedisDatabase): void {
    if (attachedDbListeners.has(db.dbId)) return;
    const listener: DatabaseListener = {
      onEvent: (event) => broadcastToDb(db.dbId, { type: 'operation_event', payload: event }),
      onTrace: (trace) => broadcastToDb(db.dbId, { type: 'command_trace', payload: trace }),
      onBlockPlaced: (block, placed, total) =>
        broadcastToDb(db.dbId, { type: 'block_placed', payload: { block, placed, total } }),
      onContainerUpdate: (snap) => broadcastToDb(db.dbId, { type: 'container_update', payload: snap }),
      onKeysUpdate: (keys) => broadcastToDb(db.dbId, { type: 'keys_update', payload: keys }),
      onStatusUpdate: (status, buildProgress) =>
        broadcastToDb(db.dbId, { type: 'status_update', payload: { status, buildProgress } })
    };
    const unsub = db.addListener(listener);
    attachedDbListeners.set(db.dbId, unsub);
  }

  // Forward real-time Mineflayer worker movement/status updates to subscribed clients
  workerPool.onWorkerUpdate((dbId, worker) => {
    broadcastToDb(dbId, { type: 'worker_update', payload: worker });
  });

  function rejectUpgrade(socket: Duplex, statusCode: number, statusText: string): void {
    socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    // 1. Validate WebSocket Origin (strict allowlist; required in production)
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isOriginAllowed(origin, config.corsOrigin, config.isProduction, config.isProduction)) {
      rejectUpgrade(socket, 403, 'Forbidden Origin');
      return;
    }

    // 2. Validate cryptographically signed HttpOnly session cookie
    const sessionId = extractSignedSessionFromCookieHeader(
      req.headers.cookie,
      config.sessionCookieName,
      config.sessionSecret
    );
    if (!sessionId) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    // 3. If dbId is in query params, enforce ownership before completing upgrade
    const requestedDbId = url.searchParams.get('dbId');
    if (requestedDbId && !dbManager.isSessionOwner(sessionId, requestedDbId)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, sessionId);
    });
  });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage, sessionId: string) => {
    const url = new URL(req.url ?? '/ws', `http://${req.headers.host ?? 'localhost'}`);
    let subscribedDbId: string | null = null;

    const attach = (dbId: string) => {
      if (!dbManager.isSessionOwner(sessionId, dbId)) {
        ws.send(
          JSON.stringify({
            type: 'error',
            payload: { message: 'Forbidden: you do not own this database.' }
          } satisfies ServerToClientMessage)
        );
        ws.close(4403, 'Forbidden');
        return;
      }

      if (subscribedDbId && subscribedDbId !== dbId) {
        dbSubscriptions.get(subscribedDbId)?.delete(ws);
      }
      subscribedDbId = dbId;
      let set = dbSubscriptions.get(dbId);
      if (!set) {
        set = new Set();
        dbSubscriptions.set(dbId, set);
      }
      set.add(ws);

      const db = dbManager.getDatabase(dbId);
      if (db) {
        ensureDbHook(db);
        ws.send(JSON.stringify({ type: 'snapshot', payload: db.getSnapshot() } satisfies ServerToClientMessage));
      } else {
        ws.send(JSON.stringify({ type: 'error', payload: { message: `Database ${dbId} not found` } }));
      }
    };

    const initialDbId = url.searchParams.get('dbId');
    if (initialDbId) attach(initialDbId);

    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString('utf8')) as { type?: string; dbId?: string };
        if (data.type === 'subscribe' && data.dbId) {
          attach(data.dbId);
        }
      } catch {
        // ignore malformed client frames
      }
    });

    ws.on('close', () => {
      if (subscribedDbId) {
        dbSubscriptions.get(subscribedDbId)?.delete(ws);
      }
    });
  });

  if (options.autoListen !== false) {
    server.listen(config.enginePort, config.engineHost, () => {
      console.log(
        `[engine] HTTP + WebSocket gateway listening on http://${config.engineHost}:${config.enginePort} (mode=${config.isProduction ? 'production' : 'development'})`
      );
    });
  }

  return { app, server, wss };
}
