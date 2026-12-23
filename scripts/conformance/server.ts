/**
 * Serves the engine over RESP with simulated workers that never wait, so a conformance run
 * measures semantics rather than Minecraft walking speed.
 *
 *   npx tsx scripts/conformance/server.ts [port=6399]
 */
import { buildRoomBlueprint } from '@redisnt/shared';
import { RedisDatabase } from '../../apps/engine/src/redis/databaseInstance.js';
import { startTcpRespServer } from '../../apps/engine/src/server/tcpRespServer.js';
import { SimulatedWorkerPool } from '../../apps/engine/src/simulation/simulatedWorkerPool.js';

const DAY_MS = 86_400_000;

const port = Number(process.argv[2] ?? 6399);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error(`Not a TCP port: ${process.argv[2]}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const now = Date.now();
  const database = new RedisDatabase({
    dbId: 'conformance',
    regionIndex: 0,
    blueprint: buildRoomBlueprint(0),
    createdAt: now,
    expiresAt: now + DAY_MS,
    driver: new SimulatedWorkerPool({ speed: Infinity })
  });
  await database.provision();

  // The TCP server only reads these fields and only calls this method; the full config and
  // session manager would drag in HTTP, cookies and a real Minecraft connection.
  type ServerArgs = Parameters<typeof startTcpRespServer>;
  const config = { respTcpEnabled: true, respTcpHost: '127.0.0.1', respTcpPort: port } as ServerArgs[0];
  const databases = { getDefaultDatabase: () => database } as unknown as ServerArgs[1];
  startTcpRespServer(config, databases);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
