#!/usr/bin/env node
/**
 * Extracts official Minecraft 1.20.4 block textures, entity models/skins,
 * item PNGs, and .ogg sound effects into gitignored `apps/web/public/mc-assets/`.
 *
 * Uses your local Minecraft installation if present (%APPDATA%/.minecraft/versions/1.20.4/1.20.4.jar
 * or --jar <path>), otherwise downloads the official Mojang 1.20.4 client jar and asset index
 * into gitignored `.mc-server/cache/`.
 *
 * Extracted assets remain gitignored so public GitHub forks do not redistribute Mojang binaries.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MC_VERSION = process.env.MC_VERSION || '1.20.4';
const CACHE_DIR = path.resolve(ROOT, '.mc-server', 'cache');
const OUT_DIR = path.resolve(ROOT, 'apps', 'web', 'public', 'mc-assets');

const JAR_TEXTURE_MAP = {
  // Block textures
  'blocks/polished_deepslate.png': 'assets/minecraft/textures/block/polished_deepslate.png',
  'blocks/deepslate_tiles.png': 'assets/minecraft/textures/block/deepslate_tiles.png',
  'blocks/deepslate_bricks.png': 'assets/minecraft/textures/block/deepslate_bricks.png',
  'blocks/smooth_stone.png': 'assets/minecraft/textures/block/smooth_stone.png',
  'blocks/stone_bricks.png': 'assets/minecraft/textures/block/stone_bricks.png',
  'blocks/quartz_block_side.png': 'assets/minecraft/textures/block/quartz_block_side.png',
  'blocks/quartz_block_top.png': 'assets/minecraft/textures/block/quartz_block_top.png',
  'blocks/quartz_block_bottom.png': 'assets/minecraft/textures/block/quartz_block_bottom.png',
  'blocks/sea_lantern.png': 'assets/minecraft/textures/block/sea_lantern.png',
  'blocks/cyan_concrete.png': 'assets/minecraft/textures/block/cyan_concrete.png',
  'blocks/yellow_concrete.png': 'assets/minecraft/textures/block/yellow_concrete.png',
  'blocks/lime_concrete.png': 'assets/minecraft/textures/block/lime_concrete.png',
  'blocks/orange_concrete.png': 'assets/minecraft/textures/block/orange_concrete.png',
  'blocks/purple_concrete.png': 'assets/minecraft/textures/block/purple_concrete.png',
  'blocks/barrel_side.png': 'assets/minecraft/textures/block/barrel_side.png',
  'blocks/barrel_top.png': 'assets/minecraft/textures/block/barrel_top.png',
  'blocks/barrel_bottom.png': 'assets/minecraft/textures/block/barrel_bottom.png',

  // Entity textures (real 64x64 Minecraft chest atlas + official player skins!)
  'entity/chest_normal.png': 'assets/minecraft/textures/entity/chest/normal.png',
  'entity/player_steve.png': 'assets/minecraft/textures/entity/player/wide/steve.png',
  'entity/player_kai.png': 'assets/minecraft/textures/entity/player/wide/kai.png',
  'entity/player_ari.png': 'assets/minecraft/textures/entity/player/wide/ari.png',
  'entity/player_makena.png': 'assets/minecraft/textures/entity/player/wide/makena.png',

  // Item textures
  'items/paper.png': 'assets/minecraft/textures/item/paper.png',
  'items/gold_nugget.png': 'assets/minecraft/textures/item/gold_nugget.png',
  'items/emerald.png': 'assets/minecraft/textures/item/emerald.png',
  'items/name_tag.png': 'assets/minecraft/textures/item/name_tag.png',
  'items/amethyst_shard.png': 'assets/minecraft/textures/item/amethyst_shard.png',
  'items/writable_book.png': 'assets/minecraft/textures/item/writable_book.png',
  'items/filled_map.png': 'assets/minecraft/textures/item/filled_map.png',
  'items/compass.png': 'assets/minecraft/textures/item/compass_16.png',
  'items/clock.png': 'assets/minecraft/textures/item/clock_00.png',
  'items/experience_bottle.png': 'assets/minecraft/textures/item/experience_bottle.png',
  'items/echo_shard.png': 'assets/minecraft/textures/item/echo_shard.png',
  'items/written_book.png': 'assets/minecraft/textures/item/written_book.png'
};

const SOUND_MAP = {
  'sounds/chest_open.ogg': 'minecraft/sounds/random/chestopen.ogg',
  'sounds/chest_close.ogg': 'minecraft/sounds/random/chestclosed.ogg',
  'sounds/barrel_open1.ogg': 'minecraft/sounds/block/barrel/open1.ogg',
  'sounds/barrel_open2.ogg': 'minecraft/sounds/block/barrel/open2.ogg',
  'sounds/barrel_close.ogg': 'minecraft/sounds/block/barrel/close.ogg',
  'sounds/step_stone1.ogg': 'minecraft/sounds/step/stone1.ogg',
  'sounds/step_stone2.ogg': 'minecraft/sounds/step/stone2.ogg',
  'sounds/step_stone3.ogg': 'minecraft/sounds/step/stone3.ogg',
  'sounds/step_stone4.ogg': 'minecraft/sounds/step/stone4.ogg',
  'sounds/block_place1.ogg': 'minecraft/sounds/block/deepslate/place1.ogg',
  'sounds/block_place2.ogg': 'minecraft/sounds/block/deepslate/place2.ogg',
  'sounds/item_pop.ogg': 'minecraft/sounds/random/pop.ogg',
  'sounds/ui_click.ogg': 'minecraft/sounds/random/click.ogg'
};

/**
 * Pure-Node zero-dependency ZIP entry extractor (reads Central Directory + inflates targets).
 */
function extractFromZip(zipBuffer, wantedEntryPaths) {
  const wanted = new Set(wantedEntryPaths);
  const found = new Map();

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid JAR/ZIP: EOCD signature not found');

  const cdCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  let cursor = zipBuffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdCount && found.size < wanted.size; i++) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid JAR/ZIP: Central Directory header mismatch');
    }
    const compression = zipBuffer.readUInt16LE(cursor + 10);
    const compSize = zipBuffer.readUInt32LE(cursor + 20);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const entryName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!wanted.has(entryName)) continue;

    // Parse Local File Header to get exact data start
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zipBuffer.subarray(dataStart, dataStart + compSize);

    if (compression === 0) {
      found.set(entryName, Buffer.from(rawSlice));
    } else if (compression === 8) {
      found.set(entryName, zlib.inflateRawSync(rawSlice));
    } else {
      throw new Error(`Unsupported ZIP compression ${compression} for ${entryName}`);
    }
  }

  return found;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'redisnt-asset-extractor/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

async function getVersionMetadata() {
  const manifest = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  const entry = manifest.versions.find((v) => v.id === MC_VERSION);
  if (!entry) throw new Error(`Minecraft version ${MC_VERSION} not found in Mojang manifest`);
  return fetchJson(entry.url);
}

async function ensureClientJar(versionMeta) {
  // 1. Check explicit --jar argument
  const jarArgIdx = process.argv.indexOf('--jar');
  if (jarArgIdx !== -1 && process.argv[jarArgIdx + 1]) {
    const customJar = path.resolve(process.argv[jarArgIdx + 1]);
    if (fs.existsSync(customJar)) {
      console.log(`[mc-assets] Using specified client JAR: ${customJar}`);
      return customJar;
    }
  }

  // 2. Check user's local .minecraft/versions/<ver>/<ver>.jar
  const appData = process.env.APPDATA || path.join(process.env.HOME || '', '.minecraft');
  const localJar = path.join(appData, '.minecraft', 'versions', MC_VERSION, `${MC_VERSION}.jar`);
  if (fs.existsSync(localJar)) {
    console.log(`[mc-assets] Found local Minecraft ${MC_VERSION} client JAR: ${localJar}`);
    return localJar;
  }

  // 3. Cache official Mojang client jar locally (gitignored)
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cachedJar = path.join(CACHE_DIR, `client-${MC_VERSION}.jar`);
  if (fs.existsSync(cachedJar) && fs.statSync(cachedJar).size > 10_000_000) {
    console.log(`[mc-assets] Using cached Minecraft ${MC_VERSION} client JAR: ${cachedJar}`);
    return cachedJar;
  }

  const clientUrl = versionMeta.downloads?.client?.url;
  if (!clientUrl) throw new Error('Client JAR download URL missing in Mojang metadata');
  console.log(`[mc-assets] Downloading official Minecraft ${MC_VERSION} client JAR...`);
  const res = await fetch(clientUrl, { headers: { 'User-Agent': 'redisnt-asset-extractor/1.0' } });
  if (!res.ok) throw new Error(`Failed downloading client JAR (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(cachedJar, buf);
  console.log(`[mc-assets] Saved ${cachedJar} (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
  return cachedJar;
}

async function main() {
  console.log(`[mc-assets] Extracting official Minecraft ${MC_VERSION} textures, skins & sounds...`);
  const versionMeta = await getVersionMetadata();
  const jarPath = await ensureClientJar(versionMeta);

  // Extract all textures & skins from client JAR
  const jarBuf = fs.readFileSync(jarPath);
  const wantedEntries = Object.values(JAR_TEXTURE_MAP);
  const extracted = extractFromZip(jarBuf, wantedEntries);

  const manifestOut = {
    version: MC_VERSION,
    extractedAt: new Date().toISOString(),
    textures: [],
    sounds: []
  };

  for (const [relOut, jarEntry] of Object.entries(JAR_TEXTURE_MAP)) {
    const data = extracted.get(jarEntry);
    if (!data) {
      console.warn(`[mc-assets] WARN: missing ${jarEntry} in JAR`);
      continue;
    }
    const dest = path.join(OUT_DIR, relOut);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    manifestOut.textures.push(relOut);
  }
  console.log(`[mc-assets] Extracted ${manifestOut.textures.length} official PNG textures & player skins.`);

  // Fetch official sound objects via assetIndex
  const assetIndexUrl = versionMeta.assetIndex?.url;
  if (assetIndexUrl) {
    const assetIndex = await fetchJson(assetIndexUrl);
    const objects = assetIndex.objects || {};
    const appData = process.env.APPDATA || '';
    const candidateObjectDirs = [
      path.join(appData, '.minecraft', 'assets', 'objects'),
      path.join(appData, 'ModrinthApp', 'meta', 'assets', 'objects'),
      path.join(appData, 'PrismLauncher', 'assets', 'objects'),
      path.join(appData, 'MultiMC', 'assets', 'objects')
    ].filter((dir) => fs.existsSync(dir));

    for (const [relOut, assetKey] of Object.entries(SOUND_MAP)) {
      const info = objects[assetKey];
      if (!info?.hash) {
        console.warn(`[mc-assets] WARN: sound ${assetKey} not found in asset index`);
        continue;
      }
      const prefix = info.hash.slice(0, 2);
      const dest = path.join(OUT_DIR, relOut);
      fs.mkdirSync(path.dirname(dest), { recursive: true });

      const localObj = candidateObjectDirs
        .map((dir) => path.join(dir, prefix, info.hash))
        .find((p) => fs.existsSync(p));

      if (localObj) {
        fs.copyFileSync(localObj, dest);
        manifestOut.sounds.push(relOut);
        continue;
      }

      try {
        const soundUrl = `https://resources.download.minecraft.net/${prefix}/${info.hash}`;
        const sRes = await fetch(soundUrl, { headers: { 'User-Agent': 'redisnt-asset-extractor/1.0' } });
        if (!sRes.ok) {
          console.warn(`[mc-assets] WARN: failed downloading ${assetKey} (${sRes.status})`);
          continue;
        }
        fs.writeFileSync(dest, Buffer.from(await sRes.arrayBuffer()));
        manifestOut.sounds.push(relOut);
      } catch (err) {
        console.warn(`[mc-assets] WARN: could not fetch ${assetKey}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log(`[mc-assets] Extracted ${manifestOut.sounds.length} official Minecraft .ogg sounds.`);
  }

  // The Vercel build refuses to publish a site with gaps.
  manifestOut.complete =
    manifestOut.textures.length === Object.keys(JAR_TEXTURE_MAP).length && manifestOut.sounds.length === Object.keys(SOUND_MAP).length;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifestOut, null, 2) + '\n', 'utf8');
  console.log(`[mc-assets] Complete! Manifest written to ${path.join(OUT_DIR, 'manifest.json')}`);
}

main().catch((err) => {
  console.error('[mc-assets] Failed:', err);
  process.exit(1);
});
