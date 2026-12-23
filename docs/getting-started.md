<p align="center">
  <img src="assets/banners/getting-started.jpg" alt="Getting started: Steve, Kai and Ari put up the first wall of a room" width="100%" />
</p>

# Getting Started

Spin up the complete Redisn't stack (PaperMC 1.20.4 + Node.js Engine + 3D Web Playground) on your own machine in a few minutes.

## Prerequisites

* **Node.js 22.15+** (`node --version`)
* **Java 17+** (`java --version`) — required for PaperMC 1.20.4 (Ubuntu / Debian: `sudo apt install openjdk-17-jre-headless`)
* **Git**

Commands are written for Linux. The same commands work on macOS and in Windows PowerShell.

---

## 1. Clone, Configure & Build

```bash
git clone https://github.com/ahmad-ovh/redisnt.git
cd redisnt
cp .env.example .env
npm install
npm run build
```

---

## 2. Extract Official Minecraft 1.20.4 Textures, Skins & Sounds *(Recommended)*

If you own Minecraft Java Edition, run the local extractor once to populate real block textures, chest/player skins (`Steve`, `Kai`, `Ari`), item PNGs, and `.ogg` sounds into gitignored `apps/web/public/mc-assets/`:

```bash
npm run mc:assets
```

---

## 3. Boot Local PaperMC 1.20.4 (Zero Plugins)

The runner queries PaperMC's official Fill v3 API, verifies SHA-256, configures a superflat Creative world (`online-mode=false`, `view-distance=4`), and pre-OPs `redisnt_1` in `ops.json`.

```bash
npm run mc:start
```

Wait until you see `Done (...)! For help, type "help"`.

---

## 4. Launch the Engine & 3D Studio

Open two new terminals in the repo root:

```bash
# Terminal 2 — Node.js Engine (:4000 HTTP/WS, :6379 TCP RESP2 and RESP3)
npm run dev:engine
```

```bash
# Terminal 3 — Next.js 3D Playground (http://localhost:3000)
npm run dev:web
```

---

## 5. Try the Live Experience

1. Visit **http://localhost:3000** and click **Build My Database**.
2. Pick **I don't know Redis** (plain-English controls + visual tour) or **I know Redis** (raw Redis CLI) while Steve, Kai & Ari fly in and construct your warehouse live behind the card.
3. Press **Take the full tour**, or run a multi-key write (`MSET a 1 b 2 c 3`), and watch all three bots walk around each other to open three separate chests in parallel.
4. Click any 3D chest or barrel to inspect the real Minecraft items inside.
5. Prove cold restart recovery:
   * Kill `npm run dev:engine` (`Ctrl+C`) and start it again.
   * Refresh the browser and click **Recover Region #0** — every key, list, hash barrel, set, overflow book, and TTL comes straight back from Minecraft.

---

## 6. Run the Automated Live E2E & Cold-Restart Suite

With PaperMC 1.20.4 running, verify every Redis command, parallel `MSET`, Book & Quill overflow, TCP `6379`, and a full kill/restart recovery automatically:

```bash
npm run test:e2e
```

## Optional: Use Standard `redis-cli`

Once any database is active, talk straight to Minecraft from `redis-cli`:

```bash
redis-cli -h 127.0.0.1 -p 6379 PING
redis-cli -h 127.0.0.1 -p 6379 SET player "Steve"
redis-cli -h 127.0.0.1 -p 6379 GET player
```
