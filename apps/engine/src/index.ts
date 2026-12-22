import { loadConfig } from './config.js';
import { MineflayerWorkerPool } from './minecraft/workerPool.js';
import { DatabaseManager } from './server/sessionManager.js';
import { startHttpWsGateway } from './server/httpWsServer.js';
import { startTcpRespServer } from './server/tcpRespServer.js';

async function main() {
  const config = loadConfig();
  console.log(
    `[redisnt-engine] Booting (MC=${config.mcHost}:${config.mcPort} v${config.mcVersion}, pool=${config.mcMaxWorkers}, perDb=${config.mcWorkersPerDb})`
  );

  const workerPool = new MineflayerWorkerPool(config);
  const dbManager = new DatabaseManager(config, workerPool);
  const { server, wss } = startHttpWsGateway(config, dbManager, workerPool);
  const tcpServer = startTcpRespServer(config, dbManager);

  const shutdown = async (signal: string) => {
    console.log(`[redisnt-engine] Received ${signal}, shutting down cleanly...`);
    dbManager.stop();
    await workerPool.saveWorld().catch(() => {});
    await workerPool.shutdown();
    wss.close();
    server.close();
    tcpServer?.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[redisnt-engine] Fatal startup error:', err);
  process.exit(1);
});
