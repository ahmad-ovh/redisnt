#!/usr/bin/env node
/**
 * Vercel build for `apps/web` (referenced by both vercel.json files, so it works whether the
 * project's Root Directory is the repository root or `apps/web`).
 *
 * - Fetches the official Minecraft textures & sounds from Mojang at build time, so they are on
 *   the deployed site without ever being committed.
 * - Turns demo mode ON unless NEXT_PUBLIC_DEMO_MODE=false is set, so a public deployment can
 *   never reach a real Minecraft server by accident.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_TEXTURES = 31;
const EXPECTED_SOUNDS = 13;

const demoMode = process.env.NEXT_PUBLIC_DEMO_MODE === 'false' ? 'false' : 'true';
const env = { ...process.env, NEXT_PUBLIC_DEMO_MODE: demoMode };

function run(command) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: ROOT, env, stdio: 'inherit', shell: true });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`"${command}" exited with ${code}`))));
  });
}

function assetsComplete() {
  try {
    const manifestPath = path.join(ROOT, 'apps/web/public/mc-assets/manifest.json');
    const { textures, sounds } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return textures.length === EXPECTED_TEXTURES && sounds.length === EXPECTED_SOUNDS;
  } catch {
    return false;
  }
}

/** Fails the build rather than publishing a site without its textures. */
async function fetchAssets() {
  for (let attempt = 1; attempt <= 3 && !assetsComplete(); attempt++) {
    await run('node scripts/extract-mc-assets.mjs').catch((err) => console.warn(`[vercel-build] ${err.message}`));
  }
  if (!assetsComplete()) throw new Error('Minecraft assets are incomplete after 3 attempts');
}

console.log(`[vercel-build] demo mode: ${demoMode}`);
try {
  await Promise.all([fetchAssets(), run('npm run build:shared')]);
  await run('npm run build:web');
} catch (err) {
  console.error('[vercel-build] Failed:', err.message);
  process.exit(1);
}
