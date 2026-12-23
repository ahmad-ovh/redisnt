<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/banners/readme.jpg" />
    <img src="docs/assets/banners/readme.webp" alt="Steve, Kai and Ari carry items between chests under a Redisn't sign made of red blocks" width="100%" />
  </picture>
</p>

<h1 align="center">Redisn't</h1>

<p align="center">
  <strong>Redis, but it's Minecraft's problem now.</strong><br/>
  A from-scratch Redis implementation where real Minecraft chests and barrels are the authoritative storage engine, operated physically by autonomous Mineflayer workers.
</p>

<p align="center">
  <a href="https://redisnt.ahmad.ovh"><strong>Try it live</strong></a> ·
  <a href="docs/getting-started.md">Quickstart</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/commands.md">Commands</a> ·
  <a href="docs/deployment.md">Deployment</a> ·
  <a href="LICENSE">AGPL-3.0</a>
</p>

---

> **Zero Minecraft plugins. Zero mods. Zero hidden database behind the curtain.**
> Kill the Node.js engine, boot it back up with empty RAM, and Steve, Kai & Ari literally walk around the room, open all 14 chests and barrels, and reconstruct 100% of your database directly from the Minecraft world.

<p align="center">
  <img src="docs/assets/playground-live.jpg" alt="Redisn't live 3D web playground with Steve, Kai, and Ari standing inside the open-wall Minecraft warehouse" width="100%" />
</p>

---

## Wait… How Is This Actually Real?

Inspired by the [CodeCrafters Redis challenge](https://app.codecrafters.io/courses/redis/overview), Redisn't splits cleanly into four honest layers — nothing is faked or pre-animated:

```mermaid
flowchart LR
    U["Browser / redis-cli"] -->|"HTTPS / WSS"| W["Next.js 3D Studio<br/>(apps/web · Vercel)"]
    U -->|"TCP :6379 (RESP2)"| E
    W -->|"Live Events & Commands"| E["Node.js Redis Engine<br/>(apps/engine · VPS)<br/>RESP2 · Locks · A* Workers"]
    E -->|"Mineflayer Protocol<br/>(Steve · Kai · Ari)"| M["PaperMC / Vanilla 1.20.4<br/>(Zero Plugins)<br/>Chests · Barrels · Item NBT"]
```

| Layer | What It Actually Does | Holds Authoritative Data? |
| :--- | :--- | :---: |
| **Minecraft 1.20.4 (Zero Plugins)** | Stores every room, chest, barrel, and item NBT record in world region files. | **YES** |
| **Mineflayer Workers (`Steve`, `Kai`, `Ari`)** | Connect as real Creative players, fly in to lay the floor, walk across aisles with collision avoidance, open lids, and move items via vanilla `WindowClick` packets. | Reads & writes MC |
| **Node.js Engine (`apps/engine`)** | Parses real RESP2 frames, runs Redis semantics, holds per-chest mutex locks, and keeps a disposable runtime index rebuilt from Minecraft on boot. | **NO** |
| **3D Studio (`apps/web`)** | Renders real block placements, real 20 Hz worker footsteps, real chest opens, and decoded slots — with both a plain-English **Simple** mode and a raw **RESP2 CLI**. | **NO** |

---

## What Your Data Looks Like Inside Minecraft

No boring wall of identical books. Every Redis structure maps to visually distinct vanilla 1.20.4 containers and items using readable `display.Name` + `display.Lore` NBT (`writable_book` is reserved strictly for values over 3 KB):

| Redis Type | Physical Container | Minecraft Item | Visual Twist |
| :--- | :--- | :--- | :--- |
| **String** (≤ 3 KB) | `bucket-0..5` (Chests) | `paper` | Key as the item tooltip name, value & TTL in lore |
| **Integer / Counter** | `bucket-0..5` (Chests) | `gold_nugget` | Stack size (1–64) grows live as you `INCR` |
| **Large String** (> 3 KB) | `overflow-0` + bucket | `writable_book` + `compass` | Compass in bucket points to Book & Quill pages in overflow |
| **List** | `list-0..1` (Chests) | `emerald` | One Emerald per element with monotonic `seq` ordering |
| **Hash** | `hash-0..1` (**Barrels**) | `name_tag` | Wooden barrels holding one Name Tag per `field → value` |
| **Set** | `set-0..1` (Chests) | `amethyst_shard` | One Amethyst Shard per unique member |
| **DB Manifest** | `meta-0` (Chest) | `filled_map` | Database ID, region index, expiry & schema version |

---

## Run It Locally in 3 Minutes

**Requirements:** Node.js 22.15+ and Java 17+ (for PaperMC 1.20.4). The same commands work on macOS and in Windows PowerShell.

```bash
git clone https://github.com/ahmad-ovh/redisnt.git
cd redisnt
cp .env.example .env
npm install
npm run build
```

*(Optional, recommended if you own Minecraft)* Extract official 1.20.4 block textures, chest/player skins, item PNGs, and `.ogg` sounds locally (gitignored):

```bash
npm run mc:assets
```

Now launch the three pieces in separate terminals:

```bash
# Terminal 1 — Downloads & runs local PaperMC 1.20.4 (zero plugins, online-mode=false)
npm run mc:start

# Terminal 2 — RESP2 Engine + Mineflayer Worker Pool (:4000 HTTP/WS, :6379 TCP)
npm run dev:engine

# Terminal 3 — Full-Bleed 3D Playground (http://localhost:3000)
npm run dev:web
```

**No Java or Minecraft handy?** Set `NEXT_PUBLIC_DEMO_MODE=true` in `.env` and run only Terminal 3. The browser then simulates the server and bots, running the same Redis engine.

Open **http://localhost:3000**, hit **Build My Database**, and watch Steve, Kai & Ari fly in to build your open-wall warehouse live. Prefer your terminal? Connect standard `redis-cli` straight to Minecraft:

```bash
redis-cli -h 127.0.0.1 -p 6379 SET greeting "hello from minecraft"
redis-cli -h 127.0.0.1 -p 6379 GET greeting
```

---

## Supported Redis Commands

| Category | Commands |
| :--- | :--- |
| **Protocol & Server** | `PING`, `ECHO`, `INFO`, `DBSIZE`, `COMMAND` (real binary-safe RESP2) |
| **Keys & Expiry** | `DEL`, `EXISTS`, `KEYS` (glob), `TYPE`, `EXPIRE`, `TTL`, `PTTL` |
| **Strings & Counters** | `SET` (`EX`, `PX`, `NX`, `XX`), `GET`, `MSET` *(parallel 3-worker writes)*, `MGET`, `INCR`, `DECR` |
| **Lists** | `LPUSH`, `RPUSH`, `LPOP`, `RPOP`, `LRANGE`, `LLEN` |
| **Hashes** | `HSET`, `HGET`, `HDEL`, `HGETALL`, `HKEYS` |
| **Sets** | `SADD`, `SREM`, `SMEMBERS`, `SISMEMBER`, `SCARD` |
| **Transactions** | `MULTI`, `EXEC`, `DISCARD` |

---

## Honest Numbers & Trade-Offs

This is a real database engineering experiment, not a drop-in replacement for RAM-speed Redis:

* **Latency:** Commands physically walk a bot across the room and open a chest (~400–2,800 ms depending on walking distance). Parallel `MSET` across 3 workers writes 3–6 keys in ~1.5–3.5 seconds.
* **Room capacity:** Each standard chest/barrel has 27 slots (162 direct bucket slots, 54 list slots, 54 hash slots, 54 set slots, 27 large-book overflow slots per ephemeral 24-hour database).
* **Offline-mode auth:** Multi-bot workers require `online-mode=false`. For public hosting (Aternos or paid host), keep the Minecraft address strictly in private VPS `.env` variables and enable `white-list=true`. See [docs/deployment.md](docs/deployment.md).

---

## Explore the Docs

* [docs/architecture.md](docs/architecture.md) — Room layout, NBT encoding, A\* walking, two-phase chest transfers & cold recovery
* [docs/commands.md](docs/commands.md) — Every supported Redis command and what happens physically in Minecraft
* [docs/getting-started.md](docs/getting-started.md) — Full local setup, `redis-cli` usage & automated E2E restart test
* [docs/deployment.md](docs/deployment.md) — Production setup across Vercel, Personal VPS & Aternos/PaperMC
* [docs/custom-textures.md](docs/custom-textures.md) — Extracting official Minecraft 1.20.4 assets or dropping in custom resource packs
* [CONTRIBUTING.md](CONTRIBUTING.md) — Architectural ground rules & contributor workflow

---

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [LICENSE](LICENSE).
