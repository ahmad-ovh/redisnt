# Getting Started

Spin up the complete Redisn't stack (PaperMC 1.20.4 + Node.js Engine + 3D Web Playground) on your own machine in a few minutes.

## Prerequisites

* **Node.js 20+** (`node --version`)
* **Java 17** (`java --version`) — required for PaperMC 1.20.4
* **Git**

---

## 1. Clone, Configure & Build (Windows PowerShell)

```powershell
git clone https://github.com/YOUR_USERNAME/redisnt.git
cd redisnt
Copy-Item .env.example .env
npm install
npm run build
```

*(macOS / Linux: replace `Copy-Item .env.example .env` with `cp .env.example .env`.)*

---

## 2. Extract Official Minecraft 1.20.4 Textures, Skins & Sounds *(Recommended)*

If you own Minecraft Java Edition, run the local extractor once to populate real block textures, chest/player skins (`Steve`, `Kai`, `Ari`), item PNGs, and `.ogg` sounds into gitignored `apps/web/public/mc-assets/`:

```powershell
.\scripts\extract-mc-assets.ps1
```
*(macOS / Linux: `npm run mc:assets`)*

---

## 3. Boot Local PaperMC 1.20.4 (Zero Plugins)

The runner queries PaperMC's official Fill v3 API, verifies SHA-256, configures a superflat Creative world (`online-mode=false`, `view-distance=4`), and pre-OPs `redisnt_1` in `ops.json`.

```powershell
.\scripts\mc-server.ps1 start
```
*(macOS / Linux: `npm run mc:start`)*

Wait until you see `Done (...)! For help, type "help"`.

---

## 4. Launch the Engine & 3D Studio

Open two new terminals in the repo root:

```powershell
# Terminal 2 — Node.js Engine (:4000 HTTP/WS, :6379 TCP RESP2)
npm run dev:engine
```

```powershell
# Terminal 3 — Next.js 3D Playground (http://localhost:3000)
npm run dev:web
```

---

## 5. Try the Live Experience

1. Visit **http://localhost:3000** and click **Build My Database**.
2. Pick **I don't know Redis** (plain-English controls + visual tour) or **I know Redis** (raw RESP2 CLI) while Steve, Kai & Ari fly in and construct your warehouse live behind the card.
3. Run a multi-key write (`Watch 3 bots work` or `MSET a 1 b 2 c 3`) and watch all three bots walk around each other to open three separate chests in parallel.
4. Click any 3D chest or barrel to inspect the real Minecraft items inside.
5. Prove cold restart recovery:
   * Kill `npm run dev:engine` (`Ctrl+C`) and start it again.
   * Refresh the browser and click **Recover Region #0** — every key, list, hash barrel, set, overflow book, and TTL comes straight back from Minecraft.

---

## 6. Run the Automated Live E2E & Cold-Restart Suite

With PaperMC 1.20.4 running, verify every Redis command, parallel `MSET`, Book & Quill overflow, TCP `6379` RESP2, and a full kill/restart recovery automatically:

```powershell
npm run test:e2e
```

## Optional: Use Standard `redis-cli`

Once any database is active, talk straight to Minecraft from `redis-cli`:

```powershell
redis-cli -h 127.0.0.1 -p 6379 PING
redis-cli -h 127.0.0.1 -p 6379 SET player "Steve"
redis-cli -h 127.0.0.1 -p 6379 GET player
```
