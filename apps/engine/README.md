# `@redisnt/engine`

VPS-ready Node.js + TypeScript Redis database engine backed physically by Mineflayer workers operating on a Vanilla / PaperMC 1.20.4 Minecraft server.

## Responsibilities

* **RESP2 Protocol (`src/resp/codec.ts`)**: Binary-safe RESP2 stream parser & encoder supporting pipelining and inline commands.
* **Physical Storage Codec (`src/storage/itemCodec.ts`)**: Encodes Redis records into visually distinct vanilla 1.20.4 items (`paper`, `gold_nugget`, `emerald`, `name_tag`, `amethyst_shard`, `writable_book`, `filled_map`, `compass`) using standard `display.Name` and `display.Lore` NBT.
* **Per-Container Mutex Locking (`src/storage/lockManager.ts`)**: Prevents concurrent manipulation of the same chest/barrel while enabling parallel execution across distinct containers (e.g., `MSET` across 3 workers).
* **Mineflayer Worker Pool (`src/minecraft/workerPool.ts`)**: Manages pooled self-OP'ing Creative workers (`redisnt_1..N`), on-demand leasing (3 per active DB), idle disconnect reaping, live room construction, and two-phase vanilla `WindowClick` slot transfers.
* **Gateways (`src/server/`)**:
  * HTTP REST API + WebSocket real-event stream (`/ws?dbId=...`)
  * Anonymous `HttpOnly` cookie session management + 24h region expiry/reclamation
  * Optional raw TCP RESP2 listener (`127.0.0.1:6379`) for `redis-cli`

## Scripts (Windows PowerShell)

```powershell
npm run dev --workspace=@redisnt/engine
npm run build --workspace=@redisnt/engine
npm run test --workspace=@redisnt/engine
```

## HTTP Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Engine health, Minecraft target, active databases |
| `GET` | `/api/session` | Returns/creates anonymous session cookie & current DB snapshot |
| `POST` | `/api/databases?async=true` | Provisions a new isolated Minecraft database (live 3-worker build) |
| `POST` | `/api/databases/recover` | Cold-reconstructs an existing `regionIndex` directly from Minecraft |
| `POST` | `/api/databases/:dbId/command` | Executes a Redis command (`{ command: "SET a b" }` or `{ argv: [...] }`) |
| `GET` | `/api/databases/:dbId/containers/:id` | Physically sends a worker to inspect a container in Minecraft |
| `POST` | `/api/databases/:dbId/reconstruct` | Clears in-memory directory and rebuilds from Minecraft containers |
| `GET` | `/api/databases/:dbId/export?format=json\|resp` | Exports authoritative data as JSON or raw RESP |
| `DELETE` | `/api/databases/:dbId` | Reclaims the database region in Minecraft |
