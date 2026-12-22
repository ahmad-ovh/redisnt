# Redisn't

**Redis, but it's Minecraft's problem now.**

Redisn't is a from-scratch implementation of Redis (inspired by the [CodeCrafters Redis challenge](https://app.codecrafters.io/courses/redis/overview)) where **Minecraft chests, barrels, and items are the actual authoritative storage medium**, operated physically by autonomous Creative-mode [Mineflayer](https://github.com/PrismarineJS/mineflayer) workers and exposed through an interactive 3D web playground.

> **Zero Minecraft plugins. Zero mods. Zero hidden SQL/Redis/filesystem database.**
> Kill the Node.js engine process, restart it from scratch, and the workers walk the room, open every chest and barrel, and reconstruct 100% of your database directly from the Minecraft world.

---

## Architecture Overview

```text
                        USERS (Browser / redis-cli)
                             |                |
                       HTTPS / WSS        TCP :6379
                             v                |
                    VERCEL FRONTEND           |
                   (apps/web Next.js)         |
                    - 3D Three.js View        |
                    - Point X & Top-Down      |
                    - RESP2 Terminal          |
                    - Chest Slot Inspector    |
                             |                |
                             v                v
                     PERSONAL VPS ENGINE (apps/engine)
               +------------------------------------------+
               |  RESP2 Parser & Redis Command Executor   |
               |  FNV-1a Hash Bucketer & Lock Manager     |
               |  Anonymous Sessions & Daily Reclamation  |
               |  Pooled Self-OP'ing Mineflayer Workers   |
               +------------------------------------------+
                                    |
                           Minecraft Protocol
                                    v
                  VANILLA / PAPERMC 1.20.4 (Zero Plugins)
               +------------------------------------------+
               |  Isolated Open-Wall Warehouse Regions    |
               |  6 Hash-Bucket Chests (Strings / Ints)   |
               |  2 List Chests | 2 Hash Barrels          |
               |  2 Set Chests  | META & OVERFLOW Chests  |
               +------------------------------------------+
```

### Honest Distinction: Physical Storage vs. Visualization

| Layer | Responsibility | Authoritative Data? |
| :--- | :--- | :---: |
| **Minecraft Server (PaperMC / Vanilla 1.20.4, zero plugins)** | Holds every physical room, chest, barrel, and item NBT record in world region files. | **YES** |
| **Mineflayer Workers (`redisnt_1..N`)** | Connect as real Creative-mode players, build open-wall rooms live, walk to containers, open them, transfer items via vanilla `WindowClick` packets, and inspect inventories. | Reads/writes MC |
| **Node.js Engine (`apps/engine`)** | Runs RESP2 parsing, Redis command semantics, per-container mutex locks, worker pooling, and ephemeral runtime index (fully discardable and reconstructible from Minecraft). | **NO** |
| **Web Playground (`apps/web`)** | Renders real block placements, real worker coordinates, real chest open/close states, and real decoded chest slots over WebSockets. Never fabricates operations. | **NO** |

---

## Physical Storage Mapping (Not Just Books!)

Every Redis data structure maps to visually distinct vanilla 1.20.4 containers and items using standard `display.Name` and `display.Lore` NBT (with `writable_book` reserved strictly for large-value overflow):

| Redis Data Type | Physical Container | Minecraft Item | Visual Behavior |
| :--- | :--- | :--- | :--- |
| **String** (≤ 3 KB) | `bucket-0..5` (Chests) | `paper` | Key as item name, value + metadata in lore |
| **Integer / Counter** (`INCR`/`DECR`) | `bucket-0..5` (Chests) | `gold_nugget` | Stack count (1–64) mirrors small counts; exact int in lore |
| **Large String** (> 3 KB) | `overflow-0` + `bucket-0..5` | `writable_book` + `compass` | Compass pointer in bucket → Book & Quill pages in overflow chest |
| **List** (`LPUSH`/`RPUSH`/...) | `list-0..1` (Chests) | `emerald` | One emerald per element, ordered by sequence ID |
| **Hash** (`HSET`/`HGET`/...) | `hash-0..1` (**Barrels**) | `name_tag` | Visually distinct barrels holding one Name Tag per `field → value` |
| **Set** (`SADD`/`SMEMBERS`/...) | `set-0..1` (Chests) | `amethyst_shard` | One amethyst shard per unique member |
| **Database Manifest** | `meta-0` (Chest) | `filled_map` | Stores `dbId`, `regionIndex`, timestamps, and schema version |

---

## Quickstart (Windows PowerShell First)

### Prerequisites
* **Node.js 20+** and **npm**
* **Java 17** (required for PaperMC / Vanilla Minecraft 1.20.4)

### 1. Clone, Install, and Configure
```powershell
git clone https://github.com/YOUR_USERNAME/redisnt.git
cd redisnt
Copy-Item .env.example .env
npm install
npm run build
```

### 2. Start Local PaperMC 1.20.4 (Zero Plugins)
```powershell
# Terminal 1 — downloads PaperMC 1.20.4 into gitignored .mc-server/ and starts it
.\scripts\mc-server.ps1 start
```
*(macOS / Linux: `npm run mc:start`)*

### 3. Start the Engine and Web Playground
```powershell
# Terminal 2 — Node.js RESP2 Engine + Mineflayer Worker Pool (HTTP :4000, TCP RESP2 :6379)
npm run dev:engine

# Terminal 3 — Next.js 3D Playground (http://localhost:3000)
npm run dev:web
```

Open **http://localhost:3000**, click **Create My Minecraft Database**, and watch 3 Mineflayer workers physically build your open-wall warehouse live.

You can also connect directly with standard `redis-cli` once a database is provisioned:
```powershell
redis-cli -h 127.0.0.1 -p 6379 SET username "Ahmad"
redis-cli -h 127.0.0.1 -p 6379 GET username
```

---

## Supported Redis Commands

| Category | Commands |
| :--- | :--- |
| **Server & Protocol** | `PING`, `ECHO`, `INFO`, `DBSIZE`, `COMMAND` (real RESP2 parser & encoder) |
| **Keys & Expiry** | `DEL`, `EXISTS`, `KEYS` (glob), `TYPE`, `EXPIRE`, `TTL`, `PTTL` |
| **Strings & Counters** | `SET` (`EX`, `PX`, `NX`, `XX`), `GET`, `MSET` (parallel 3-worker writes), `MGET`, `INCR`, `DECR` |
| **Lists** | `LPUSH`, `RPUSH`, `LPOP`, `RPOP`, `LRANGE`, `LLEN` |
| **Hashes** | `HSET`, `HGET`, `HDEL`, `HGETALL`, `HKEYS` |
| **Sets** | `SADD`, `SREM`, `SMEMBERS`, `SISMEMBER`, `SCARD` |
| **Transactions** | `MULTI`, `EXEC`, `DISCARD` |

See [`docs/commands.md`](docs/commands.md) for full details and Redis-vs-Minecraft behavioral notes.

---

## Honest Limitations & Performance Characteristics

Redisn't is a database engineering demonstration, not a drop-in replacement for in-memory Redis:
* **Physical latency:** Every read and write physically navigates a Mineflayer worker to a container, opens it, inspects/transfers slots, and closes it (~250–1,200 ms per command depending on worker travel distance).
* **Per-container capacity:** Each standard chest or barrel holds 27 slots (6 hash-bucket chests = 162 direct key slots per ephemeral database; 54 list element slots; 54 hash field slots; 54 set member slots; 27 large-book overflow slots).
* **Offline-mode security:** Running multiple bots without buying individual Mojang accounts requires `online-mode=false`. In production (e.g., Aternos or a dedicated host), keep the Minecraft server hostname strictly in private VPS `.env` variables and enable `white-list=true`. See [`docs/deployment.md`](docs/deployment.md).
* **Chunk durability:** Minecraft flushes chunks to disk periodically and on `/save-all`; sudden hard crashes of the Minecraft server process can lose unsaved in-memory chunk ticks.

---

## Documentation

* [`docs/architecture.md`](docs/architecture.md) — Storage encoding, room geometry (`point_x` & Top-Down view), locking, worker pool, and cold recovery
* [`docs/commands.md`](docs/commands.md) — Command reference, RESP2 examples, and Redis fidelity notes
* [`docs/getting-started.md`](docs/getting-started.md) — Local Windows/Linux setup and live end-to-end verification guide
* [`docs/deployment.md`](docs/deployment.md) — Production deployment on Vercel + VPS + Aternos / Paid PaperMC
* [`docs/custom-textures.md`](docs/custom-textures.md) — Swapping in a custom Minecraft resource pack
* [`CONTRIBUTING.md`](CONTRIBUTING.md) — Contributor guidelines and architectural invariants

---

## Roadmap

* Shulker-box cold-storage overflow tier (physical unpack/repack workbench pad)
* Streams (`XADD`, `XRANGE`) and Sorted Sets (`ZADD`, `ZRANGE`)
* Optional physical Write-Ahead Log (`WAL`) chest for multi-container crash atomicity
* Multi-region automatic startup discovery scan

---

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [`LICENSE`](LICENSE).
