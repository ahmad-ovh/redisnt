# Contributing to Redisn't

Thank you for your interest in contributing to **Redisn't**!

## Core Architectural Invariants (Non-Negotiable)

Before opening a PR, please ensure your change preserves every core invariant of the project:

1. **Minecraft is the authoritative storage medium.** Never add an external SQL database, Redis instance, or local JSON/SQLite persistence file to store user records. Cold restart reconstruction from Minecraft chests & barrels must always pass.
2. **Zero Minecraft plugins and zero mods.** All world interaction must work on vanilla/PaperMC Java 1.20.4 with an empty `plugins/` directory using Mineflayer bots.
3. **Real execution drives visualization.** Never animate or report a worker movement, chest open, or item transfer unless the underlying Mineflayer operation actually occurred.
4. **No hardcoded secrets or hosts.** All server hosts, ports, secrets, and worker pool limits must be loaded via environment variables (documented in `.env.example`).

## Development Workflow (Windows PowerShell First)

```powershell
# Install workspace dependencies
npm install

# Build shared types, engine, and web app
npm run build

# Run unit tests (RESP2 codec & NBT item codec)
npm run test:unit

# Start local PaperMC 1.20.4 (Terminal 1)
.\scripts\mc-server.ps1 start

# Start engine (Terminal 2) and web playground (Terminal 3)
npm run dev:engine
npm run dev:web

# Run full live end-to-end + cold restart recovery verification
npm run test:e2e
```

## Commit Style

We follow [Conventional Commits](https://www.conventionalcommits.org/):
* `feat(engine): add ZADD sorted set support`
* `fix(web): prevent chest lid jitter on rapid close`
* `docs: clarify Aternos whitelist configuration`
* `test: add overflow book recovery case`

Keep commits small, atomic, and ensure `npm run build` and `npm run test:unit` pass before opening a pull request.
