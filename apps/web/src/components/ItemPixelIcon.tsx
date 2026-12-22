'use client';

import React from 'react';

interface ItemPixelIconProps {
  itemName: string;
  size?: number;
  className?: string;
}

/**
 * Crisp 16x16 pixel-art SVG sprites (`shapeRendering="crispEdges"`) for each
 * Minecraft storage primitive — zero OS emoji inconsistency.
 */
export function ItemPixelIcon({ itemName, size = 28, className }: ItemPixelIconProps) {
  switch (itemName) {
    case 'paper':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="2" width="9" height="12" fill="#e7e3d8" />
          <rect x="11" y="2" width="2" height="3" fill="#b8b2a6" />
          <rect x="3" y="13" width="10" height="1" fill="#9c968a" />
          <rect x="12" y="4" width="1" height="10" fill="#9c968a" />
          <rect x="5" y="5" width="5" height="1" fill="#78716c" />
          <rect x="5" y="7" width="6" height="1" fill="#78716c" />
          <rect x="5" y="9" width="4" height="1" fill="#a8a29e" />
        </svg>
      );

    case 'gold_nugget':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="5" y="4" width="6" height="8" fill="#f59e0b" />
          <rect x="4" y="6" width="8" height="4" fill="#fbbf24" />
          <rect x="6" y="3" width="4" height="2" fill="#fde047" />
          <rect x="5" y="5" width="3" height="2" fill="#fef08a" />
          <rect x="7" y="10" width="4" height="2" fill="#b45309" />
          <rect x="10" y="7" width="2" height="3" fill="#d97706" />
        </svg>
      );

    case 'emerald':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="5" y="2" width="6" height="12" fill="#10b981" />
          <rect x="4" y="4" width="8" height="8" fill="#059669" />
          <rect x="6" y="4" width="4" height="8" fill="#34d399" />
          <rect x="6" y="4" width="2" height="4" fill="#a7f3d0" />
          <rect x="9" y="9" width="2" height="3" fill="#047857" />
        </svg>
      );

    case 'name_tag':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="9" y="2" width="4" height="2" fill="#a8a29e" />
          <rect x="11" y="3" width="2" height="3" fill="#78716c" />
          <rect x="3" y="7" width="8" height="6" fill="#d6b88d" />
          <rect x="5" y="5" width="7" height="6" fill="#e7cfa8" />
          <rect x="9" y="6" width="2" height="2" fill="#44403c" />
          <rect x="4" y="9" width="5" height="1" fill="#78350f" />
          <rect x="4" y="11" width="3" height="1" fill="#92400e" />
        </svg>
      );

    case 'amethyst_shard':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="7" y="2" width="3" height="12" fill="#a855f7" />
          <rect x="5" y="5" width="6" height="8" fill="#9333ea" />
          <rect x="4" y="9" width="8" height="4" fill="#7e22ce" />
          <rect x="7" y="3" width="2" height="6" fill="#e9d5ff" />
          <rect x="6" y="6" width="1" height="4" fill="#d8b4fe" />
        </svg>
      );

    case 'writable_book':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="3" width="9" height="11" fill="#7c2d12" />
          <rect x="4" y="4" width="7" height="9" fill="#9a3412" />
          <rect x="5" y="5" width="5" height="2" fill="#fde68a" />
          <rect x="11" y="4" width="2" height="9" fill="#f5f0e6" />
          {/* Feather quill */}
          <rect x="10" y="2" width="4" height="2" fill="#f8fafc" />
          <rect x="9" y="4" width="3" height="2" fill="#cbd5e1" />
          <rect x="8" y="6" width="2" height="2" fill="#475569" />
        </svg>
      );

    case 'filled_map':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="2" y="2" width="12" height="12" fill="#d6c29b" />
          <rect x="3" y="3" width="10" height="10" fill="#eadbb8" />
          <rect x="4" y="4" width="4" height="4" fill="#65a30d" />
          <rect x="8" y="6" width="4" height="5" fill="#0284c7" />
          <rect x="5" y="9" width="3" height="2" fill="#ca8a04" />
          <rect x="6" y="6" width="2" height="2" fill="#ef4444" />
        </svg>
      );

    case 'compass':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="5" y="2" width="6" height="12" fill="#57534e" />
          <rect x="3" y="4" width="10" height="8" fill="#78716c" />
          <rect x="5" y="4" width="6" height="8" fill="#1c1917" />
          <rect x="4" y="5" width="8" height="6" fill="#292524" />
          <rect x="8" y="5" width="2" height="3" fill="#ef4444" />
          <rect x="6" y="8" width="2" height="3" fill="#e7e5e4" />
        </svg>
      );

    default:
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" className={className} aria-hidden="true">
          <rect x="3" y="3" width="10" height="10" fill="#a8a29e" />
          <rect x="5" y="5" width="6" height="6" fill="#e7e5e4" />
        </svg>
      );
  }
}
