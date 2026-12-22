# `@redisnt/web`

Vercel-ready Next.js (App Router) + Tailwind CSS + Three.js interactive 3D playground for **Redisn't**.

## Features

* **Full-Bleed 3D Warehouse Stage (`Warehouse3DView.tsx`)**: 100% viewport spatial canvas with warm diorama lighting, live block placements during room construction, articulated Mineflayer worker avatars interpolated from real coordinates, hinged chest lids that open on real `container_opened` events, cursor hover tooltips, and raycasted click-to-inspect containers.
* **Choreographed Camera Modes**: Opens at the database's registered `point_x` (looking directly through the open South wall) with smooth `lerp` transitions to **Top-Down View** and free OrbitControls.
* **Crisp 16×16 Procedural Pixel Textures (`lib/textures.ts`) & SVG Pixel Sprites (`ItemPixelIcon.tsx`)**: Uses `THREE.NearestFilter` block textures (with manifest-driven override support via `public/textures/custom/manifest.json`) and crisp pixel-art SVG item icons.
* **Minimal Floating Command Dock (`CommandDock.tsx`)**: Press `/` to focus, run Redis commands, open on-demand example snippets, or expand full command history & raw RESP2 wire frames.
* **Progressive-Disclosure Inspector Drawer (`InspectorDrawer.tsx`)**: Stays closed by default so the 3D warehouse breathes; opens on demand to filter Keys, inspect Mineflayer physical activity & command execution timings, or view the 2D warehouse blueprint map.
* **Native `<dialog>` Chest & Barrel Inspector (`ChestInventoryDialog.tsx`)**: Authentic tactile 9×3 Minecraft container grid displaying real decoded NBT names, lore, stack counts, Redis keys/types, and a physical "Re-read in MC" trigger.

## Environment Variables

Configure in `.env.local` (or Vercel Project Settings):

```env
NEXT_PUBLIC_ENGINE_HTTP_URL=http://127.0.0.1:4000
NEXT_PUBLIC_ENGINE_WS_URL=ws://127.0.0.1:4000/ws
```

## Scripts (Windows PowerShell)

```powershell
npm run dev --workspace=@redisnt/web
npm run build --workspace=@redisnt/web
```
