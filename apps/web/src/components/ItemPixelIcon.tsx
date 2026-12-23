'use client';

import React, { useEffect, useState } from 'react';
import { loadAssetManifests } from '@/lib/textures';

interface ItemPixelIconProps {
  itemName: string;
  size?: number;
  className?: string;
}

/**
 * Renders the authentic official Minecraft 1.20.4 item PNG from `/mc-assets/items/<name>.png`
 * (pixelated, zero blur) when extracted via `npm run mc:assets`, falling back cleanly to
 * crisp 16x16 SVG pixel sprites if assets are not yet extracted.
 */
export function ItemPixelIcon({ itemName, size = 28, className }: ItemPixelIconProps) {
  const [hasOfficialPng, setHasOfficialPng] = useState(false);

  useEffect(() => {
    let active = true;
    void loadAssetManifests().then(({ mcTextures }) => {
      if (active) {
        setHasOfficialPng(mcTextures.has(`items/${itemName}.png`));
      }
    });
    return () => {
      active = false;
    };
  }, [itemName]);

  if (hasOfficialPng) {
    return (
      <img
        src={`/mc-assets/items/${itemName}.png`}
        alt=""
        width={size}
        height={size}
        aria-hidden="true"
        className={className}
        style={{ imageRendering: 'pixelated', width: size, height: size }}
      />
    );
  }

  // Fallback crisp SVG pixel art when official assets haven't been extracted yet
  switch (itemName) {
    case 'paper':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="2" width="9" height="12" fill="#e7e3d8" />
          <rect x="5" y="5" width="5" height="1" fill="#78716c" />
          <rect x="5" y="7" width="6" height="1" fill="#78716c" />
        </svg>
      );
    case 'gold_nugget':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="5" y="4" width="6" height="8" fill="#f59e0b" />
          <rect x="4" y="6" width="8" height="4" fill="#fbbf24" />
        </svg>
      );
    case 'emerald':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="5" y="2" width="6" height="12" fill="#10b981" />
          <rect x="6" y="4" width="4" height="8" fill="#34d399" />
        </svg>
      );
    case 'name_tag':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="7" width="8" height="6" fill="#d6b88d" />
          <rect x="5" y="5" width="7" height="6" fill="#e7cfa8" />
        </svg>
      );
    case 'amethyst_shard':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="7" y="2" width="3" height="12" fill="#a855f7" />
          <rect x="5" y="5" width="6" height="8" fill="#9333ea" />
        </svg>
      );
    case 'writable_book':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="3" width="9" height="11" fill="#7c2d12" />
          <rect x="10" y="2" width="4" height="2" fill="#f8fafc" />
        </svg>
      );
    case 'filled_map':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="2" y="2" width="12" height="12" fill="#d6c29b" />
          <rect x="4" y="4" width="4" height="4" fill="#65a30d" />
        </svg>
      );
    case 'shulker_box':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="2" y="2" width="12" height="12" fill="#6b4a6b" />
          <rect x="3" y="3" width="10" height="5" fill="#976797" />
          <rect x="3" y="3" width="10" height="1" fill="#b98ab9" />
          <rect x="2" y="8" width="12" height="1" fill="#3f2a3f" />
          <rect x="3" y="9" width="10" height="4" fill="#855c85" />
          <rect x="2" y="8" width="3" height="2" fill="#523852" />
          <rect x="11" y="8" width="3" height="2" fill="#523852" />
        </svg>
      );
    case 'experience_bottle':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="6" y="1" width="4" height="3" fill="#a8815a" />
          <rect x="4" y="5" width="8" height="9" fill="#cfe8d8" />
          <rect x="5" y="7" width="6" height="6" fill="#a3e635" />
          <rect x="6" y="8" width="2" height="2" fill="#ecfccb" />
        </svg>
      );
    case 'echo_shard':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="7" y="2" width="3" height="12" fill="#0e3a4a" />
          <rect x="5" y="5" width="5" height="7" fill="#155e75" />
          <rect x="7" y="4" width="1" height="6" fill="#22d3ee" />
        </svg>
      );
    case 'written_book':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="3" width="9" height="11" fill="#7c2d12" />
          <rect x="4" y="4" width="7" height="8" fill="#9a3412" />
          <rect x="10" y="2" width="3" height="3" fill="#c084fc" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="3" width="10" height="10" fill="#a8a29e" />
        </svg>
      );
  }
}
