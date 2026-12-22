# `@redisnt/web`

Vercel-ready Next.js (App Router) + Tailwind CSS + Three.js interactive 3D playground for **Redisn't**.

## Features

* **Real-Event-Driven 3D Warehouse (`Warehouse3DView.tsx`)**: Renders live block placements during room construction, articulated Mineflayer worker avatars interpolated from real coordinates, hinged chest lids that open on real `container_opened` events, and raycasted click-to-inspect containers.
* **Camera Modes**: Opens at the database's registered `point_x` (looking directly through the open South wall) with a one-click toggle to **Top-Down Blueprint View** and free OrbitControls.
* **Crisp 16×16 Procedural Pixel Textures (`lib/textures.ts`)**: Uses `THREE.NearestFilter` pixel art textures with automatic override support via `public/textures/custom/`.
* **Native `<dialog>` Chest Inspector (`ChestInventoryDialog.tsx`)**: Authentic 9×3 Minecraft container grid displaying real decoded NBT names, lore, stack counts, Redis keys/types, and a physical "Re-inspect in Minecraft" trigger.
* **Developer Tools**: RESP2 Command Terminal (with command history, parallel `MSET` presets, and raw RESP2 wire-frame toggle), Database Explorer, Live Operations Feed, Chronological Execution Timeline (`queueMs`/`travelMs`/`containerMs`/`persistenceMs`), 2D Overhead Storage Map, 24h Expiry Countdown, Cold Reconstruct button, and JSON/RESP Export.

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
