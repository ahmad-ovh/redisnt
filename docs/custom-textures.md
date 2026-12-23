<p align="center">
  <img src="assets/banners/custom-textures.jpg" alt="Textures: Steve and Makena in front of a wall of different blocks" width="100%" />
</p>

# Official Minecraft Assets & Resource Packs

Redisn't supports **official Minecraft 1.20.4 block textures, UV-mapped 3D chest & player models (`Steve`, `Kai`, `Ari`, `Makena`), official item PNGs, and `.ogg` sound effects** extracted locally from your licensed Minecraft installation — plus custom resource-pack overrides.

---

## Option 1: Extract Official Minecraft 1.20.4 Assets

Run the included extractor once on your machine:

```bash
npm run mc:assets
```

What lands in gitignored `apps/web/public/mc-assets/`:
* **Official 1.20.4 Block Textures** — including animated 5-frame `sea_lantern.png`, multi-face `quartz_block_*` & `barrel_*`, `polished_deepslate`, `deepslate_bricks`, `deepslate_tiles`, `smooth_stone`, `stone_bricks`, and colored zone concretes.
* **Official 64×64 Entity Models & Skins** — `chest_normal.png` (mapped onto the exact 14×14×14 chest with 3D latch) and `steve`, `kai`, `ari`, `makena` skins mapped onto full 64×64 player rigs with outer hair/jacket layers.
* **Official 16×16 Item PNGs** — `paper`, `gold_nugget`, `emerald`, `name_tag`, `amethyst_shard`, `writable_book`, `filled_map`, `compass`, `clock`.
* **Official `.ogg` Sound Effects** — chest open/close, barrel open/close, stone footsteps, deepslate block placement, item pop, and UI click.

> **Why `apps/web/public/mc-assets/` is gitignored:** Extracting assets locally keeps your public GitHub repository free of redistributed Mojang binary files while giving every licensed player who runs `npm run mc:assets` the authentic Minecraft look and sound. Without running the script, Redisn't cleanly falls back to built-in crisp pixel textures and SVG sprites.

---

## Option 2: Swap In Your Own Resource Pack

Vercel builds run the extractor automatically (see [deployment.md](deployment.md)). Anywhere `apps/web/public/mc-assets/` is missing, Redisn't renders its **built-in original procedural pixel-art blocks, timber-and-iron chests, voxel-engineer workers, and item icons** with zero 404s.

If you want a custom or open-source **CC0 / MIT** pixel pack on your public Vercel deployment:

1. Drop square PNG files inside `apps/web/public/textures/custom/` (and optional `entity/` or `items/` subfolders).
2. List the overridden asset keys in `apps/web/public/textures/custom/manifest.json`:
   ```json
   {
     "overrides": [
       "polished_deepslate",
       "quartz_block_side",
       "barrel_side",
       "entity/chest_normal",
       "entity/player_steve",
       "items/paper"
     ]
   }
   ```
3. Commit your CC0/original textures and deploy to Vercel — custom overrides take priority automatically with zero 404 network noise.
