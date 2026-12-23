# `@redisnt/web`

The Vercel-ready Next.js (App Router) + Tailwind CSS + Three.js spatial 3D playground for **Redisn't**.

## Highlights

* **Full-Bleed 3D Warehouse Stage (`Warehouse3DView.tsx`, `mcModels.ts`)** — Renders real block placements during live room construction, UV-mapped official Minecraft 1.20.4 Chests (with 3D latch & hinged lids) and Steve/Kai/Ari player models walking at 20 Hz, animated 5-frame sea lanterns, cursor hover tooltips, and click-to-inspect raycasting.
* **Choreographed Cameras** — Opens at the database's registered `point_x` (front open-wall view) with smooth `lerp` transitions to **Top-Down** and free OrbitControls.
* **Post-Build Interactive Onboarding (`OnboardingOverlay.tsx`)** — Right after clicking *Build My Database* (while the bots construct your room live behind the card), lets visitors pick **I don't know Redis** (plain-English controls & visual tour) or **I know Redis** (raw RESP2 CLI & architecture tour).
* **Floating Spotlight Command Dock (`CommandDock.tsx`)** — Adapts seamlessly between plain-English **Simple** mode (`Label / Value → Save / Read` + guided **Demos** and a full tour, defined in `lib/showcases.ts`) and raw **RESP2 CLI** mode (with expandable log & raw RESP2 wire frames), plus an instant **"How is this real?"** explainer (`i`).
* **Progressive-Disclosure Inspector Drawer (`InspectorDrawer.tsx`)** — Stays closed by default so the 3D room breathes; opens on demand for filtered key rows, command timing breakdowns + live Mineflayer event feed, and the overhead 2D blueprint map.
* **Authentic Minecraft 9×3 Inventory Dialog (`ChestInventoryDialog.tsx`)** & **Official `.ogg` Audio (`mcAudio.ts`)** — Native `<dialog>` showing pixelated official item PNGs, stack counts, NBT lore, and spatial Minecraft sound effects (chest creaks, barrel thuds, stone footsteps, item pops).

## Environment Variables

```env
NEXT_PUBLIC_DEMO_MODE=false   # true = simulate the engine and Minecraft in the browser
NEXT_PUBLIC_ENGINE_HTTP_URL=http://127.0.0.1:4000
NEXT_PUBLIC_ENGINE_WS_URL=ws://127.0.0.1:4000/ws
```

## Scripts (Windows PowerShell)

```powershell
npm run dev --workspace=@redisnt/web
npm run build --workspace=@redisnt/web
```
