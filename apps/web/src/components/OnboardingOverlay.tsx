'use client';

import React, { useEffect, useState } from 'react';
import type { DatabaseStatus } from '@redisnt/shared';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle,
  Sparkle,
  TerminalWindow,
  X
} from '@phosphor-icons/react';
import { DEMO_MODE } from '@/lib/demo';
import type { ExperienceMode } from './CommandDock';

interface OnboardingOverlayProps {
  open: boolean;
  status: DatabaseStatus;
  buildPct: number;
  onComplete: (mode: ExperienceMode) => void;
  onSkip: () => void;
}

interface OnboardingSlide {
  eyebrow: string;
  title: string;
  body: string;
  image: string;
  imageAlt: string;
  flow: [string, string, string];
  footnote: string;
}

const SLIDES: Record<ExperienceMode, OnboardingSlide[]> = {
  simple: [
    {
      eyebrow: '01 · REAL STORAGE, ZERO TRICKS',
      title: 'Yes, your data actually lives inside those chests.',
      body: 'Normally databases hide your info inside boring invisible servers. Here, every note, counter, or profile you save is stored as a real Minecraft item — Paper, Gold Nuggets, Emeralds, or Name Tags inside wooden Barrels.',
      image: '/images/onboarding/storage-chests.jpg',
      imageAlt: '3D render of an open Minecraft chest and barrel holding paper, gold nuggets, emeralds, and name tags',
      flow: ['You save data', 'Turned into MC item', 'Placed in Chest / Barrel'],
      footnote: DEMO_MODE
        ? 'In this demo the Minecraft server is simulated in your browser. The real version runs on an actual one.'
        : 'Zero Minecraft plugins. Zero hidden SQL or Redis server behind the curtain.'
    },
    {
      eyebrow: '02 · LIVE AUTONOMOUS WORKERS',
      title: 'Steve, Kai & Ari are your database engine.',
      body: 'Every action sends Mineflayer bots walking across the warehouse floor. Ask to save three things at once? All three bots split up, walk around each other, open three different chests, and drop your items in parallel.',
      image: '/images/onboarding/workers-warehouse.jpg',
      imageAlt: '3D render of three Minecraft workers walking toward separate chests inside an open-wall warehouse',
      flow: ['Click Save / Demo', '3 Bots fan out', 'Real lids open & save'],
      footnote: DEMO_MODE
        ? 'You are watching a simulation, timed from recordings of the bots on a real Minecraft server.'
        : 'Every footstep, chest creak, and lid opening you see is happening live on a real Minecraft server.'
    },
    {
      eyebrow: '03 · UNKILLABLE (BY MINECRAFT RULES)',
      title: 'Restart the whole server. Nothing disappears.',
      body: 'Because the Minecraft world itself holds the real records, we can wipe our backend memory completely — the bots just walk around, open all 14 containers, and rebuild everything straight from the chests.',
      image: '/images/onboarding/cold-recovery.jpg',
      imageAlt: '3D render of glowing Minecraft chests reconstructing a wireframe database cube above them',
      flow: ['Backend restarts', 'Bots scan 14 chests', '100% data rebuilt'],
      footnote: 'Tip: click any chest or barrel in 3D anytime to peek directly at the Minecraft slots inside.'
    }
  ],
  cli: [
    {
      eyebrow: '01 · RESP2 ON THE WIRE, VANILLA NBT ON DISK',
      title: 'A real Redis engine where Minecraft is the disk.',
      body: 'Real binary-safe RESP2 parser and Redis structures (Strings, Lists, Hashes, Sets, TTLs, MULTI/EXEC) with zero plugins. Strings map to Paper, integers to Gold Nugget stacks, Hashes to Name Tags inside Barrels, and >3 KB values spill into Book & Quill.',
      image: '/images/onboarding/storage-chests.jpg',
      imageAlt: '3D render of an open Minecraft chest and barrel holding Redis items',
      flow: ['RESP2 Command', 'FNV-1a Hash Bucket', 'Vanilla 1.20.4 NBT'],
      footnote: DEMO_MODE
        ? 'This demo runs the real engine over a simulated world. Self-host it to use standard redis-cli on port 6379.'
        : 'Works over WebSocket here — or point standard redis-cli directly at local port 6379.'
    },
    {
      eyebrow: '02 · CONCURRENCY & PHYSICAL LOCKING',
      title: 'Per-container mutexes + 3 parallel workers.',
      body: 'Deterministic hash bucketing across bucket-0..5 avoids dual-write index desync. Each chest has an exclusive lock while MSET fans writes across Steve, Kai & Ari simultaneously using collision-free A* WASD walking and two-phase WindowClick transfers.',
      image: '/images/onboarding/workers-warehouse.jpg',
      imageAlt: '3D render of three Minecraft workers operating separate containers in parallel',
      flow: ['MSET k1 v1 k2 v2', 'Per-Chest Mutex', '3x Parallel Bots'],
      footnote: 'Every read (GET, LRANGE, HGETALL) physically opens the Minecraft container — no fake cache.'
    },
    {
      eyebrow: '03 · PROVABLE COLD RECONSTRUCTION',
      title: 'In-memory index is disposable. World is truth.',
      body: 'Hit ⋯ → Reconstruct from Minecraft (or hard-kill apps/engine) anytime. Workers scan all 14 containers in parallel, read the Filled Map manifest in meta-0, and rebuild every key, collection, overflow book, and TTL directly from Minecraft.',
      image: '/images/onboarding/cold-recovery.jpg',
      imageAlt: '3D render of open Minecraft containers reconstructing database state',
      flow: ['Cold Empty Boot', '14-Container Scan', 'Zero Data Loss'],
      footnote: 'Click any chest or barrel in 3D to inspect raw NBT lore, slots, and Redis metadata.'
    }
  ]
};

export function OnboardingOverlay({
  open,
  status,
  buildPct,
  onComplete,
  onSkip
}: OnboardingOverlayProps) {
  const [chosenMode, setChosenMode] = useState<ExperienceMode | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);

  // Reset to Step 0 whenever the walkthrough is opened or replayed
  useEffect(() => {
    if (open) {
      setChosenMode(null);
      setSlideIdx(0);
    }
  }, [open]);

  // Keyboard shortcuts: Esc to skip, Left/Right arrows to step through slides
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSkip();
      } else if (chosenMode) {
        const slides = SLIDES[chosenMode];
        if (e.key === 'ArrowRight') {
          if (slideIdx < slides.length - 1) setSlideIdx((i) => i + 1);
          else onComplete(chosenMode);
        } else if (e.key === 'ArrowLeft' && slideIdx > 0) {
          setSlideIdx((i) => i - 1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, chosenMode, slideIdx, onComplete, onSkip]);

  if (!open) return null;

  const isReady = status === 'ready';
  const slides = chosenMode ? SLIDES[chosenMode] : null;
  const activeSlide = slides ? slides[slideIdx] : null;

  return (
    <div
      role="region"
      aria-label="Database onboarding"
      className="pointer-events-none fixed inset-0 z-40 flex items-end justify-center p-4 pb-6 sm:items-center sm:p-6"
    >
      <div className="hud-glass pointer-events-auto w-full max-w-xl overflow-hidden rounded-2xl border border-white/15 bg-[#12100e]/88 shadow-2xl">
        {/* Live Build Status Ribbon */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-black/30 px-5 py-3">
          <div className="flex items-center gap-2.5 font-mono text-xs">
            {isReady ? (
              <>
                <CheckCircle className="h-4 w-4 text-emerald-400" weight="fill" />
                <span className="text-emerald-300">Warehouse built &amp; ready</span>
              </>
            ) : (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                <span className="text-[#e7e0d6]">
                  Bots building your warehouse live · {buildPct}%
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onSkip}
            aria-label="Skip onboarding"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[#8f867b] transition hover:bg-white/[0.08] hover:text-[#faf7f2]"
          >
            <span>Skip</span>
            <X className="h-3.5 w-3.5" weight="bold" />
          </button>
        </div>

        {/* Progress hairline bar while building */}
        {!isReady && (
          <div className="h-0.5 w-full bg-white/[0.06]">
            <div
              className="h-full bg-red-500 transition-[width] duration-300"
              style={{ width: `${Math.max(4, buildPct)}%` }}
            />
          </div>
        )}

        {/* STEP 0: Audience Fork */}
        {!chosenMode ? (
          <div className="p-6">
            <h2 className="text-xl font-bold tracking-tight text-[#faf7f2]">
              {isReady ? 'How Redisn\u2019t works' : 'While the bots build your room\u2026'}
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[#b8afa4]">
              Quick question so we tune the controls and walkthrough to match you — have you used Redis before?
            </p>

            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => {
                  setChosenMode('simple');
                  setSlideIdx(0);
                }}
                className="group flex flex-col items-start rounded-xl border border-white/10 bg-black/35 p-4 text-left transition hover:border-red-500/60 hover:bg-white/[0.05]"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-500/15 text-red-400">
                  <Sparkle className="h-5 w-5" weight="duotone" />
                </div>
                <div className="mt-3 text-sm font-semibold text-[#faf7f2]">
                  I don&apos;t know Redis
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#9b9286]">
                  Keep it plain English and show me why running a real database inside Minecraft is wild.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setChosenMode('cli');
                  setSlideIdx(0);
                }}
                className="group flex flex-col items-start rounded-xl border border-white/10 bg-black/35 p-4 text-left transition hover:border-red-500/60 hover:bg-white/[0.05]"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-[#f5f0e8]">
                  <TerminalWindow className="h-5 w-5" weight="duotone" />
                </div>
                <div className="mt-3 text-sm font-semibold text-[#faf7f2]">
                  I know Redis
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#9b9286]">
                  Give me the RESP2 CLI and the 30-second tour of how NBT storage, locks &amp; recovery work.
                </p>
              </button>
            </div>
          </div>
        ) : activeSlide ? (
          /* STEPS 1..3: Tailored Visual Walkthrough with 3D Renders + Crisp Flow Diagram */
          <div className="flex flex-col">
            {/* 3D Rendered Hero Frame */}
            <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-white/[0.08] bg-[#0c0b0a]">
              <img
                src={activeSlide.image}
                alt={activeSlide.imageAlt}
                className="h-full w-full object-cover"
              />
              {/* Clean crisp vector flow diagram ribbon pinned along bottom of visual */}
              <div className="absolute inset-x-3 bottom-3 flex items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-[#0e0d0c]/88 px-3 py-2 font-mono text-[11px] text-[#f5f0e8] backdrop-blur-md">
                <span className="truncate">{activeSlide.flow[0]}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-red-400" weight="bold" />
                <span className="truncate text-amber-300">{activeSlide.flow[1]}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-red-400" weight="bold" />
                <span className="truncate text-emerald-300">{activeSlide.flow[2]}</span>
              </div>
            </div>

            {/* Editorial Copy */}
            <div className="p-5">
              <div className="font-mono text-[10px] font-semibold tracking-wider text-red-400">
                {activeSlide.eyebrow}
              </div>
              <h2 className="mt-1 text-lg font-bold tracking-tight text-[#faf7f2]">
                {activeSlide.title}
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-[#c7bfb5]">
                {activeSlide.body}
              </p>
              <p className="mt-2.5 font-mono text-[11px] text-[#8f867b]">
                {activeSlide.footnote}
              </p>

              {/* Navigation Footer */}
              <div className="mt-5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    if (slideIdx === 0) setChosenMode(null);
                    else setSlideIdx((i) => i - 1);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#9b9286] transition hover:bg-white/[0.07] hover:text-[#faf7f2]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" weight="bold" />
                  <span>Back</span>
                </button>

                {/* Step indicator dots */}
                <div className="flex items-center gap-1.5">
                  {slides!.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-label={`Slide ${idx + 1}`}
                      onClick={() => setSlideIdx(idx)}
                      className={`h-1.5 rounded-full transition-all ${
                        idx === slideIdx ? 'w-5 bg-red-500' : 'w-1.5 bg-white/20 hover:bg-white/40'
                      }`}
                    />
                  ))}
                </div>

                {slideIdx < slides!.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setSlideIdx((i) => i + 1)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-white/14 px-4 py-2 text-xs font-semibold text-[#faf7f2] transition hover:bg-white/22"
                  >
                    <span>Next</span>
                    <ArrowRight className="h-3.5 w-3.5" weight="bold" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onComplete(chosenMode)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-400"
                  >
                    <span>{chosenMode === 'cli' ? 'Open RESP2 CLI' : 'Start Playing'}</span>
                    <ArrowRight className="h-3.5 w-3.5" weight="bold" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
