'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { CommandTrace, OperationEvent, WorkerSnapshot } from '@redisnt/shared';
import {
  ArrowElbowDownLeft,
  CaretDown,
  CaretUp,
  Info,
  Sparkle,
  Terminal,
  X
} from '@phosphor-icons/react';
import { DEMO_MODE } from '@/lib/demo';

export type ExperienceMode = 'simple' | 'cli';

interface CommandDockProps {
  disabled: boolean;
  running: boolean;
  drawerOpen: boolean;
  mode: ExperienceMode;
  onModeChange: (mode: ExperienceMode) => void;
  traces: CommandTrace[];
  latestEvent: OperationEvent | null;
  workers: WorkerSnapshot[];
  onExecute: (command: string) => Promise<void>;
}

const CLI_EXAMPLES: Array<{ label: string; desc: string; cmd: string }> = [
  { label: 'SET string', desc: 'Stores Paper in a hash-bucket chest', cmd: 'SET username "Ahmad"' },
  { label: 'MSET (3 workers)', desc: 'Runs all 3 bots in parallel', cmd: 'MSET user:1 Ahmad user:2 Aidan user:3 Lutfil' },
  { label: 'INCR counter', desc: 'Adds Gold Nuggets to a stack', cmd: 'INCR visits' },
  { label: 'LPUSH list', desc: 'Drops Emeralds into a List chest', cmd: 'LPUSH recent_users "ahmad" "aidan" "lutfil"' },
  { label: 'HSET barrel', desc: 'Stores Name Tags inside a Hash Barrel', cmd: 'HSET user:ahmad role "Engineer" stack "Minecraft"' },
  { label: 'SADD set', desc: 'Places Amethyst Shards in a Set chest', cmd: 'SADD tags redis minecraft mineflayer' }
];

const SIMPLE_ACTIONS: Array<{ label: string; sub: string; cmd: string }> = [
  { label: 'Watch 3 bots work at once', sub: 'Writes 3 records to 3 chests in parallel', cmd: 'MSET alpha "stored" beta "in" gamma "minecraft"' },
  { label: 'Add +1 to a counter', sub: 'Stacks real Gold Nuggets inside a chest', cmd: 'INCR clicks' },
  { label: 'Save a user profile', sub: 'Stores Name Tags inside a wooden Barrel', cmd: 'HSET player:1 name "Steve" role "Builder"' },
  { label: 'Read a chest back', sub: 'Sends a bot to physically open & read', cmd: 'GET alpha' }
];

const WORKER_DOT = ['#ef4444', '#10b981', '#f59e0b', '#a855f7'];

function escapeRedisArg(val: string): string {
  const escaped = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function CommandDock({
  disabled,
  running,
  drawerOpen,
  mode,
  onModeChange,
  traces,
  latestEvent,
  workers,
  onExecute
}: CommandDockProps) {
  // CLI mode state
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);

  // Simple (plain-English) mode state
  const [simpleKey, setSimpleKey] = useState('');
  const [simpleVal, setSimpleVal] = useState('');

  // Shared progressive-disclosure popovers
  const [expandedHistory, setExpandedHistory] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [showHowReal, setShowHowReal] = useState(false);
  const [showResp, setShowResp] = useState(false);

  const cliInputRef = useRef<HTMLInputElement | null>(null);
  const simpleKeyRef = useRef<HTMLInputElement | null>(null);

  // Press '/' to focus, 'Escape' anywhere to close popovers
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowExamples(false);
        setShowHowReal(false);
        setExpandedHistory(false);
        return;
      }
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        if (mode === 'cli') cliInputRef.current?.focus();
        else simpleKeyRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [mode]);

  const submitCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || disabled || running) return;
    setShowExamples(false);
    setShowHowReal(false);
    setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
    setHistIdx(-1);
    setInput('');
    await onExecute(trimmed);
  };

  const handleSimpleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = simpleKey.trim().replace(/\s+/g, '_');
    const v = simpleVal.trim();
    if (!k || disabled || running) return;
    const cmd = v ? `SET ${k} ${escapeRedisArg(v)}` : `GET ${k}`;
    setSimpleKey('');
    setSimpleVal('');
    await submitCommand(cmd);
    simpleKeyRef.current?.focus();
  };

  const onCliKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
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
    }
  };

  const latestTrace = traces[0] ?? null;
  const activeWorkers = workers.filter((w) => w.status !== 'disconnected');
  const busyWorker = activeWorkers.find((w) => w.status !== 'idle');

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

        {/* Progressive-disclosure: "How is this real?" WOW-factor explainer (not a Redis textbook!) */}
        {showHowReal && (
          <div className="hud-glass mb-2 overflow-hidden rounded-xl p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-xs font-semibold text-[#faf7f2]">
                  {DEMO_MODE
                    ? 'This demo is simulated. The real one lives inside Minecraft.'
                    : 'Yes — this is an actual database living inside Minecraft.'}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[#b8afa4]">
                  {DEMO_MODE
                    ? 'Your browser runs the same Redis engine over a simulated world, timed from the real server. When you run it yourself:'
                    : 'No fake animations and no hidden SQL or Redis server behind the scenes. Every time you save or read data:'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHowReal(false)}
                aria-label="Close explainer"
                className="rounded-md p-1 text-[#8f867b] transition hover:bg-white/[0.08] hover:text-[#f5f0e8]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-3">
              <div className="rounded-lg border border-white/[0.07] bg-black/25 p-2.5">
                <div className="font-semibold text-[#f5f0e8]">Real Minecraft Server</div>
                <p className="mt-0.5 leading-snug text-[#9b9286]">
                  PaperMC 1.20.4 with zero plugins. Your records are actual items inside chests &amp; barrels.
                </p>
              </div>
              <div className="rounded-lg border border-white/[0.07] bg-black/25 p-2.5">
                <div className="font-semibold text-[#f5f0e8]">Real Bot Workers</div>
                <p className="mt-0.5 leading-snug text-[#9b9286]">
                  Steve, Kai &amp; Ari physically walk over, open lids, and place Paper, Gold Nuggets &amp; Name Tags.
                </p>
              </div>
              <div className="rounded-lg border border-white/[0.07] bg-black/25 p-2.5">
                <div className="font-semibold text-[#f5f0e8]">Zero Hidden Storage</div>
                <p className="mt-0.5 leading-snug text-[#9b9286]">
                  Restart the server — workers walk every chest and rebuild 100% of your data straight from Minecraft.
                </p>
              </div>
            </div>

            <p className="mt-2.5 font-mono text-[10px] text-[#8f867b]">
              Tip: Click any chest or barrel in 3D to peek at the Minecraft items inside.
            </p>
          </div>
        )}

        {/* Progressive-disclosure: Quick actions / Examples menu */}
        {showExamples && (
          <div className="hud-glass mb-2 overflow-hidden rounded-xl p-1.5">
            <div className="px-2.5 py-1 text-[11px] font-medium text-[#9b9286]">
              {mode === 'simple'
                ? DEMO_MODE
                  ? 'Try a database action'
                  : 'Trigger real Minecraft database actions'
                : DEMO_MODE
                  ? 'Run a Redis command'
                  : 'Run a real physical Redis command'}
            </div>
            <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
              {(mode === 'simple' ? SIMPLE_ACTIONS : CLI_EXAMPLES).map((item) => (
                <button
                  key={item.cmd}
                  type="button"
                  disabled={disabled || running}
                  onClick={() => void submitCommand(item.cmd)}
                  className="flex flex-col rounded-lg px-2.5 py-2 text-left transition hover:bg-white/[0.06] disabled:opacity-40"
                >
                  <span className="text-xs font-medium text-[#f3efe8]">{item.label}</span>
                  <span className="text-[11px] text-[#8f867b]">
                    {'sub' in item ? item.sub : item.desc}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Progressive-disclosure: Expanded Command History */}
        {expandedHistory && traces.length > 0 && (
          <div className="hud-glass mb-2 flex max-h-60 flex-col overflow-hidden rounded-xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2 text-[11px] text-[#9b9286]">
              <span className="font-mono">
                {mode === 'simple' ? `Recent Operations (${traces.length})` : `Command History (${traces.length})`}
              </span>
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

        {/* Main Floating Command Dock (adapts cleanly between Plain English & Redis CLI!) */}
        <div className="hud-glass overflow-hidden rounded-2xl">
          {mode === 'simple' ? (
            <form
              onSubmit={(e) => void handleSimpleSubmit(e)}
              className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 sm:flex-nowrap"
            >
              <input
                ref={simpleKeyRef}
                type="text"
                value={simpleKey}
                disabled={disabled || running}
                onChange={(e) => setSimpleKey(e.target.value)}
                placeholder={disabled ? 'Building room...' : 'Label (e.g. score)'}
                aria-label="Data label"
                className="w-32 flex-1 rounded-lg border border-white/[0.08] bg-black/35 px-2.5 py-1.5 font-mono text-xs text-[#f5f0e8] placeholder:text-[#6f675e] focus:border-red-500/60 focus:outline-none disabled:opacity-50 sm:w-40 sm:flex-none"
              />
              <input
                type="text"
                value={simpleVal}
                disabled={disabled || running}
                onChange={(e) => setSimpleVal(e.target.value)}
                placeholder="Value (blank to read)"
                aria-label="Data value"
                className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-black/35 px-2.5 py-1.5 font-mono text-xs text-[#f5f0e8] placeholder:text-[#6f675e] focus:border-red-500/60 focus:outline-none disabled:opacity-50"
              />

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowHowReal((v) => !v);
                    setShowExamples(false);
                  }}
                  aria-label="How does this work?"
                  title="How is this running in Minecraft?"
                  className={`rounded-lg p-1.5 transition ${
                    showHowReal
                      ? 'bg-white/15 text-[#f5f0e8]'
                      : 'text-[#a8a095] hover:bg-white/[0.07] hover:text-[#f5f0e8]'
                  }`}
                >
                  <Info className="h-4 w-4" weight="duotone" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowExamples((v) => !v);
                    setShowHowReal(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                    showExamples
                      ? 'bg-white/15 text-[#f5f0e8]'
                      : 'text-[#a8a095] hover:bg-white/[0.07] hover:text-[#f5f0e8]'
                  }`}
                  title="Try one-click Minecraft database demos"
                >
                  <Sparkle className="h-3.5 w-3.5" weight="duotone" />
                  <span className="hidden sm:inline">Demos</span>
                </button>

                <button
                  type="button"
                  onClick={() => onModeChange('cli')}
                  title="Switch to raw Redis CLI"
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 font-mono text-[11px] text-[#8f867b] transition hover:bg-white/[0.07] hover:text-[#f5f0e8]"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>CLI</span>
                </button>

                <button
                  type="submit"
                  disabled={disabled || running || !simpleKey.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-400 disabled:opacity-35"
                >
                  <span>{running ? 'Working' : simpleVal.trim() ? 'Save' : 'Read'}</span>
                  <ArrowElbowDownLeft className="h-3.5 w-3.5" weight="bold" />
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitCommand(input);
              }}
              className="flex items-center gap-1.5 px-4 py-3"
            >
              <span className="font-mono text-sm font-semibold text-red-400">&gt;</span>
              <input
                ref={cliInputRef}
                type="text"
                value={input}
                disabled={disabled || running}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onCliKeyDown}
                placeholder={
                  disabled
                    ? 'Workers are building your warehouse...'
                    : 'SET username "Ahmad"  (press / to focus)'
                }
                aria-label="Redis command input"
                className="flex-1 bg-transparent font-mono text-sm text-[#f5f0e8] placeholder:text-[#6f675e] focus:outline-none disabled:opacity-50"
              />

              <button
                type="button"
                onClick={() => {
                  setShowHowReal((v) => !v);
                  setShowExamples(false);
                }}
                aria-label="How does this work?"
                title="How is this running in Minecraft?"
                className={`inline-flex items-center justify-center rounded-lg p-1.5 text-xs transition ${
                  showHowReal
                    ? 'bg-white/15 text-[#f5f0e8]'
                    : 'text-[#a8a095] hover:bg-white/[0.07] hover:text-[#f5f0e8]'
                }`}
              >
                <Info className="h-4 w-4" weight="duotone" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowExamples((v) => !v);
                  setShowHowReal(false);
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
                type="button"
                onClick={() => onModeChange('simple')}
                title="Switch to Plain-English controls"
                className="rounded-lg px-2 py-1.5 text-[11px] font-medium text-[#8f867b] transition hover:bg-white/[0.07] hover:text-[#f5f0e8]"
              >
                Simple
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
          )}

          {/* Bottom Strip: Subtle 1-click Wow trigger on brand-new Simple DB, or live command feedback */}
          {!latestTrace && !disabled && mode === 'simple' ? (
            <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] bg-black/25 px-4 py-2 text-xs">
              <span className="truncate text-[#a8a095]">
                Your Minecraft database is live — try watching all 3 bots store data at once:
              </span>
              <button
                type="button"
                disabled={running}
                onClick={() => void submitCommand('MSET alpha "stored" beta "in" gamma "minecraft"')}
                className="shrink-0 rounded-lg bg-white/12 px-2.5 py-1 text-[11px] font-medium text-[#faf7f2] transition hover:bg-white/20 disabled:opacity-40"
              >
                Watch 3 bots work
              </button>
            </div>
          ) : latestTrace ? (
            <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] bg-black/25 px-4 py-2 font-mono text-[11px]">
              <div className="flex min-w-0 items-center gap-2">
                <span className={latestTrace.ok ? 'text-emerald-400' : 'text-red-400'}>
                  {latestTrace.ok ? '✓' : '✕'}
                </span>
                {mode === 'simple' && (
                  <span className="hidden shrink-0 text-[#8f867b] md:inline">
                    {latestTrace.rawCommand} →
                  </span>
                )}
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
