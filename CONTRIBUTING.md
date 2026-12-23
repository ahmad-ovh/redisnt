<p align="center">
  <img src="docs/assets/banners/contributing.jpg" alt="Contributing: Kai, Steve, Ari and Makena wave next to open chests" width="100%" />
</p>

# Contributing to Redisn't

Contributions, bug reports, and clever Minecraft storage ideas are always welcome!

## Core Ground Rules

Every PR must keep these four principles intact:

1. **Minecraft is the real database.** Never add an external SQL database, Redis instance, or local persistence file for user records. Cold restart reconstruction straight from Minecraft chests and barrels must always pass.
2. **Zero plugins, zero mods.** Everything must run on Vanilla or PaperMC 1.20.4 with an empty `plugins/` folder using Mineflayer bots.
3. **Real execution drives the visuals.** Never animate a bot walking, opening a chest, or transferring an item unless the real Mineflayer worker actually performed it.
4. **No hardcoded secrets or binaries.** Load all configuration from environment variables (documented in `.env.example`), and never commit `.env`, `.mc-server/`, or extracted Mojang client assets (`apps/web/public/mc-assets/`).

## Local Dev Loop

```bash
npm install
npm run build
npm run test:unit

# Start local PaperMC 1.20.4 (Terminal 1)
npm run mc:start

# Start engine (Terminal 2) & web studio (Terminal 3)
npm run dev:engine
npm run dev:web

# Run full live E2E + cold-restart recovery verifier
npm run test:e2e
```

## Commit Conventions

Use clean [Conventional Commits](https://www.conventionalcommits.org/):
* `feat(engine): add ZADD sorted set support`
* `fix(web): prevent chest lid jitter on rapid close`
* `docs: update Aternos whitelist instructions`
* `test: add overflow book recovery case`

Please keep commits atomic and ensure `npm run build`, `npm run typecheck`, and `npm run test:unit` pass before opening a pull request.
