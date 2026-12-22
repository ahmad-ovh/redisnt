# `@redisnt/engine`

The VPS-ready Node.js + TypeScript Redis database engine backed physically by Creative-mode Mineflayer workers operating on PaperMC / Vanilla Minecraft 1.20.4.

## Inside the Engine

* **RESP2 Codec (`src/resp/codec.ts`)** — Binary-safe streaming parser & serializer supporting pipelining and inline commands.
* **Vanilla NBT Item Storage (`src/storage/itemCodec.ts`)** — Encodes Redis records into visually distinct 1.20.4 items (`paper`, `gold_nugget`, `emerald`, `name_tag`, `amethyst_shard`, `writable_book`, `filled_map`, `compass`) using readable `display.Name` + `display.Lore` NBT.
* **Per-Container Locking (`src/storage/lockManager.ts`)** — Prevents concurrent chest corruption while allowing parallel execution across separate containers (e.g., 3-worker `MSET`).
* **Collision-Aware Worker Pool (`src/minecraft/workerPool.ts`)** — Pooled self-OP'ing workers (`redisnt_1..N`, 3 leased per active DB, idle disconnect), two-stage Creative-flight floor-first construction, A\* floor routing + real Minecraft WASD walking (zero in-room teleports), rest-bay returns, and two-phase vanilla `WindowClick` slot transfers.
* **Gateways (`src/server/`)** — HTTP REST API + 20 Hz WebSocket event stream (`/ws?dbId=...`), anonymous `HttpOnly` cookie sessions, 24-hour region reclamation, JSON/RESP export, and optional TCP RESP2 (`:6379`) for `redis-cli`.

## Scripts (Windows PowerShell)

```powershell
npm run dev --workspace=@redisnt/engine
npm run build --workspace=@redisnt/engine
npm run test --workspace=@redisnt/engine
```

## HTTP API

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Engine health, Minecraft target & active databases |
| `GET` | `/api/session` | Creates/returns anonymous cookie session & DB snapshot |
| `POST` | `/api/databases?async=true` | Provisions a new isolated warehouse (live 3-worker build) |
| `POST` | `/api/databases/recover` | Cold-reconstructs an existing `regionIndex` straight from Minecraft |
| `POST` | `/api/databases/:dbId/command` | Runs a Redis command (`{ command: "SET a b" }` or `{ argv: [...] }`) |
| `GET` | `/api/databases/:dbId/containers/:id` | Dispatches a worker to physically inspect a chest/barrel |
| `POST` | `/api/databases/:dbId/reconstruct` | Clears in-memory directory and rebuilds from Minecraft |
| `GET` | `/api/databases/:dbId/export?format=json\|resp` | Exports authoritative data as JSON or raw RESP2 |
| `DELETE` | `/api/databases/:dbId` | Reclaims the database region in Minecraft |
