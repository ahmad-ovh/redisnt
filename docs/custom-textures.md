# Custom Textures & Resource Pack Overrides

Redisn't ships with clean, copyright-safe **16×16 procedural pixel textures** rendered with `THREE.NearestFilter` so every block looks crisp out of the box.

If you want to customize the 3D warehouse look using your own Minecraft resource pack (e.g., Faithful, Sphax, or custom pixel art), you can override any texture without modifying a single line of code.

## How to Override Textures

1. Place 16×16 (or higher-res square) PNG files inside:
   ```text
   apps/web/public/textures/custom/
   ```
2. Name each file to match the block/face key below:

| Filename | Used For |
| :--- | :--- |
| `polished_deepslate.png` | Main warehouse floor |
| `deepslate_tiles.png` | Floor border trim |
| `deepslate_bricks.png` | Structural pillars & South overhead beam |
| `smooth_stone.png` | Checkerboard interior floor tiles |
| `stone_bricks.png` | Wall bottom & top trim rows |
| `quartz_block.png` | Main interior walls |
| `sea_lantern.png` | Floor & wall accent lighting |
| `cyan_concrete.png` | Hash-bucket zone floor inlay |
| `yellow_concrete.png` | Meta / Overflow zone floor inlay |
| `lime_concrete.png` | List zone floor inlay |
| `orange_concrete.png` | Hash barrel zone floor inlay |
| `purple_concrete.png` | Set zone floor inlay |
| `chest_front.png` | Front face of chests (with latch) |
| `chest_side.png` | Side/back faces of chests |
| `chest_top.png` | Top face of chest lids |
| `barrel_side.png` | Barrel sides (Hash containers) |
| `barrel_top.png` | Barrel top lid (Hash containers) |

3. Register the overridden filenames in `apps/web/public/textures/custom/manifest.json`:
   ```json
   {
     "overrides": ["chest_front", "chest_side", "chest_top", "barrel_side", "barrel_top"]
   }
   ```
4. Refresh the web playground — `apps/web/src/lib/textures.ts` reads `manifest.json` and hot-swaps only the listed PNGs with zero 404 network noise.

> **Licensing Reminder:** Please do not commit copyrighted third-party or Mojang vanilla texture assets into a public fork unless you have redistribution rights for those assets.
