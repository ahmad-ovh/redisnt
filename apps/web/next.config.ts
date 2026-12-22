import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@redisnt/shared'],
  reactStrictMode: true
};

export default nextConfig;
