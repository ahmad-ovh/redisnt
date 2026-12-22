import net from 'node:net';
import crypto from 'node:crypto';
import type { EngineConfig } from '../config.js';
import { encodeResp, respError, RespStreamParser } from '../resp/codec.js';
import type { DatabaseManager } from './sessionManager.js';

/**
 * Optional raw TCP RESP2 server (default 127.0.0.1:6379) so standard `redis-cli`
 * can talk directly to the active Minecraft-backed Redis database!
 */
export function startTcpRespServer(config: EngineConfig, dbManager: DatabaseManager): net.Server | null {
  if (!config.respTcpEnabled) return null;

  const server = net.createServer((socket) => {
    const clientId = `tcp-${crypto.randomBytes(4).toString('hex')}`;
    const parser = new RespStreamParser();
    let queue = Promise.resolve();

    socket.on('data', (chunk) => {
      let commands: string[][];
      try {
        commands = parser.push(chunk);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'ERR protocol error';
        socket.write(encodeResp(respError(msg)));
        return;
      }

      for (const argv of commands) {
        queue = queue.then(async () => {
          const db = dbManager.getDefaultDatabase();
          if (!db) {
            socket.write(
              encodeResp(respError('ERR no active Minecraft database provisioned yet. Create one in the playground first.'))
            );
            return;
          }
          try {
            const { resp } = await db.executeArgv(argv, clientId);
            if (!socket.destroyed) {
              socket.write(encodeResp(resp));
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!socket.destroyed) {
              socket.write(encodeResp(respError(`ERR ${msg}`)));
            }
          }
        });
      }
    });

    socket.on('error', () => {
      // ignore abrupt client disconnects
    });
  });

  server.listen(config.respTcpPort, config.respTcpHost, () => {
    console.log(`[resp-tcp] Listening on ${config.respTcpHost}:${config.respTcpPort} (redis-cli compatible)`);
  });

  return server;
}
