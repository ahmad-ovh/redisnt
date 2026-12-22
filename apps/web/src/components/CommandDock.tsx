'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { CommandTrace, OperationEvent, WorkerSnapshot } from '@redisnt/shared';
import {
  ArrowElbowDownLeft,
  CaretDown,
  CaretUp,
  Question,
  Sparkle,
  X
} from '@phosphor-icons/react';

interface CommandDockProps {
  disabled: boolean;
  running: boolean;
  drawerOpen: boolean;
  keyCount: number;
  traces: CommandTrace[];
  latestEvent: OperationEvent | null;
  workers: WorkerSnapshot[];
  onExecute: (command: string) => Promise<void>;
}

const EXAMPLE_COMMANDS: Array<{ label: string; desc: string; cmd: string }> = [
  { label: 'SET string', desc: 'Stores Paper in a hash-bucket chest', cmd: 'SET username "Ahmad"' },
  { label: 'MSET (3 workers)', desc: 'Runs all 3 bots in parallel', cmd: 'MSET user:1 Ahmad user:2 Aidan user:3 Lutfil' },
  { label: 'INCR counter', desc: 'Adds Gold Nuggets to a stack', cmd: 'INCR visits' },
  { label: 'LPUSH list', desc: 'Drops Emeralds into a List chest', cmd: 'LPUSH recent_users "ahmad" "aidan" "lutfil"' },
  { label: 'HSET barrel', desc: 'Stores Name Tags inside a Hash Barrel', cmd: 'HSET user:ahmad role "Engineer" stack "Minecraft"' },
  { label: 'SADD set', desc: 'Places Amethyst Shards in a Set chest', cmd: 'SADD tags redis minecraft mineflayer' }
];

const GUIDED_TOUR: Array<{ prompt: string; cta: string; cmd: string }> = [
  {
    prompt: 'New to Redis? Save a labeled key → value into a chest:',
    cta: 'SET name "Steve"',
    cmd: 'SET name "Steve"'
  },
  {
    prompt: 'Step 2/3 · Watch all 3 bots store keys at once:',
    cta: 'MSET a 1 b 2 c 3',
    cmd: 'MSET a 1 b 2 c 3'
  },
  {
    prompt: 'Step 3/3 · Now ask Minecraft to read it back:',
    cta: 'GET name',
    cmd: 'GET name'
  }
];

const REDIS_PLAIN_GUIDE: Array<{ action: string; mc: string; cmd: string }> = [
  { action: 'Save text', mc: 'Drops Paper into a chest', cmd: 'SET greeting "hello"' },
  { action: 'Read it back', mc: 'Bot walks over & reads the chest', cmd: 'GET greeting' },
  { action: 'Count +1', mc: 'Stacks Gold Nuggets visually', cmd: 'INCR visits' },
  { action: 'Save a profile', mc: 'Stores Name Tags in a Barrel', cmd: 'HSET hero role "Builder" level "99"' },
  { action: 'Run 3 bots at once', mc: 'Steve, Kai & Ari fan out together', cmd: 'MSET k1 Alpha k2 Beta k3 Gamma' }
];

const WORKER_DOT = ['#ef4444', '#10b981', '#f59e0b', '#a855f7'];

export function CommandDock({
  disabled,
  running,
  drawerOpen,
  keyCount,
  traces,
  latestEvent,
  workers,
  onExecute
}: CommandDockProps) {
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [expandedHistory, setExpandedHistory] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showResp, setShowResp] = useState(false);
  const [tourStep, setTourStep] = useState(0);
  const [tourDismissed, setTourDismissed] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Press '/' anywhere to focus the dock, or 'Escape' anywhere to close open popovers
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowExamples(false);
        setShowGuide(false);
        setExpandedHistory(false);
        return;
      }
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, []);

  const submitCommand = async (raw: string, advanceTour = false) => {
    const trimmed = raw.trim();
    if (!trimmed || disabled || running) return;
    setShowExamples(false);
    setShowGuide(false);
    setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
    setHistIdx(-1);
    setInput('');
    await onExecute(trimmed);
    if (advanceTour) {
      setTourStep((s) => s + 1);
    }
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(history.length - 1, histIdx + 1);
      if (next >= 0 && history[next]) {
        setHistIdx(next);
        setInput(history[next]);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = histIdx - 1;
      if (next < 0) {
        setHistIdx(-1);
        setInput('');
      } else {
        setHistIdx(next);
        setInput(history[next] ?? '');
      }
    } else if (e.key === 'Escape') {
      setShowExamples(false);
      setShowGuide(false);
      setExpandedHistory(false);
      inputRef.current?.blur();
    }
  };

  const latestTrace = traces[0] ?? null;
  const activeWorkers = workers.filter((w) => w.status !== 'disconnected');
  const busyWorker = activeWorkers.find((w) => w.status !== 'idle');

  // Show the zero-clutter 1-line guided tour ONLY for a brand-new empty DB (or while stepping through 1..3)
  const showTourStrip =
    !disabled &&
    !tourDismissed &&
    tourStep < GUIDED_TOUR.length &&
    (tourStep > 0 || (keyCount === 0 && traces.length === 0));

  return (
    <div
      className={`pointer-events-none fixed bottom-5 left-0 z-20 flex flex-col items-center px-4 transition-[right] duration-200 ${
        drawerOpen ? 'right-0 md:right-[408px]' : 'right-0'
      }`}
    >
      <div className="pointer-events-auto w-full max-w-2xl">
        {/* Quiet live worker whisper above the dock */}
        <div className="mb-2 flex items-center justify-between gap-3 px-1 text-[11px]">
          <div className="flex shrink-0 items-center gap-3">
            {activeWorkers.map((w, i) => (
              <span key={w.id} className="inline-flex items-center gap-1.5 font-mono text-[#b8afa4]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${w.status !== 'idle' ? 'animate-pulse' : ''}`}
                  style={{ backgroundColor: WORKER_DOT[i % WORKER_DOT.length] }}
                />
                <span>{w.username}</span>
              </span>
            ))}
          </div>
          {busyWorker?.currentTask ? (
            <span className="truncate font-mono text-[#9b9286]">{busyWorker.currentTask}</span>
          ) : latestEvent && latestEvent.stage !== 'recovery_completed' ? (
            <span className="truncate font-mono text-[#9b9286]">{latestEvent.summary}</span>
          ) : null}
        </div>

        {/* Progressive-disclosure: Plain-English "What is Redis?" Guide Popover */}
        {showGuide && (
          <div className="hud-glass mb-2 overflow-hidden rounded-xl p-3.5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-xs font-semibold text-[#faf7f2]">
                  What is Redis?
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[#b8afa4]">
                  Think of Redis like a wall of labeled lockers. Apps save data by giving it a short{' '}
                  <span className="font-mono text-[#f5f0e8]">key</span> (label) and a{' '}
                  <span className="font-mono text-[#f5f0e8]">value</span> (what goes inside). Here,
                  every locker is a real Minecraft chest or barrel — click any chest in 3D to peek inside.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close Redis guide"
                className="rounded-md p-1 text-[#8f867b] transition hover:bg-white/[0.08] hover:text-[#f5f0e8]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-3 divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.07] bg-black/25">
              {REDIS_PLAIN_GUIDE.map((row) => (
                <button
                  key={row.cmd}
                  type="button"
                  disabled={disabled || running}
                  onClick={() => void submitCommand(row.cmd)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition hover:bg-white/[0.06] disabled:opacity-40"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#f5f0e8]">{row.action}</div>
                    <div className="text-[11px] text-[#8f867b]">{row.mc}</div>
                  </div>
                  <code className="shrink-0 rounded bg-white/[0.07] px-2 py-0.5 font-mono text-[11px] text-red-300">
                    {row.cmd}
                  </code>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Progressive-disclosure: Examples menu (only when toggled) */}
        {showExamples && (
          <div className="hud-glass mb-2 overflow-hidden rounded-xl p-1.5">
            <div className="px-2.5 py-1 text-[11px] font-medium text-[#9b9286]">
              Run a real physical command
            </div>
            <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
              {EXAMPLE_COMMANDS.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  disabled={disabled || running}
                  onClick={() => void submitCommand(ex.cmd)}
                  className="flex flex-col rounded-lg px-2.5 py-2 text-left transition hover:bg-white/[0.06] disabled:opacity-40"
                >
                  <span className="font-mono text-xs font-medium text-[#f3efe8]">{ex.label}</span>
                  <span className="text-[11px] text-[#8f867b]">{ex.desc}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Progressive-disclosure: Expanded Terminal History (only when toggled) */}
        {expandedHistory && traces.length > 0 && (
          <div className="hud-glass mb-2 flex max-h-60 flex-col overflow-hidden rounded-xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2 text-[11px] text-[#9b9286]">
              <span className="font-mono">Command History ({traces.length})</span>
              <label className="flex cursor-pointer items-center gap-1.5 text-[#b8afa4]">
                <input
                  type="checkbox"
                  checked={showResp}
                  onChange={(e) => setShowResp(e.target.checked)}
                  className="accent-red-500"
                />
                Raw RESP2
              </label>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-3 font-mono text-xs">
              {[...traces].reverse().map((t) => (
                <div key={t.traceId} className="space-y-0.5 border-b border-white/[0.05] pb-2 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#f3efe8]">
                      <span className="text-[#78716c]">&gt; </span>
                      {t.rawCommand}
                    </span>
                    <span className="shrink-0 text-[10px] text-[#8f867b]">
                      {t.timing.totalMs}ms · {t.workersUsed.length}w
                    </span>
                  </div>
                  <pre
                    className={`whitespace-pre-wrap break-words pl-3 text-[11px] ${
                      t.ok ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {t.formattedResult}
                  </pre>
                  {showResp && (
                    <div className="mt-1 rounded bg-black/40 px-2 py-1 text-[10px] text-[#8f867b]">
                      <div>REQ {JSON.stringify(t.respRequest)}</div>
                      <div>RES {JSON.stringify(t.respResponse)}</div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Main Spotlight-Style Command Bar */}
        <div className="hud-glass overflow-hidden rounded-2xl">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitCommand(input);
            }}
            className="flex items-center gap-1.5 px-4 py-3"
          >
            <span className="font-mono text-sm font-semibold text-red-400">&gt;</span>
            <input
              ref={inputRef}
              type="text"
              value={input}
              disabled={disabled || running}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={
                disabled
                  ? 'Workers are building your warehouse...'
                  : 'SET name "Steve"  (press / to focus)'
              }
              aria-label="Redis command input"
              className="flex-1 bg-transparent font-mono text-sm text-[#f5f0e8] placeholder:text-[#6f675e] focus:outline-none disabled:opacity-50"
            />

            <button
              type="button"
              onClick={() => {
                setShowGuide((v) => !v);
                setShowExamples(false);
              }}
              aria-label="What is Redis?"
              title="New to Redis? Quick plain-English guide"
              className={`inline-flex items-center justify-center rounded-lg p-1.5 text-xs transition ${
                showGuide
                  ? 'bg-white/15 text-[#f5f0e8]'
                  : 'text-[#a8a095] hover:bg-white/[0.07] hover:text-[#f5f0e8]'
              }`}
            >
              <Question className="h-4 w-4" weight="duotone" />
            </button>

            <button
              type="button"
              onClick={() => {
                setShowExamples((v) => !v);
                setShowGuide(false);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                showExamples
                  ? 'bg-white/15 text-[#f5f0e8]'
                  : 'text-[#a8a095] hover:bg-white/[0.07] hover:text-[#f5f0e8]'
              }`}
              title="Try example Redis commands"
            >
              <Sparkle className="h-3.5 w-3.5" weight="duotone" />
              <span className="hidden sm:inline">Examples</span>
            </button>

            <button
              type="submit"
              disabled={disabled || running || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-400 disabled:opacity-35"
            >
              <span>{running ? 'Running' : 'Run'}</span>
              <ArrowElbowDownLeft className="h-3.5 w-3.5" weight="bold" />
            </button>
          </form>

          {/* Zero-clutter 1-line beginner tour strip (only when DB is brand new or mid-tour) */}
          {showTourStrip ? (
            <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] bg-red-500/[0.07] px-4 py-2 text-xs">
              <span className="truncate text-[#d6cec3]">{GUIDED_TOUR[tourStep].prompt}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void submitCommand(GUIDED_TOUR[tourStep].cmd, true)}
                  className="rounded-lg bg-white/12 px-2.5 py-1 font-mono text-[11px] font-medium text-[#faf7f2] transition hover:bg-white/20 disabled:opacity-40"
                >
                  {GUIDED_TOUR[tourStep].cta}
                </button>
                <button
                  type="button"
                  onClick={() => setTourDismissed(true)}
                  aria-label="Dismiss beginner guide"
                  className="rounded p-1 text-[#8f867b] transition hover:text-[#f5f0e8]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          ) : latestTrace ? (
            /* Compact single-line result footer (expands history on demand) */
            <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] bg-black/25 px-4 py-2 font-mono text-[11px]">
              <div className="flex min-w-0 items-center gap-2">
                <span className={latestTrace.ok ? 'text-emerald-400' : 'text-red-400'}>
                  {latestTrace.ok ? '✓' : '✕'}
                </span>
                <span className="truncate text-[#e7e0d6]">
                  {latestTrace.formattedResult.replace(/\n/g, ' · ')}
                </span>
                <span className="hidden shrink-0 text-[#7d756b] sm:inline">
                  {latestTrace.timing.totalMs}ms
                  {latestTrace.containersTouched.length > 0
                    ? ` · ${latestTrace.containersTouched.slice(0, 2).join(', ')}`
                    : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setExpandedHistory((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1 text-[#9b9286] transition hover:text-[#f5f0e8]"
              >
                <span>{expandedHistory ? 'Hide log' : `Log (${traces.length})`}</span>
                {expandedHistory ? (
                  <CaretDown className="h-3.5 w-3.5" weight="bold" />
                ) : (
                  <CaretUp className="h-3.5 w-3.5" weight="bold" />
                )}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
