# Getting Started (Local Development)

Run the full Redisn't stack (PaperMC 1.20.4 + Node.js Engine + Next.js 3D Playground) locally on your machine in under 5 minutes.

## Prerequisites

* **Node.js 20+** (`node --version`)
* **Java 17** (`java --version`) — required for PaperMC 1.20.4
* **Git**

## Step 1: Clone & Install (Windows PowerShell)

```powershell
git clone https://github.com/YOUR_USERNAME/redisnt.git
cd redisnt
Copy-Item .env.example .env
npm install
npm run build
```

*(macOS / Linux: replace `Copy-Item .env.example .env` with `cp .env.example .env`)*

## Step 2: Launch Local PaperMC 1.20.4 (Zero Plugins)

The included setup script queries the official PaperMC Fill v3 API, verifies SHA-256, writes `eula.txt`, `server.properties` (`online-mode=false`, superflat peaceful creative world, `view-distance=4`), and pre-OPs `redisnt_1` in `ops.json`.

```powershell
.\scripts\mc-server.ps1 start
```
*(macOS / Linux: `npm run mc:start`)*

Wait until you see `Done (...)! For help, type "help"`.

## Step 3: Launch the Engine and Web Playground

Open two new terminals in the repo root:

```powershell
# Terminal 2: Engine (HTTP :4000, WS :4000/ws, optional TCP RESP2 :6379)
npm run dev:engine
```

```powershell
# Terminal 3: Next.js 3D Playground (http://localhost:3000)
npm run dev:web
```

## Step 4: Try It Out

1. Visit **http://localhost:3000**.
2. Click **Create My Minecraft Database** — watch `redisnt_1`, `redisnt_2`, and `redisnt_3` join and physically construct your open-wall warehouse in 3D.
3. Click the **MSET (3 workers!)** preset in the terminal and watch all 3 bots walk to different hash-bucket chests simultaneously.
4. Click any chest or barrel in the 3D scene to inspect the real Minecraft items inside.
5. Toggle **Top-Down Blueprint** to view the room from above.
6. Test cold restart recovery:
   * Stop `npm run dev:engine` (`Ctrl+C`), then start it again.
   * Refresh the browser and click **Recover Region #0 from World**.
   * All of your strings, integers, lists, hashes, sets, and overflow books are reconstructed straight from Minecraft!

## Step 5: Automated Live End-to-End Verification

With PaperMC 1.20.4 running, you can run the full automated E2E + kill/restart reconstruction verifier:

```powershell
npm run test:e2e
```

## Optional: Connect with `redis-cli`

Once a database is active on the engine, connect directly over TCP port `6379`:

```powershell
redis-cli -h 127.0.0.1 -p 6379 PING
redis-cli -h 127.0.0.1 -p 6379 SET hello "from redis-cli"
redis-cli -h 127.0.0.1 -p 6379 GET hello
```
