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
git clone https://github.com/YOUR_USERNAME/redisnt.git
cd redisnt
cp .env.example .env
# Fill in MC_HOST, MC_PORT, CORS_ORIGIN, SESSION_SECRET, and SESSION_COOKIE_SECURE=true
npm install
npm run build:shared && npm run build:engine
```

Production `.env` template:

```env
MC_HOST=your-private-server.aternos.me
MC_PORT=12345
MC_VERSION=1.20.4
MC_SEED_OP_USER=redisnt_1
MC_MAX_WORKERS=12
MC_WORKERS_PER_DB=3
MC_WORKER_IDLE_MS=300000

ENGINE_HOST=127.0.0.1
ENGINE_PORT=4000
CORS_ORIGIN=https://your-app.vercel.app
SESSION_COOKIE_SECURE=true
SESSION_SECRET=<generate-64-char-random-hex>
DB_TTL_HOURS=24
RESP_TCP_ENABLED=false
```

Run under `pm2` or `systemd` behind **Caddy** (automatic HTTPS + WebSocket upgrade):

```caddyfile
engine.yourdomain.com {
    reverse_proxy 127.0.0.1:4000
}
```

---

## 3. Vercel (`apps/web`)

1. Import the repository in Vercel.
2. Set **Root Directory** to `apps/web` (or configure Build Command `npm run build:shared && npm run build:web` and Output Directory `apps/web/.next`).
3. Add environment variables:
   ```env
   NEXT_PUBLIC_ENGINE_HTTP_URL=https://engine.yourdomain.com
   NEXT_PUBLIC_ENGINE_WS_URL=wss://engine.yourdomain.com/ws
   ```
4. Deploy! Browser clients talk straight to your VPS engine over HTTPS/WSS.
