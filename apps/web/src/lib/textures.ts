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

const PAINTERS: Record<string, PixelPainter> = {
  polished_deepslate: (ctx) => {
    paintNoiseGrid(ctx, ['#3a3c42', '#42444c', '#35373e', '#484b54'], 101);
    ctx.fillStyle = '#26282e';
    ctx.fillRect(0, 0, 16, 1);
    ctx.fillRect(0, 15, 16, 1);
    ctx.fillRect(0, 0, 1, 16);
    ctx.fillRect(15, 0, 1, 16);
  },
  deepslate_tiles: (ctx) => {
    paintNoiseGrid(ctx, ['#2b2d33', '#32353d', '#25272d'], 202);
    ctx.fillStyle = '#181a20';
    for (let y = 0; y < 16; y += 4) ctx.fillRect(0, y, 16, 1);
    for (let row = 0; row < 4; row++) {
      const offset = (row % 2) * 4;
      for (let x = offset; x < 16; x += 8) ctx.fillRect(x, row * 4, 1, 4);
    }
  },
  deepslate_bricks: (ctx) => {
    paintNoiseGrid(ctx, ['#3c3f47', '#454852', '#34373f'], 303);
    ctx.fillStyle = '#202228';
    ctx.fillRect(0, 0, 16, 1);
    ctx.fillRect(0, 8, 16, 1);
    ctx.fillRect(0, 0, 1, 8);
    ctx.fillRect(8, 8, 1, 8);
  },
  smooth_stone: (ctx) => {
    paintNoiseGrid(ctx, ['#7a7d84', '#84878e', '#72757c', '#8b8e96'], 404);
    ctx.fillStyle = '#5f626a';
    ctx.fillRect(0, 15, 16, 1);
    ctx.fillRect(15, 0, 1, 16);
  },
  stone_bricks: (ctx) => {
    paintNoiseGrid(ctx, ['#6b7078', '#747982', '#61666e', '#7c818a'], 505);
    ctx.fillStyle = '#474b52';
    ctx.fillRect(0, 0, 16, 1);
    ctx.fillRect(0, 8, 16, 1);
    ctx.fillRect(7, 0, 1, 8);
    ctx.fillRect(15, 8, 1, 8);
  },
  quartz_block: (ctx) => {
    paintNoiseGrid(ctx, ['#e2dfd8', '#e9e6df', '#dad6ce', '#efede7'], 606);
    ctx.fillStyle = '#ccc7be';
    ctx.fillRect(0, 15, 16, 1);
    ctx.fillRect(15, 0, 1, 16);
  },
  sea_lantern: (ctx) => {
    paintNoiseGrid(ctx, ['#8ed7cf', '#a6e9e1', '#c7f7f0', '#70bfb7'], 707);
    ctx.fillStyle = '#e8fffb';
    ctx.fillRect(4, 4, 8, 8);
    ctx.fillStyle = '#5aa6a0';
    ctx.fillRect(0, 0, 16, 1);
    ctx.fillRect(0, 15, 16, 1);
    ctx.fillRect(0, 0, 1, 16);
    ctx.fillRect(15, 0, 1, 16);
  },
  cyan_concrete: (ctx) => paintNoiseGrid(ctx, ['#0e7490', '#0891b2', '#155e75'], 801),
  yellow_concrete: (ctx) => paintNoiseGrid(ctx, ['#ca8a04', '#eab308', '#a16207'], 802),
  lime_concrete: (ctx) => paintNoiseGrid(ctx, ['#16a34a', '#22c55e', '#15803d'], 803),
  orange_concrete: (ctx) => paintNoiseGrid(ctx, ['#ea580c', '#f97316', '#c2410c'], 804),
  purple_concrete: (ctx) => paintNoiseGrid(ctx, ['#9333ea', '#a855f7', '#7e22ce'], 805),
  chest_side: (ctx) => {
    paintNoiseGrid(ctx, ['#9c6b30', '#ad7838', '#8a5d27', '#b5803d'], 901);
    ctx.fillStyle = '#3b2410';
    ctx.fillRect(0, 0, 16, 2);
    ctx.fillRect(0, 14, 16, 2);
    ctx.fillRect(0, 0, 2, 16);
    ctx.fillRect(14, 0, 2, 16);
    ctx.fillStyle = '#231509';
    ctx.fillRect(0, 5, 16, 1);
  },
  chest_front: (ctx) => {
    PAINTERS.chest_side(ctx);
    // Silver/iron latch
    ctx.fillStyle = '#d1d5db';
    ctx.fillRect(6, 4, 4, 4);
    ctx.fillStyle = '#6b7280';
    ctx.fillRect(7, 6, 2, 2);
  },
  chest_top: (ctx) => {
    paintNoiseGrid(ctx, ['#a67335', '#b5803d', '#94632a'], 902);
    ctx.fillStyle = '#3b2410';
    ctx.fillRect(0, 0, 16, 2);
    ctx.fillRect(0, 14, 16, 2);
    ctx.fillRect(0, 0, 2, 16);
    ctx.fillRect(14, 0, 2, 16);
  },
  barrel_side: (ctx) => {
    paintNoiseGrid(ctx, ['#7c542f', '#8c6137', '#6c4827'], 903);
    // Vertical plank grooves
    ctx.fillStyle = '#4e3319';
    for (let x = 3; x < 16; x += 4) ctx.fillRect(x, 0, 1, 16);
    // Iron barrel hoops
    ctx.fillStyle = '#3f4550';
    ctx.fillRect(0, 2, 16, 2);
    ctx.fillRect(0, 12, 16, 2);
  },
  barrel_top: (ctx) => {
    paintNoiseGrid(ctx, ['#6f4b29', '#7d5631', '#624123'], 904);
    ctx.fillStyle = '#3f4550';
    ctx.fillRect(0, 0, 16, 2);
    ctx.fillRect(0, 14, 16, 2);
    ctx.fillRect(0, 0, 2, 16);
    ctx.fillRect(14, 0, 2, 16);
    // Lid handle cutout
    ctx.fillStyle = '#27190c';
    ctx.fillRect(5, 5, 6, 2);
  }
};

const textureCache = new Map<string, THREE.Texture>();
let manifestPromise: Promise<Set<string>> | null = null;

function loadCustomTextureManifest(): Promise<Set<string>> {
  if (manifestPromise) return manifestPromise;
  if (typeof window === 'undefined') {
    manifestPromise = Promise.resolve(new Set());
    return manifestPromise;
  }
  manifestPromise = fetch('/textures/custom/manifest.json')
    .then(async (res) => {
      if (!res.ok) return new Set<string>();
      const data = (await res.json()) as { overrides?: string[] };
      return new Set((data.overrides ?? []).map((s) => s.replace(/\.png$/i, '')));
    })
    .catch(() => new Set<string>());
  return manifestPromise;
}

export function getBlockTexture(name: string): THREE.Texture {
  const existing = textureCache.get(name);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  const painter = PAINTERS[name] ?? PAINTERS.stone_bricks;
  painter(ctx);

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  textureCache.set(name, tex);

  // Only request custom resource-pack PNGs declared in manifest.json (zero 404 noise)
  if (typeof window !== 'undefined') {
    void loadCustomTextureManifest().then((overrides) => {
      if (!overrides.has(name)) return;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.clearRect(0, 0, 16, 16);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, 16, 16);
        tex.needsUpdate = true;
      };
      img.src = `/textures/custom/${name}.png`;
    });
  }

  return tex;
}

export interface ItemIconMeta {
  label: string;
  color: string;
  bg: string;
  glyph: string;
}

export const ITEM_ICON_META: Record<string, ItemIconMeta> = {
  paper: { label: 'Paper (String)', color: '#f8fafc', bg: '#334155', glyph: '📄' },
  gold_nugget: { label: 'Gold Nugget (Integer)', color: '#facc15', bg: '#422006', glyph: '🪙' },
  emerald: { label: 'Emerald (List Elem)', color: '#34d399', bg: '#064e3b', glyph: '♦' },
  name_tag: { label: 'Name Tag (Hash Field)', color: '#fb923c', bg: '#431407', glyph: '🏷' },
  amethyst_shard: { label: 'Amethyst (Set Member)', color: '#c084fc', bg: '#3b0764', glyph: '❖' },
  writable_book: { label: 'Book & Quill (Large String)', color: '#fcd34d', bg: '#451a03', glyph: '📖' },
  filled_map: { label: 'Filled Map (DB Manifest)', color: '#fde047', bg: '#3f3f46', glyph: '🗺' },
  compass: { label: 'Compass (Overflow Pointer)', color: '#38bdf8', bg: '#0c4a6e', glyph: '🧭' },
  clock: { label: 'Clock (TTL)', color: '#fbbf24', bg: '#451a03', glyph: '🕒' }
};
