import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';

const REPO_ROOT = path.resolve(process.cwd(), '../..');

// Pick up NEXT_PUBLIC_* settings from the repo-root .env, which the engine already uses.
// Real environment variables and apps/web/.env* files take precedence.
const rootEnv = path.join(REPO_ROOT, '.env');
if (typeof parseEnv === 'function' && fs.existsSync(rootEnv)) {
  for (const [key, value] of Object.entries(parseEnv(fs.readFileSync(rootEnv, 'utf8')))) {
    if (key.startsWith('NEXT_PUBLIC_')) process.env[key] ??= value;
  }
}

const nextConfig: NextConfig = {
  transpilePackages: ['@redisnt/shared'],
  reactStrictMode: true,
  outputFileTracingRoot: REPO_ROOT,
  // Demo mode bundles the browser-safe engine core straight from apps/engine/src.
  experimental: { externalDir: true },
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js']
    };
    config.resolve.alias['prismarine-nbt'] = path.join(
      REPO_ROOT,
      'apps/engine/src/simulation/browserNbt.ts'
    );
    return config;
  }
};

export default nextConfig;
