import * as THREE from 'three';

type PixelPainter = (ctx: CanvasRenderingContext2D) => void;

function seededNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function paintNoiseRect(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  w: number,
  h: number,
  palette: string[],
  seed: number
): void {
  const rand = seededNoise(seed);
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

function paintBevelTile(
  ctx: CanvasRenderingContext2D,
  base: string[],
  highlight: string,
  shadow: string,
  seed: number
): void {
  paintNoiseRect(ctx, 0, 0, 16, 16, base, seed);
  ctx.fillStyle = highlight;
  ctx.fillRect(0, 0, 16, 1);
  ctx.fillRect(0, 0, 1, 16);
  ctx.fillStyle = shadow;
  ctx.fillRect(0, 15, 16, 1);
  ctx.fillRect(15, 0, 1, 16);
}

function paintBrickPattern(
  ctx: CanvasRenderingContext2D,
  bricks: string[],
  mortar: string,
  highlight: string,
  seed: number
): void {
  paintNoiseRect(ctx, 0, 0, 16, 16, bricks, seed);
  ctx.fillStyle = mortar;
  ctx.fillRect(0, 7, 16, 1);
  ctx.fillRect(0, 15, 16, 1);
  ctx.fillRect(7, 0, 1, 7);
  ctx.fillRect(15, 8, 1, 7);
  ctx.fillStyle = highlight;
  ctx.fillRect(0, 0, 7, 1);
  ctx.fillRect(8, 0, 8, 1);
  ctx.fillRect(0, 8, 15, 1);
}

function paintConcreteLane(
  ctx: CanvasRenderingContext2D,
  palette: string[],
  edge: string,
  seed: number
): void {
  paintNoiseRect(ctx, 0, 0, 16, 16, palette, seed);
  ctx.fillStyle = edge;
  ctx.fillRect(0, 15, 16, 1);
  ctx.fillRect(15, 0, 1, 16);
}

/**
 * 100% original procedural 16x16 architectural pixel-art fallbacks so Vercel/GitHub
 * deployments look sharp and intentional even without locally extracted Mojang PNGs.
 */
const FALLBACK_PAINTERS: Record<string, PixelPainter> = {
  polished_deepslate: (ctx) =>
    paintBevelTile(ctx, ['#2e3037', '#353841', '#282a31'], '#474b57', '#1a1c21', 101),
  deepslate_tiles: (ctx) => {
    paintNoiseRect(ctx, 0, 0, 16, 16, ['#26282e', '#2d3038', '#22242a'], 202);
    ctx.fillStyle = '#17181d';
    ctx.fillRect(0, 7, 16, 1);
    ctx.fillRect(0, 15, 16, 1);
    ctx.fillRect(7, 0, 1, 16);
    ctx.fillRect(15, 0, 1, 16);
    ctx.fillStyle = '#3a3e48';
    ctx.fillRect(1, 1, 5, 1);
    ctx.fillRect(9, 1, 5, 1);
    ctx.fillRect(1, 9, 5, 1);
    ctx.fillRect(9, 9, 5, 1);
  },
  deepslate_bricks: (ctx) =>
    paintBrickPattern(ctx, ['#343740', '#3d404a', '#2c2f37'], '#1b1d23', '#4b4f5c', 303),
  smooth_stone: (ctx) =>
    paintBevelTile(ctx, ['#7c8088', '#868a92', '#73777f'], '#9ca0a8', '#5c6068', 404),
  stone_bricks: (ctx) =>
    paintBrickPattern(ctx, ['#6c717a', '#767b85', '#626770'], '#4a4e56', '#8d929c', 505),
  quartz_block_side: (ctx) =>
    paintBevelTile(ctx, ['#e6e2da', '#ede9e1', '#dfd9cf'], '#f6f3ed', '#cac3b8', 606),
  quartz_block_top: (ctx) =>
    paintBevelTile(ctx, ['#ebe7df', '#f2eee6', '#e2ddd4'], '#faf8f4', '#cfc8bd', 607),
  quartz_block_bottom: (ctx) =>
    paintBevelTile(ctx, ['#ddd8cf', '#e4dfd6', '#d6d1c8'], '#ede9e1', '#bfb8ac', 608),
  sea_lantern: (ctx) => {
    paintNoiseRect(ctx, 0, 0, 16, 16, ['#79bdb8', '#8fd1cb', '#68aba6'], 707);
    ctx.fillStyle = '#bceee9';
    ctx.fillRect(2, 2, 12, 12);
    ctx.fillStyle = '#e7fffd';
    ctx.fillRect(4, 4, 8, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(6, 6, 4, 4);
  },
  cyan_concrete: (ctx) => paintConcreteLane(ctx, ['#0e7490', '#0891b2', '#155e75'], '#164e63', 801),
  yellow_concrete: (ctx) => paintConcreteLane(ctx, ['#ca8a04', '#eab308', '#b45309'], '#854d0e', 802),
  lime_concrete: (ctx) => paintConcreteLane(ctx, ['#16a34a', '#22c55e', '#15803d'], '#166534', 803),
  orange_concrete: (ctx) => paintConcreteLane(ctx, ['#ea580c', '#f97316', '#c2410c'], '#9a3412', 804),
  purple_concrete: (ctx) => paintConcreteLane(ctx, ['#9333ea', '#a855f7', '#7e22ce'], '#6b21a8', 805),
  barrel_side: (ctx) => {
    paintNoiseRect(ctx, 0, 0, 16, 16, ['#7e5530', '#8f6339', '#6e4928'], 903);
    // Vertical timber plank grooves
    ctx.fillStyle = '#53351b';
    for (const x of [3, 7, 11, 15]) ctx.fillRect(x, 0, 1, 16);
    // Two forged iron hoops
    ctx.fillStyle = '#3f434a';
    ctx.fillRect(0, 2, 16, 2);
    ctx.fillRect(0, 12, 16, 2);
    ctx.fillStyle = '#5c616b';
    ctx.fillRect(0, 2, 16, 1);
    ctx.fillRect(0, 12, 16, 1);
  },
  barrel_top: (ctx) => {
    paintBevelTile(ctx, ['#734d2b', '#835933', '#644224'], '#96683e', '#4b3018', 904);
    ctx.fillStyle = '#472d16';
    ctx.fillRect(2, 2, 12, 12);
    paintNoiseRect(ctx, 3, 3, 10, 10, ['#7f5631', '#8e6239', '#704b29'], 906);
    // Handle notch
    ctx.fillStyle = '#2d1c0d';
    ctx.fillRect(10, 6, 2, 4);
  },
  barrel_bottom: (ctx) =>
    paintBevelTile(ctx, ['#634224', '#704b28', '#56381e'], '#7e5630', '#3f2713', 905)
};

/**
 * Draws a UV-accurate 64x64 procedural timber-and-iron storage crate texture matching
 * `buildOfficialMinecraftChest`'s exact UV coordinates (100% original procedural art).
 */
function paintProceduralChestTexture(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = '#54371d';
  ctx.fillRect(0, 0, 64, 64);

  const paintOakFace = (x: number, y: number, w: number, h: number, seed: number) => {
    paintNoiseRect(ctx, x, y, w, h, ['#9a6835', '#a9743e', '#8b5c2d'], seed);
    // Horizontal plank seams
    ctx.fillStyle = '#6e4721';
    for (let row = y + 3; row < y + h - 1; row += 3) {
      ctx.fillRect(x + 1, row, w - 2, 1);
    }
    // Dark iron/oak border frame
    ctx.fillStyle = '#3b2613';
    ctx.fillRect(x, y, w, 1);
    ctx.fillRect(x, y + h - 1, w, 1);
    ctx.fillRect(x, y, 1, h);
    ctx.fillRect(x + w - 1, y, 1, h);
    // Corner iron rivets
    ctx.fillStyle = '#5b5e66';
    ctx.fillRect(x + 1, y + 1, 1, 1);
    ctx.fillRect(x + w - 2, y + 1, 1, 1);
    ctx.fillRect(x + 1, y + h - 2, 1, 1);
    ctx.fillRect(x + w - 2, y + h - 2, 1, 1);
  };

  // Lid top (28,0,14,14) & underside (14,0,14,14)
  paintOakFace(28, 0, 14, 14, 1201);
  ctx.fillStyle = '#25170b';
  ctx.fillRect(14, 0, 14, 14);
  ctx.fillStyle = '#3d2714';
  ctx.fillRect(15, 1, 12, 12);
  ctx.fillStyle = '#1b1007';
  ctx.fillRect(16, 2, 10, 10);

  // Lid sides (0..56, 14, 14x5)
  for (let i = 0; i < 4; i++) {
    paintOakFace(i * 14, 14, 14, 5, 1210 + i);
  }

  // Base interior (14,19,14,14) & bottom (28,19,14,14)
  ctx.fillStyle = '#1a1109';
  ctx.fillRect(14, 19, 14, 14);
  ctx.fillStyle = '#4a3019';
  ctx.fillRect(14, 19, 14, 1);
  ctx.fillRect(14, 32, 14, 1);
  ctx.fillRect(14, 19, 1, 14);
  ctx.fillRect(27, 19, 1, 14);
  paintOakFace(28, 19, 14, 14, 1220);

  // Base sides (0..56, 33, 14x10)
  for (let i = 0; i < 4; i++) {
    paintOakFace(i * 14, 33, 14, 10, 1230 + i);
  }

  // 3D protruding brass latch UV region (0, 0, 6, 6)
  ctx.fillStyle = '#b7913d';
  ctx.fillRect(0, 0, 6, 6);
  ctx.fillStyle = '#e6c66d';
  ctx.fillRect(1, 1, 4, 2);
  ctx.fillStyle = '#6f551e';
  ctx.fillRect(1, 4, 4, 1);
}

interface WorkerPalette {
  skin: string[];
  hair: string;
  jacket: string[];
  accent: string;
  pants: string[];
  boots: string;
  eye: string;
}

const WORKER_PALETTES: Record<string, WorkerPalette> = {
  player_steve: {
    skin: ['#d8a982', '#cf9f77', '#e0b38d'],
    hair: '#3b281c',
    jacket: ['#dc2626', '#ef4444', '#b91c1c'],
    accent: '#fbbf24',
    pants: ['#273244', '#1f2937', '#334155'],
    boots: '#18181b',
    eye: '#1f2937'
  },
  player_kai: {
    skin: ['#f0c7a4', '#e6bb96', '#f5d1b0'],
    hair: '#222633',
    jacket: ['#0d9488', '#14b8a6', '#0f766e'],
    accent: '#f8fafc',
    pants: ['#292524', '#1c1917', '#44403c'],
    boots: '#0f172a',
    eye: '#0f172a'
  },
  player_ari: {
    skin: ['#c48a62', '#b97e57', '#ce946c'],
    hair: '#5c2d16',
    jacket: ['#d97706', '#f59e0b', '#b45309'],
    accent: '#fef3c7',
    pants: ['#312e81', '#1e1b4b', '#3730a3'],
    boots: '#1c1917',
    eye: '#1c1917'
  },
  player_makena: {
    skin: ['#8d5a3b', '#815033', '#996444'],
    hair: '#171717',
    jacket: ['#7c3aed', '#8b5cf6', '#6d28d9'],
    accent: '#e9d5ff',
    pants: ['#1f2937', '#111827', '#374151'],
    boots: '#09090b',
    eye: '#09090b'
  }
};

/**
 * Paints an original 64x64 voxel-engineer character skin matching standard box-model UVs
 * so workers on Vercel look like crisp, distinct warehouse operators (zero Mojang IP).
 */
function paintProceduralWorkerSkin(ctx: CanvasRenderingContext2D, entityName: string): void {
  const pal = WORKER_PALETTES[entityName] ?? WORKER_PALETTES.player_steve;
  ctx.clearRect(0, 0, 64, 64);

  // Head base (0..32, 0..16): face front is (8,8,8,8), top (8,0,8,8), sides (0,8,8,8)&(16,8,8,8), back (24,8,8,8)
  paintNoiseRect(ctx, 0, 0, 32, 16, pal.skin, 301);
  // Hair cap on top, back, and upper sides
  ctx.fillStyle = pal.hair;
  ctx.fillRect(8, 0, 8, 8);
  ctx.fillRect(24, 8, 8, 6);
  ctx.fillRect(0, 8, 8, 3);
  ctx.fillRect(16, 8, 8, 3);
  ctx.fillRect(8, 8, 8, 2);
  // Crisp headset/visor accent strip across forehead
  ctx.fillStyle = pal.accent;
  ctx.fillRect(8, 9, 8, 1);
  // Eyes & smile on front face (8..16, 8..16)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(9, 11, 2, 1);
  ctx.fillRect(13, 11, 2, 1);
  ctx.fillStyle = pal.eye;
  ctx.fillRect(10, 11, 1, 1);
  ctx.fillRect(13, 11, 1, 1);
  ctx.fillStyle = '#7c4a31';
  ctx.fillRect(11, 14, 2, 1);

  // Torso (16..40, 16..32) — color-coded warehouse jacket + hi-vis stripe + utility belt
  paintNoiseRect(ctx, 16, 16, 24, 16, pal.jacket, 302);
  ctx.fillStyle = pal.accent;
  ctx.fillRect(20, 22, 8, 2);
  ctx.fillRect(32, 22, 8, 2);
  ctx.fillStyle = '#1c1917';
  ctx.fillRect(16, 29, 24, 2);
  ctx.fillStyle = '#e5e7eb';
  ctx.fillRect(23, 29, 2, 2);

  // Arms: Right arm (40..56, 16..32) & Left arm (32..48, 48..64)
  const paintArm = (u: number, v: number, seed: number) => {
    paintNoiseRect(ctx, u, v, 16, 16, pal.jacket, seed);
    // Cuff + hands
    ctx.fillStyle = pal.accent;
    ctx.fillRect(u, v + 10, 16, 1);
    paintNoiseRect(ctx, u, v + 11, 16, 5, pal.skin, seed + 10);
  };
  paintArm(40, 16, 303);
  paintArm(32, 48, 304);

  // Legs: Right leg (0..16, 16..32) & Left leg (16..32, 48..64)
  const paintLeg = (u: number, v: number, seed: number) => {
    paintNoiseRect(ctx, u, v, 16, 16, pal.pants, seed);
    ctx.fillStyle = pal.boots;
    ctx.fillRect(u, v + 12, 16, 4);
  };
  paintLeg(0, 16, 305);
  paintLeg(16, 48, 306);
}

function paintProceduralItem(ctx: CanvasRenderingContext2D, itemName: string): void {
  ctx.clearRect(0, 0, 16, 16);
  switch (itemName) {
    case 'paper':
      ctx.fillStyle = '#e7e3d8';
      ctx.fillRect(3, 2, 10, 12);
      ctx.fillStyle = '#a8a29e';
      ctx.fillRect(5, 5, 6, 1);
      ctx.fillRect(5, 8, 6, 1);
      ctx.fillRect(5, 11, 4, 1);
      break;
    case 'gold_nugget':
      ctx.fillStyle = '#d97706';
      ctx.fillRect(4, 4, 8, 8);
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(5, 3, 6, 7);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(6, 5, 2, 2);
      break;
    case 'emerald':
      ctx.fillStyle = '#059669';
      ctx.fillRect(4, 2, 8, 12);
      ctx.fillStyle = '#10b981';
      ctx.fillRect(5, 3, 6, 10);
      ctx.fillStyle = '#6ee7b7';
      ctx.fillRect(6, 4, 3, 5);
      break;
    case 'name_tag':
      ctx.fillStyle = '#b48a5a';
      ctx.fillRect(2, 6, 10, 6);
      ctx.fillStyle = '#e5cba4';
      ctx.fillRect(3, 7, 8, 4);
      ctx.fillStyle = '#78716c';
      ctx.fillRect(11, 4, 3, 3);
      break;
    case 'amethyst_shard':
      ctx.fillStyle = '#7e22ce';
      ctx.fillRect(5, 4, 6, 10);
      ctx.fillStyle = '#a855f7';
      ctx.fillRect(6, 2, 4, 10);
      ctx.fillStyle = '#e9d5ff';
      ctx.fillRect(7, 3, 2, 5);
      break;
    case 'writable_book':
      ctx.fillStyle = '#7c2d12';
      ctx.fillRect(3, 3, 9, 11);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(4, 4, 7, 2);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(10, 1, 4, 3);
      break;
    case 'compass':
      ctx.fillStyle = '#57534e';
      ctx.fillRect(3, 3, 10, 10);
      ctx.fillStyle = '#d6d3d1';
      ctx.fillRect(4, 4, 8, 8);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(7, 5, 2, 4);
      break;
    case 'filled_map':
      ctx.fillStyle = '#d6c29b';
      ctx.fillRect(2, 2, 12, 12);
      ctx.fillStyle = '#65a30d';
      ctx.fillRect(4, 4, 4, 4);
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(8, 8, 4, 4);
      break;
    case 'shulker_box':
      ctx.fillStyle = '#6b4a6b';
      ctx.fillRect(2, 2, 12, 12);
      ctx.fillStyle = '#976797';
      ctx.fillRect(3, 3, 10, 5);
      ctx.fillStyle = '#b98ab9';
      ctx.fillRect(3, 3, 10, 1);
      ctx.fillStyle = '#3f2a3f';
      ctx.fillRect(2, 8, 12, 1);
      ctx.fillStyle = '#855c85';
      ctx.fillRect(3, 9, 10, 4);
      ctx.fillStyle = '#523852';
      ctx.fillRect(2, 8, 3, 2);
      ctx.fillStyle = '#523852';
      ctx.fillRect(11, 8, 3, 2);
      break;
    case 'experience_bottle':
      ctx.fillStyle = '#a8815a';
      ctx.fillRect(6, 1, 4, 3);
      ctx.fillStyle = '#cfe8d8';
      ctx.fillRect(4, 5, 8, 9);
      ctx.fillStyle = '#a3e635';
      ctx.fillRect(5, 7, 6, 6);
      ctx.fillStyle = '#ecfccb';
      ctx.fillRect(6, 8, 2, 2);
      break;
    case 'echo_shard':
      ctx.fillStyle = '#0e3a4a';
      ctx.fillRect(7, 2, 3, 12);
      ctx.fillStyle = '#155e75';
      ctx.fillRect(5, 5, 5, 7);
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(7, 4, 1, 6);
      break;
    case 'written_book':
      ctx.fillStyle = '#7c2d12';
      ctx.fillRect(3, 3, 9, 11);
      ctx.fillStyle = '#9a3412';
      ctx.fillRect(4, 4, 7, 8);
      ctx.fillStyle = '#c084fc';
      ctx.fillRect(10, 2, 3, 3);
      break;
    case 'redstone':
      ctx.fillStyle = '#b91c1c';
      ctx.fillRect(4, 5, 8, 7);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(5, 4, 6, 6);
      ctx.fillStyle = '#fca5a5';
      ctx.fillRect(7, 5, 2, 2);
      break;
    default:
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(4, 4, 8, 8);
      break;
  }
}

export interface AssetManifestState {
  mcTextures: Set<string>;
  mcSounds: Set<string>;
  customOverrides: Set<string>;
}

let manifestsPromise: Promise<AssetManifestState> | null = null;

export function loadAssetManifests(): Promise<AssetManifestState> {
  if (manifestsPromise) return manifestsPromise;
  if (typeof window === 'undefined') {
    manifestsPromise = Promise.resolve({
      mcTextures: new Set(),
      mcSounds: new Set(),
      customOverrides: new Set()
    });
    return manifestsPromise;
  }

  manifestsPromise = Promise.all([
    fetch('/mc-assets/manifest.json')
      .then(async (r) => {
        if (!r.ok) return { textures: new Set<string>(), sounds: new Set<string>() };
        const data = (await r.json()) as { textures?: string[]; sounds?: string[] };
        return {
          textures: new Set(data.textures ?? []),
          sounds: new Set((data.sounds ?? []).map((s) => `/mc-assets/${s}`))
        };
      })
      .catch(() => ({ textures: new Set<string>(), sounds: new Set<string>() })),
    fetch('/textures/custom/manifest.json')
      .then(async (r) => {
        if (!r.ok) return new Set<string>();
        const data = (await r.json()) as { overrides?: string[] };
        return new Set((data.overrides ?? []).map((s) => s.replace(/\.png$/i, '')));
      })
      .catch(() => new Set<string>())
  ]).then(([mc, customOverrides]) => ({
    mcTextures: mc.textures,
    mcSounds: mc.sounds,
    customOverrides
  }));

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
 * Loads a block texture from `/textures/custom/<name>.png` (highest priority, great for CC0 packs
 * on Vercel) or locally extracted `/mc-assets/blocks/<name>.png`, with crisp procedural pixel art.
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
 * Loads a 64x64 entity texture (`chest_normal`, `player_steve`, `player_kai`, `player_ari`,
 * `player_makena`) with UV-accurate procedural pixel art when `/mc-assets/` is absent.
 */
export function getEntityTexture(entityName: string, fallbackColor = '#9c6b30'): THREE.Texture {
  const cacheKey = `entity:${entityName}`;
  const existing = textureCache.get(cacheKey);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  if (entityName === 'chest_normal') {
    paintProceduralChestTexture(ctx);
  } else if (entityName.startsWith('player_')) {
    paintProceduralWorkerSkin(ctx, entityName);
  } else {
    ctx.fillStyle = fallbackColor;
    ctx.fillRect(0, 0, 64, 64);
  }

  const tex = configurePixelTexture(new THREE.CanvasTexture(canvas));
  textureCache.set(cacheKey, tex);

  if (typeof window !== 'undefined') {
    void loadAssetManifests().then(({ mcTextures, customOverrides }) => {
      if (customOverrides.has(`entity/${entityName}`)) {
        loadImageIntoCanvasTexture(`/textures/custom/entity/${entityName}.png`, tex, canvas, ctx, false);
        return;
      }
      const rel = `entity/${entityName}.png`;
      if (mcTextures.has(rel)) {
        loadImageIntoCanvasTexture(`/mc-assets/${rel}`, tex, canvas, ctx, false);
      }
    });
  }

  return tex;
}

/**
 * Loads a 16x16 item PNG texture for held items in 3D workers' hands, falling back to
 * original 16x16 procedural pixel icons when `/mc-assets/` is not present.
 */
export function getItemTexture(itemName: string): THREE.Texture {
  const cacheKey = `item:${itemName}`;
  const existing = textureCache.get(cacheKey);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  paintProceduralItem(ctx, itemName);

  const tex = configurePixelTexture(new THREE.CanvasTexture(canvas));
  textureCache.set(cacheKey, tex);

  if (typeof window !== 'undefined') {
    void loadAssetManifests().then(({ mcTextures, customOverrides }) => {
      if (customOverrides.has(`items/${itemName}`)) {
        loadImageIntoCanvasTexture(`/textures/custom/items/${itemName}.png`, tex, canvas, ctx, false);
        return;
      }
      const rel = `items/${itemName}.png`;
      if (mcTextures.has(rel)) {
        loadImageIntoCanvasTexture(`/mc-assets/${rel}`, tex, canvas, ctx, false);
      }
    });
  }

  return tex;
}
