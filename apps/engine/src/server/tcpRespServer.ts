import net from 'node:net';
import type { EngineConfig } from '../config.js';
import { Session } from '../redis/session.js';
import type { RedisDatabase } from '../redis/databaseInstance.js';
import { encodeResp, respError, RespStreamParser, type RespValue } from '../resp/codec.js';
import type { DatabaseManager } from './sessionManager.js';

const NO_DATABASE = respError('ERR no active Minecraft database provisioned yet. Create one in the playground first.');

/**
 * The Redis port. Any Redis client or library can connect here and use the active database.
 */
export function startTcpRespServer(
  config: Pick<EngineConfig, 'respTcpEnabled' | 'respTcpHost' | 'respTcpPort'>,
  databases: Pick<DatabaseManager, 'getDefaultDatabase'>
): net.Server | null {
  if (!config.respTcpEnabled) return null;
  const sockets = new WeakMap<Session, net.Socket>();
  const server = net.createServer((socket) => serveClient(socket, databases, sockets));
  server.listen(config.respTcpPort, config.respTcpHost, () => {
    console.log(`[resp-tcp] Listening on ${config.respTcpHost}:${config.respTcpPort} (redis-cli compatible)`);
  });
  return server;
}

function serveClient(
  socket: net.Socket,
  databases: Pick<DatabaseManager, 'getDefaultDatabase'>,
  sockets: WeakMap<Session, net.Socket>
): void {
  socket.setNoDelay(true);
  const parser = new RespStreamParser();
  const send = (reply: RespValue) => {
    if (!socket.destroyed) socket.write(encodeResp(reply, session.protocol), 'latin1');
  };
  const session = new Session(`${socket.remoteAddress}:${socket.remotePort}`, send);
  sockets.set(session, socket);
  let db: RedisDatabase | undefined;

  const run = async (argv: string[]): Promise<void> => {
    if (session.closeAfterReply || session.closed) return;
    if (!db) {
      db = databases.getDefaultDatabase();
      if (!db) return send(NO_DATABASE);
      db.engine.connect(session);
      db.engine.onCloseSession = (closed) => sockets.get(closed)?.destroy();
    }
    const { resp, replied } = await db.execute(session, argv);
    if (replied) send(resp);
    if (session.closeAfterReply) socket.end();
  };

  // Replies must come back in the order the commands were sent.
  let queue = Promise.resolve();
  socket.on('data', (chunk) => {
    let commands: string[][] = [];
    let problem: string | null = null;
    try {
      commands = parser.push(chunk);
    } catch (err) {
      problem = err instanceof Error ? err.message : 'Protocol error';
    }
    for (const argv of commands) queue = queue.then(() => run(argv));
    if (problem !== null) {
      queue = queue.then(() => {
        send(respError(`ERR ${problem}`));
        socket.end();
      });
    }
  });
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    session.closed = true;
    db?.engine.disconnect(session);
  });
}
