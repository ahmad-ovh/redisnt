'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { CommandTrace, OperationEvent, WorkerSnapshot } from '@redisnt/shared';
import { ArrowElbowDownLeft, CaretDown, CaretUp, Sparkle } from '@phosphor-icons/react';

interface CommandDockProps {
  disabled: boolean;
  running: boolean;
  drawerOpen: boolean;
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

const WORKER_DOT = ['#ef4444', '#10b981', '#f59e0b', '#a855f7'];

export function CommandDock({
  disabled,
  running,
  drawerOpen,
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
  const [showResp, setShowResp] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Press '/' anywhere outside inputs to focus the command dock immediately
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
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

  const submitCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || disabled || running) return;
    setShowExamples(false);
    setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
    setHistIdx(-1);
    setInput('');
    await onExecute(trimmed);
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
      setExpandedHistory(false);
      inputRef.current?.blur();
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
            className="flex items-center gap-2 px-4 py-3"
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
                  : 'SET username "Ahmad"  (press / to focus)'
              }
              aria-label="Redis command input"
              className="flex-1 bg-transparent font-mono text-sm text-[#f5f0e8] placeholder:text-[#6f675e] focus:outline-none disabled:opacity-50"
            />

            <button
              type="button"
              onClick={() => setShowExamples((v) => !v)}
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

          {/* Compact single-line result footer (expands history on demand) */}
          {latestTrace && (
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
          )}
        </div>
      </div>
    </div>
  );
}
