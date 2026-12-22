# Deployment Guide (Vercel + VPS + Aternos / Paid PaperMC)

Redisn't separates cleanly into three independent hosting layers:

1. **Vercel** → `apps/web` (Next.js frontend, never holds Mineflayer sockets)
2. **Personal VPS** → `apps/engine` (long-running Node.js engine + Mineflayer workers + WSS gateway)
3. **Minecraft Host (Aternos or Paid PaperMC 1.20.4)** → Authoritative world storage (zero plugins)

---

## 1. Minecraft Server Setup (PaperMC 1.20.4 — Zero Plugins)

### Option A: Aternos (Free Tier)
1. Create a **Java Edition** server running **PaperMC 1.20.4** (install **no plugins**).
2. In **Options**:
   * **Cracked (`online-mode=false`)**: **ON** (required for multiple Mineflayer workers without individual Mojang accounts)
   * **Gamemode**: Creative
   * **Difficulty**: Peaceful
   * **Whitelist**: **ON** (strongly recommended)
   * **World type**: Superflat (or flat area around `MC_WORLD_BASE_X/Y/Z`)
3. In **Players → Whitelist**, add your worker pool names (`redisnt_1` through `redisnt_12`).
4. In **Players → Operators**, add **only** `redisnt_1` (your seed OP worker; it will auto-OP other pool workers on first join).
5. Note your exact `host:port` (from Aternos "Connect" button) and store it **only** in your VPS `.env`.

### Option B: Paid Vanilla / PaperMC Host (Recommended for Public Scale)
1. Choose PaperMC 1.20.4 with zero plugins.
2. Set `online-mode=false`, `view-distance=4`, `simulation-distance=4`, `spawn-protection=0`, `white-list=true`.
3. **Firewall / IP Allowlist**: Restrict inbound TCP `25565` exclusively to your VPS's static IP address.

### Critical Security Checklist (`online-mode=false`)
Because `online-mode=false` disables Mojang authentication, anyone who discovers your Minecraft server address could connect using a cracked client with a worker's username:
* **NEVER** put `MC_HOST` or `MC_PORT` into `NEXT_PUBLIC_*` frontend variables or Git commits.
* Always enable `white-list=true` and only whitelist `redisnt_1..N`.
* On a paid host or self-hosted Minecraft VPS, firewall port `25565` to your engine VPS IP only.

---

## 2. Personal VPS Setup (`apps/engine`)

```bash
git clone https://github.com/YOUR_USERNAME/redisnt.git
cd redisnt
cp .env.example .env
# Edit .env with your Minecraft host/port, CORS_ORIGIN, SESSION_SECRET, and SESSION_COOKIE_SECURE=true
npm install
npm run build:shared && npm run build:engine
```

Recommended production `.env` values on VPS:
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

## 3. Vercel Setup (`apps/web`)

1. Import your GitHub repository in Vercel.
2. Set **Root Directory** to `apps/web` (or keep monorepo root and configure Build Command `npm run build:shared && npm run build:web` with Output Directory `apps/web/.next`).
3. Set Environment Variables in Vercel:
   ```env
   NEXT_PUBLIC_ENGINE_HTTP_URL=https://engine.yourdomain.com
   NEXT_PUBLIC_ENGINE_WS_URL=wss://engine.yourdomain.com/ws
   ```
4. Deploy! Vercel serves the static/SSR Next.js UI while the browser connects directly to your VPS engine over HTTPS/WSS.
