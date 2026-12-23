'use client';

import React from 'react';
import { Play, Stop } from '@phosphor-icons/react';
import { GRAND_TOUR, SHOWCASES, type Showcase } from '@/lib/showcases';
import type { ShowcaseProgress } from '@/lib/useShowcase';
import { ItemPixelIcon } from './ItemPixelIcon';

interface ShowcaseMenuProps {
  disabled: boolean;
  onPlay: (showcase: Showcase) => void;
}

/** One-click demos, with the full tour as the obvious first choice. */
export function ShowcaseMenu({ disabled, onPlay }: ShowcaseMenuProps) {
  return (
    <div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onPlay(GRAND_TOUR)}
        className="flex w-full items-center gap-3 rounded-lg bg-red-500 px-3 py-2.5 text-left text-white transition hover:bg-red-400 disabled:opacity-40"
      >
        <Play className="h-5 w-5 shrink-0" weight="fill" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{GRAND_TOUR.title}</span>
          <span className="block text-xs text-white/85">{GRAND_TOUR.blurb}</span>
        </span>
        <span className="shrink-0 font-mono text-[11px] text-white/85">{GRAND_TOUR.duration}</span>
      </button>

      <div className="mt-1.5 grid grid-cols-1 gap-0.5 sm:grid-cols-2">
        {SHOWCASES.map((showcase) => (
          <button
            key={showcase.id}
            type="button"
            disabled={disabled}
            onClick={() => onPlay(showcase)}
            className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-left transition hover:bg-white/[0.07] disabled:opacity-40"
          >
            <span className="mc-slot flex h-10 w-10 shrink-0 items-center justify-center rounded-md">
              <ItemPixelIcon itemName={showcase.icon} size={26} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-xs font-medium text-[#f3efe8]">{showcase.title}</span>
                <span className="shrink-0 font-mono text-[10px] text-[#8f867b]">{showcase.duration}</span>
              </span>
              <span className="block text-[11px] leading-snug text-[#9b9286]">{showcase.blurb}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

interface ShowcaseCaptionProps {
  progress: ShowcaseProgress;
  onStop: () => void;
}

/** Narration for the running showcase. */
export function ShowcaseCaption({ progress, onStop }: ShowcaseCaptionProps) {
  return (
    <div className="hud-glass mb-2 overflow-hidden rounded-2xl">
      <div className="flex items-center gap-4 px-5 py-3.5">
        <p aria-live="polite" className="min-w-0 flex-1 text-base font-medium leading-snug text-[#faf7f2]">
          {progress.caption}
        </p>
        <button
          type="button"
          onClick={onStop}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-[#e7e0d6] transition hover:bg-white/20"
        >
          <Stop className="h-3.5 w-3.5" weight="fill" />
          Stop
        </button>
      </div>
      <div className="h-0.5 bg-white/[0.06]">
        <div
          className="h-full bg-red-500 transition-[width] duration-500"
          style={{ width: `${(progress.step / progress.total) * 100}%` }}
        />
      </div>
    </div>
  );
}
