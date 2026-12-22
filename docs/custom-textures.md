# Official Minecraft Assets & Custom Resource Packs

Redisn't supports **official Minecraft 1.20.4 textures, UV-mapped 3D models (chests, barrels, Steve/Kai/Ari/Makena player skins), item PNGs, and `.ogg` sound effects** locally extracted from your licensed Minecraft client, as well as custom resource-pack overrides.

## Option 1: Extract Official Minecraft 1.20.4 Assets (Recommended)

Run the included extractor once on your machine (Windows PowerShell):

```powershell
.\scripts\extract-mc-assets.ps1
```
*(or cross-platform: `npm run mc:assets`)*

What it extracts into gitignored `apps/web/public/mc-assets/`:
* **Official 1.20.4 Block Textures** (including animated 5-frame `sea_lantern.png`, multi-face `quartz_block_*`, `barrel_*`, `polished_deepslate`, `deepslate_bricks`, `deepslate_tiles`, `smooth_stone`, `stone_bricks`, colored concretes)
* **Official 64×64 Entity Textures** (`chest_normal.png` with 3D latch knob + official `steve`, `kai`, `ari`, `makena` player skins mapped to exact Minecraft 64×64 player UVs)
* **Official 16×16 Item PNGs** (`paper`, `gold_nugget`, `emerald`, `name_tag`, `amethyst_shard`, `writable_book`, `filled_map`, `compass`, `clock`)
* **Official `.ogg` Sound Effects** (chest open/close, barrel open/close, stone footsteps, deepslate block placement, item transfer pop, UI click)

> **Why `apps/web/public/mc-assets/` is gitignored:** Your Minecraft license lets you extract and use official assets locally or on your own private deployment, while keeping your public GitHub repository free of redistributed Mojang binary assets. If someone clones the repo without running `npm run mc:assets`, Redisn't automatically falls back to crisp procedural textures and SVG pixel sprites with zero broken images.

## Option 2: Override Individual Textures with Any Resource Pack

1. Drop square PNG files inside `apps/web/public/textures/custom/`.
2. List the overridden block names in `apps/web/public/textures/custom/manifest.json`:
   ```json
   {
     "overrides": ["polished_deepslate", "quartz_block_side", "barrel_side"]
   }
   ```
3. Refresh the web playground — overrides take priority over both extracted Minecraft assets and procedural fallbacks.
