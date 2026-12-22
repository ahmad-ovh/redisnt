import * as THREE from 'three';

type PixelPainter = (ctx: CanvasRenderingContext2D) => void;

function seededNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function paintNoiseGrid(
  ctx: CanvasRenderingContext2D,
  palette: string[],
  seed: number
): void {
  const rand = seededNoise(seed);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

const FALLBACK_PAINTERS: Record<string, PixelPainter> = {
  polished_deepslate: (ctx) => paintNoiseGrid(ctx, ['#3a3c42', '#42444c', '#35373e'], 101),
  deepslate_tiles: (ctx) => paintNoiseGrid(ctx, ['#2b2d33', '#32353d', '#25272d'], 202),
  deepslate_bricks: (ctx) => paintNoiseGrid(ctx, ['#3c3f47', '#454852', '#34373f'], 303),
  smooth_stone: (ctx) => paintNoiseGrid(ctx, ['#7a7d84', '#84878e', '#72757c'], 404),
  stone_bricks: (ctx) => paintNoiseGrid(ctx, ['#6b7078', '#747982', '#61666e'], 505),
  quartz_block_side: (ctx) => paintNoiseGrid(ctx, ['#e2dfd8', '#e9e6df', '#dad6ce'], 606),
  quartz_block_top: (ctx) => paintNoiseGrid(ctx, ['#e5e2db', '#ece9e2', '#ddd9d1'], 607),
  quartz_block_bottom: (ctx) => paintNoiseGrid(ctx, ['#dcd8d0', '#e3dfd7', '#d5d1c9'], 608),
  sea_lantern: (ctx) => paintNoiseGrid(ctx, ['#8ed7cf', '#a6e9e1', '#c7f7f0'], 707),
  cyan_concrete: (ctx) => paintNoiseGrid(ctx, ['#0e7490', '#0891b2', '#155e75'], 801),
  yellow_concrete: (ctx) => paintNoiseGrid(ctx, ['#ca8a04', '#eab308', '#a16207'], 802),
  lime_concrete: (ctx) => paintNoiseGrid(ctx, ['#16a34a', '#22c55e', '#15803d'], 803),
  orange_concrete: (ctx) => paintNoiseGrid(ctx, ['#ea580c', '#f97316', '#c2410c'], 804),
  purple_concrete: (ctx) => paintNoiseGrid(ctx, ['#9333ea', '#a855f7', '#7e22ce'], 805),
  barrel_side: (ctx) => paintNoiseGrid(ctx, ['#7c542f', '#8c6137', '#6c4827'], 903),
  barrel_top: (ctx) => paintNoiseGrid(ctx, ['#6f4b29', '#7d5631', '#624123'], 904),
  barrel_bottom: (ctx) => paintNoiseGrid(ctx, ['#634223', '#704b28', '#583a1f'], 905)
};

interface AssetManifestState {
  mcTextures: Set<string>;
  customOverrides: Set<string>;
}

let manifestsPromise: Promise<AssetManifestState> | null = null;

export function loadAssetManifests(): Promise<AssetManifestState> {
  if (manifestsPromise) return manifestsPromise;
  if (typeof window === 'undefined') {
    manifestsPromise = Promise.resolve({ mcTextures: new Set(), customOverrides: new Set() });
    return manifestsPromise;
  }

  manifestsPromise = Promise.all([
    fetch('/mc-assets/manifest.json')
      .then(async (r) => {
        if (!r.ok) return new Set<string>();
        const data = (await r.json()) as { textures?: string[] };
        return new Set(data.textures ?? []);
      })
      .catch(() => new Set<string>()),
    fetch('/textures/custom/manifest.json')
      .then(async (r) => {
        if (!r.ok) return new Set<string>();
        const data = (await r.json()) as { overrides?: string[] };
        return new Set((data.overrides ?? []).map((s) => s.replace(/\.png$/i, '')));
      })
      .catch(() => new Set<string>())
  ]).then(([mcTextures, customOverrides]) => ({ mcTextures, customOverrides }));

  return manifestsPromise;
}

const textureCache = new Map<string, THREE.Texture>();
const animatedTextures: Array<{ tex: THREE.Texture; frames: number }> = [];

/**
 * Advances animated official Minecraft textures (like the 5-frame vertical `sea_lantern.png`).
 */
export function tickAnimatedBlockTextures(elapsedSeconds: number): void {
  for (const entry of animatedTextures) {
    const frame = Math.floor(elapsedSeconds * 3.5) % entry.frames;
    entry.tex.offset.y = 1 - (frame + 1) / entry.frames;
  }
}

function configurePixelTexture(tex: THREE.Texture): THREE.Texture {
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function loadImageIntoCanvasTexture(
  url: string,
  tex: THREE.Texture,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  supportAnimation = false
): void {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.clearRect(0, 0, img.width, img.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0);

    // Handle vertical sprite-strip animations (e.g. official 16x80 sea_lantern.png = 5 frames)
    if (supportAnimation && img.height > img.width && img.height % img.width === 0) {
      const frames = img.height / img.width;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(1, 1 / frames);
      tex.offset.set(0, 1 - 1 / frames);
      if (!animatedTextures.some((e) => e.tex === tex)) {
        animatedTextures.push({ tex, frames });
      }
    }
    tex.needsUpdate = true;
  };
  img.src = url;
}

/**
 * Loads an official Minecraft 1.20.4 block texture from `/mc-assets/blocks/<name>.png`
 * (or custom override in `/textures/custom/<name>.png`), with crisp procedural fallback.
 */
export function getBlockTexture(name: string): THREE.Texture {
  const existing = textureCache.get(`block:${name}`);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  const painter = FALLBACK_PAINTERS[name] ?? FALLBACK_PAINTERS.stone_bricks;
  painter(ctx);

  const tex = configurePixelTexture(new THREE.CanvasTexture(canvas));
  textureCache.set(`block:${name}`, tex);

  if (typeof window !== 'undefined') {
    void loadAssetManifests().then(({ mcTextures, customOverrides }) => {
      if (customOverrides.has(name)) {
        loadImageIntoCanvasTexture(`/textures/custom/${name}.png`, tex, canvas, ctx, name === 'sea_lantern');
        return;
      }
      const rel = `blocks/${name}.png`;
      if (mcTextures.has(rel)) {
        loadImageIntoCanvasTexture(`/mc-assets/${rel}`, tex, canvas, ctx, name === 'sea_lantern');
      }
    });
  }

  return tex;
}

/**
 * Loads an official 64x64 Minecraft entity texture (e.g. `chest_normal`, `player_steve`,
 * `player_kai`, `player_ari`, `player_makena`) with crisp NearestFilter pixels.
 */
export function getEntityTexture(entityName: string, fallbackColor = '#9c6b30'): THREE.Texture {
  const cacheKey = `entity:${entityName}`;
  const existing = textureCache.get(cacheKey);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = fallbackColor;
  ctx.fillRect(0, 0, 64, 64);

  const tex = configurePixelTexture(new THREE.CanvasTexture(canvas));
  textureCache.set(cacheKey, tex);

  if (typeof window !== 'undefined') {
    void loadAssetManifests().then(({ mcTextures }) => {
      const rel = `entity/${entityName}.png`;
      if (mcTextures.has(rel)) {
        loadImageIntoCanvasTexture(`/mc-assets/${rel}`, tex, canvas, ctx, false);
      }
    });
  }

  return tex;
}

/**
 * Loads an official 16x16 Minecraft item PNG texture for held items in 3D workers' hands.
 */
export function getItemTexture(itemName: string): THREE.Texture {
  const cacheKey = `item:${itemName}`;
  const existing = textureCache.get(cacheKey);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fbbf24';
  ctx.fillRect(3, 3, 10, 10);

  const tex = configurePixelTexture(new THREE.CanvasTexture(canvas));
  textureCache.set(cacheKey, tex);

  if (typeof window !== 'undefined') {
    void loadAssetManifests().then(({ mcTextures }) => {
      const rel = `items/${itemName}.png`;
      if (mcTextures.has(rel)) {
        loadImageIntoCanvasTexture(`/mc-assets/${rel}`, tex, canvas, ctx, false);
      }
    });
  }

  return tex;
}
