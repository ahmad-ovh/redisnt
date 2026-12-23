<p align="center">
  <img src="assets/banners/deployment.jpg" alt="Deployment: Steve carries a chest over a bridge to another island" width="100%" />
</p>

# Deployment Guide (Vercel + VPS + Aternos / Paid PaperMC)

Redisn't is built to deploy cleanly across three separate tiers:

1. **Vercel** → `apps/web` (Next.js frontend — never holds long-running Mineflayer sockets)
2. **Personal VPS** → `apps/engine` (Node.js engine + Mineflayer worker pool + HTTP/WSS gateway)
3. **Minecraft Server** → PaperMC 1.20.4 (zero plugins, holds authoritative world data)

---

## 1. Minecraft Server (PaperMC 1.20.4 — Zero Plugins)

### Option A: Aternos (Free)
1. Create a Java Edition server running **PaperMC 1.20.4** with an **empty `plugins/` folder**.
2. In **Options**:
   * **Cracked (`online-mode=false`)**: **ON** (lets multiple Mineflayer workers join without separate paid Mojang accounts)
   * **Gamemode**: Creative · **Difficulty**: Peaceful · **Whitelist**: **ON**
   * **World type**: Superflat
3. Under **Players → Whitelist**, add your pool usernames (`redisnt_1` through `redisnt_12`).
4. Under **Players → Operators**, add **only** `redisnt_1` (your seed OP worker auto-OPs pool peers on first join).

### Option B: Paid PaperMC Host (Best for Public Traffic)
1. Provision PaperMC 1.20.4 with zero plugins.
2. Configure `online-mode=false`, `view-distance=4`, `simulation-distance=4`, `spawn-protection=0`, `white-list=true`.
3. **IP Firewall:** Restrict inbound port `25565` exclusively to your VPS static IP.

### Security Checklist for `online-mode=false`
Because offline mode disables Mojang authentication, anyone who discovers your Minecraft host could join with a worker username:
* **Never** expose `MC_HOST` or `MC_PORT` in `NEXT_PUBLIC_*` variables or Git commits.
* Keep `white-list=true` enabled with only `redisnt_1..N`.
* On a paid host or self-hosted MC server, firewall TCP `25565` to your VPS IP only.

---

## 2. Personal VPS (`apps/engine`)

```bash
git clone https://github.com/ahmad-ovh/redisnt.git
cd redisnt
cp .env.example .env
# Fill in MC_HOST, MC_PORT, CORS_ORIGIN, SESSION_SECRET, and SESSION_COOKIE_SECURE=true
npm install
npm run build:shared && npm run build:engine
```

Production `.env` template:

```env
NODE_ENV=production
TRUST_PROXY=true

MC_HOST=your-private-server.aternos.me
MC_PORT=12345
MC_VERSION=1.20.4
MC_SEED_OP_USER=redisnt_1
MC_MAX_WORKERS=12
MC_WORKERS_PER_DB=3
MC_WORKER_IDLE_MS=300000

ENGINE_HOST=127.0.0.1
ENGINE_PORT=4000
# Strict origin allowlist — localhost fallbacks and "*" wildcards are rejected in production
CORS_ORIGIN=https://your-app.vercel.app
SESSION_COOKIE_SECURE=true
# Use "none" for cross-site (*.vercel.app -> engine.yourdomain.com), or "lax" if sharing a root domain
SESSION_COOKIE_SAME_SITE=none
SESSION_SECRET=<generate-64-char-random-hex>

# Keep region recovery off in public multi-user deployments
ALLOW_PUBLIC_RECOVERY=false
ADMIN_API_TOKEN=<optional-random-admin-token>

# Per-IP abuse & worker-pool protection
RATE_LIMIT_MAX_DBS_PER_IP=1
RATE_LIMIT_PROVISION_MAX=4
RATE_LIMIT_PROVISION_WINDOW_MS=600000
RATE_LIMIT_COMMAND_MAX=60
RATE_LIMIT_COMMAND_WINDOW_MS=60000

DB_TTL_HOURS=24
RESP_TCP_ENABLED=false
```

### Production Security Guarantees Built In
* **Signed `HttpOnly` Cookies Only:** Sessions are cryptographically signed with `SESSION_SECRET`; arbitrary client headers are never trusted. Every `/api/databases/:dbId*` route and `/ws` subscription verifies that the caller's signed session owns `dbId`.
* **Fail-Closed Startup:** With `NODE_ENV=production`, the engine refuses to boot if `SESSION_SECRET` is weak/default or `CORS_ORIGIN` is empty/wildcard, and drops all `localhost` CORS/WebSocket fallbacks.
* **Sanitized `/api/health`:** Reports only aggregate capacity counts (`activeDatabases`, `maxDatabases`, `atCapacity`) — never individual `dbId`s or internal Minecraft host info.
* **Abuse & Capacity Protection:** Enforces per-IP active-DB caps (`RATE_LIMIT_MAX_DBS_PER_IP`), sliding-window provision/command rate limits (`429`), and clean `503 AT_CAPACITY` responses when all worker slots are occupied.

Run under `pm2` or `systemd` behind **Caddy** (automatic HTTPS + WebSocket upgrade):

```caddyfile
engine.yourdomain.com {
    reverse_proxy 127.0.0.1:4000
}
```

---

## 3. Vercel (`apps/web`)

Import the repository in Vercel and deploy. The included `vercel.json` files work with **Root Directory** set to either the repository root or `apps/web`; leave the build settings on their defaults. The build runs `scripts/vercel-build.mjs`, which downloads the official Minecraft textures and sounds from Mojang, so they are on the site but never in Git. If they can't be fetched, the build fails instead of shipping without them.

### Demo mode (default on Vercel)

With `NEXT_PUBLIC_DEMO_MODE=true`, the site simulates the engine, the bots and the Minecraft server in the visitor's browser and never contacts a real one:

* It runs the real Redis command engine, item encoding and chest locks from `apps/engine/src`, on top of a simulated world (`apps/engine/src/simulation`).
* Bots use vanilla walking physics, and chest timings are matched to recordings of a real server.
* Every visitor gets a private room in one of 64 regions. It is kept in their browser for 24 hours, so there is no shared load and nothing to take down.

Try it locally by setting `NEXT_PUBLIC_DEMO_MODE=true` in `.env`, then `npm run dev:web`. No engine or Minecraft server is needed.

### Connecting to a real engine

Set these environment variables in Vercel and redeploy:

```env
NEXT_PUBLIC_DEMO_MODE=false
NEXT_PUBLIC_ENGINE_HTTP_URL=https://engine.yourdomain.com
NEXT_PUBLIC_ENGINE_WS_URL=wss://engine.yourdomain.com/ws
```

Browser clients then talk straight to your VPS engine over HTTPS/WSS.
