import crypto from 'node:crypto';
import http from 'node:http';
import express, { type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import type { ServerToClientMessage } from '@redisnt/shared';
import type { EngineConfig } from '../config.js';
import type { MineflayerWorkerPool } from '../minecraft/workerPool.js';
import type { DatabaseListener, RedisDatabase } from '../redis/databaseInstance.js';
import type { DatabaseManager } from './sessionManager.js';

export function startHttpWsGateway(
  config: EngineConfig,
  dbManager: DatabaseManager,
  workerPool: MineflayerWorkerPool
): { server: http.Server; wss: WebSocketServer } {
  const app = express();
  app.use(
    cors({
      origin: (origin, cb) => {
        // Allow configured origin(s) and local dev requests
        if (!origin) return cb(null, true);
        const allowed = config.corsOrigin.split(',').map((s) => s.trim());
        if (allowed.includes('*') || allowed.includes(origin) || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
          return cb(null, true);
        }
        return cb(null, false);
      },
      credentials: true
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser(config.sessionSecret));

  function ensureSession(req: Request, res: Response): string {
    const headerSid = req.header('x-redisnt-session');
    const cookieSid = req.cookies?.[config.sessionCookieName] as string | undefined;
    let sid = headerSid || cookieSid;
    if (!sid || sid.length < 8) {
      sid = crypto.randomBytes(16).toString('hex');
      res.cookie(config.sessionCookieName, sid, {
        httpOnly: true,
        sameSite: config.sessionCookieSecure ? 'none' : 'lax',
        secure: config.sessionCookieSecure,
        maxAge: config.dbTtlHours * 3600 * 1000
      });
    }
    return sid;
  }

  // Health & engine status
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mcHost: config.mcHost,
      mcPort: config.mcPort,
      mcVersion: config.mcVersion,
      databases: dbManager.listDatabases(),
      respTcpEnabled: config.respTcpEnabled,
      respTcpPort: config.respTcpPort
    });
  });

  // Current anonymous session & associated database (if any)
  app.get('/api/session', (req, res) => {
    const sessionId = ensureSession(req, res);
    const db = dbManager.getDatabaseForSession(sessionId);
    res.json({
      sessionId,
      hasDatabase: Boolean(db),
      dbId: db?.dbId ?? null,
      snapshot: db ? db.getSnapshot() : null
    });
  });

  // Provision a new isolated Minecraft database (triggers live 3-worker construction!)
  app.post('/api/databases', async (req, res) => {
    const sessionId = ensureSession(req, res);
    try {
      const existing = dbManager.getDatabaseForSession(sessionId);
      if (existing && existing.status !== 'expired') {
        return res.json({ dbId: existing.dbId, snapshot: existing.getSnapshot() });
      }

      // Start provisioning asynchronously if ?async=true so frontend can subscribe via WS and watch live building!
      if (req.query.async === 'true') {
        const dbPromise = dbManager.createDatabaseForSession(sessionId);
        // Wait briefly for DB registration before returning dbId
        await new Promise((r) => setTimeout(r, 80));
        const db = dbManager.getDatabaseForSession(sessionId);
        if (db) {
          dbPromise.catch((err) => {
            console.error(`[api] async provision error for ${db.dbId}:`, err);
            db.status = 'error';
          });
          return res.status(202).json({ dbId: db.dbId, snapshot: db.getSnapshot() });
        }
        const created = await dbPromise;
        return res.status(201).json({ dbId: created.dbId, snapshot: created.getSnapshot() });
      }

      const db = await dbManager.createDatabaseForSession(sessionId);
      res.status(201).json({ dbId: db.dbId, snapshot: db.getSnapshot() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Recover an existing Minecraft region directly from chests & barrels (cold boot recovery!)
  app.post('/api/databases/recover', async (req, res) => {
    const sessionId = ensureSession(req, res);
    const regionIndex = Number(req.body?.regionIndex ?? 0);
    if (!Number.isInteger(regionIndex) || regionIndex < 0) {
      return res.status(400).json({ error: 'Invalid regionIndex' });
    }
    try {
      const db = await dbManager.recoverRegion(regionIndex, sessionId);
      res.json({
        dbId: db.dbId,
        recoveredKeys: db.getKeySummaries().length,
        snapshot: db.getSnapshot()
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Fetch full database snapshot
  app.get('/api/databases/:dbId', (req, res) => {
    const db = dbManager.getDatabase(req.params.dbId);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    res.json(db.getSnapshot());
  });

  // Execute a Redis command (CLI string or argv array)
  app.post('/api/databases/:dbId/command', async (req, res) => {
    const sessionId = ensureSession(req, res);
    const db = dbManager.getDatabase(req.params.dbId);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    if (db.status !== 'ready') {
      return res.status(409).json({ error: `Database is currently ${db.status}` });
    }

    try {
      const { command, argv } = req.body as { command?: string; argv?: string[] };
      const outcome = Array.isArray(argv)
        ? await db.executeArgv(argv, sessionId)
        : await db.executeCli(String(command ?? ''), sessionId);

      res.json({
        ok: outcome.trace.ok,
        formatted: outcome.trace.formattedResult,
        resp: outcome.resp,
        trace: outcome.trace,
        keys: db.getKeySummaries()
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Physically inspect a specific chest/barrel in Minecraft
  app.get('/api/databases/:dbId/containers/:containerId', async (req, res) => {
    const db = dbManager.getDatabase(req.params.dbId);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    try {
      const snap = await db.inspectContainer(req.params.containerId);
      res.json(snap);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Trigger cold reconstruction from Minecraft on demand
  app.post('/api/databases/:dbId/reconstruct', async (req, res) => {
    const db = dbManager.getDatabase(req.params.dbId);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    try {
      const summary = await db.reconstructFromMinecraft();
      res.json({ ...summary, snapshot: db.getSnapshot() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Export database as JSON or raw RESP
  app.get('/api/databases/:dbId/export', async (req, res) => {
    const db = dbManager.getDatabase(req.params.dbId);
    if (!db) return res.status(404).json({ error: 'Database not found' });
    const format = req.query.format === 'resp' ? 'resp' : 'json';
    try {
      const data = await db.exportData(format);
      if (format === 'resp') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${db.dbId}.resp"`);
      } else {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${db.dbId}.json"`);
      }
      res.send(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Destroy / reset a user's database region
  app.delete('/api/databases/:dbId', async (req, res) => {
    try {
      const ok = await dbManager.destroyDatabase(req.params.dbId);
      res.json({ deleted: ok });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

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

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/ws', `http://${req.headers.host ?? 'localhost'}`);
    let subscribedDbId = url.searchParams.get('dbId');

    const attach = (dbId: string) => {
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

    if (subscribedDbId) attach(subscribedDbId);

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

  server.listen(config.enginePort, config.engineHost, () => {
    console.log(`[engine] HTTP + WebSocket gateway listening on http://${config.engineHost}:${config.enginePort}`);
  });

  return { server, wss };
}
