# `@redisnt/engine`

The VPS-ready Node.js + TypeScript Redis database engine backed physically by Creative-mode Mineflayer workers operating on PaperMC / Vanilla Minecraft 1.20.4.

## Inside the Engine

* **RESP2 and RESP3 Codec (`src/resp/codec.ts`)** — Binary-safe streaming parser & serializer supporting pipelining and inline commands.
* **Vanilla NBT Item Storage (`src/storage/itemCodec.ts`)** — Encodes Redis records into visually distinct 1.20.4 items (`paper`, `gold_nugget`, `emerald`, `name_tag`, `amethyst_shard`, `experience_bottle`, `echo_shard`, `writable_book`, `written_book`, `filled_map`, `compass`) using readable `display.Name` + `display.Lore` NBT.
* **Commands (`src/redis/commands/`)** — 210 Redis commands, compared with Redis 7.0.15 by [`scripts/conformance`](../../scripts/conformance).
* **Transactions & Locking (`src/redis/transaction.ts`, `src/storage/resourceLocks.ts`)** — Every command locks its keys and chests, runs on what the bots read, and commits as a whole.
* **Journal (`src/storage/journal.ts`)** — A change to several items goes into a `written_book` in the journal barrel first, so a crash halfway is finished on the next start.
* **Lua (`src/lua/`)** — A Lua 5.1 virtual machine for `EVAL`, with `cjson`, `cmsgpack`, `struct` and `bit`.
* **Collision-Aware Worker Pool (`src/minecraft/workerPool.ts`)** — Pooled self-OP'ing workers (`redisnt_1..N`, 3 leased per active DB, idle disconnect), two-stage Creative-flight floor-first construction, A\* floor routing + real Minecraft WASD walking (zero in-room teleports), rest-bay returns, and two-phase vanilla `WindowClick` slot transfers.
* **Gateways (`src/server/`)** — HTTP REST API + 20 Hz WebSocket event stream (`/ws?dbId=...`), anonymous `HttpOnly` cookie sessions, 24-hour region reclamation, JSON/RESP export, and optional TCP (RESP2 and RESP3, `:6379`) for `redis-cli`.

## Scripts

```bash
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
| `GET` | `/api/databases/:dbId/export?format=json\|resp` | Exports authoritative data as JSON or raw RESP |
| `DELETE` | `/api/databases/:dbId` | Reclaims the database region in Minecraft |
