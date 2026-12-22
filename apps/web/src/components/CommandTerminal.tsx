'use client';

import React, { useRef, useState } from 'react';
import type { CommandTrace } from '@redisnt/shared';
import { Play, Terminal } from 'lucide-react';

interface CommandTerminalProps {
  disabled: boolean;
  running: boolean;
  traces: CommandTrace[];
  onExecute: (command: string) => Promise<void>;
}

const DEMO_SNIPPETS: Array<{ label: string; cmd: string }> = [
  { label: 'SET string', cmd: 'SET username "Ahmad"' },
  { label: 'MSET (3 workers!)', cmd: 'MSET user:1 Ahmad user:2 Aidan user:3 Lutfil' },
  { label: 'INCR counter', cmd: 'INCR visits' },
  { label: 'LPUSH list', cmd: 'LPUSH recent_users "ahmad" "aidan" "lutfil"' },
  { label: 'HSET barrel', cmd: 'HSET user:ahmad role "Software Engineer" stack "Minecraft"' },
  { label: 'SADD set', cmd: 'SADD tags redis minecraft mineflayer' },
  { label: 'KEYS *', cmd: 'KEYS *' },
  { label: 'INFO', cmd: 'INFO' }
];

export function CommandTerminal({
  disabled,
  running,
  traces,
  onExecute
}: CommandTerminalProps) {
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [showRawResp, setShowRawResp] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const submitCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || disabled || running) return;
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
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
      {/* Header + Quick Demo Chips */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Terminal className="h-3.5 w-3.5 text-cyan-400" />
          <span>RESP2 Command Terminal</span>
        </div>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
          <input
            type="checkbox"
            checked={showRawResp}
            onChange={(e) => setShowRawResp(e.target.checked)}
            className="accent-cyan-400"
          />
          Show raw RESP2 frames
        </label>
      </div>

      {/* Preset Demo Buttons */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-800/80 bg-slate-900/30 px-3 py-2">
        {DEMO_SNIPPETS.map((s) => (
          <button
            key={s.label}
            type="button"
            disabled={disabled || running}
            onClick={() => void submitCommand(s.cmd)}
            className="rounded border border-slate-700/80 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300 transition hover:border-cyan-500/60 hover:text-cyan-200 disabled:opacity-40"
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Output Log */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3 font-mono text-xs">
        {traces.length === 0 ? (
          <p className="text-slate-500">
            Enter a Redis command below (e.g. <span className="text-cyan-300">SET username &quot;Ahmad&quot;</span>) or click a preset above to watch Mineflayer workers store it physically in Minecraft.
          </p>
        ) : (
          [...traces].reverse().map((t) => (
            <div key={t.traceId} className="space-y-1 border-b border-slate-900 pb-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-cyan-300">
                  <span className="text-slate-500">redisnt&gt; </span>
                  {t.rawCommand}
                </div>
                <span className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400">
                  {t.timing.totalMs}ms · {t.workersUsed.length} worker{t.workersUsed.length === 1 ? '' : 's'}
                </span>
              </div>
              <pre
                className={`whitespace-pre-wrap break-words pl-3 ${
                  t.ok ? 'text-emerald-300' : 'text-rose-400'
                }`}
              >
                {t.formattedResult}
              </pre>
              {showRawResp && (
                <div className="mt-1 space-y-0.5 rounded bg-slate-900/90 p-2 text-[10px] text-slate-400">
                  <div>REQ: {JSON.stringify(t.respRequest)}</div>
                  <div>RES: {JSON.stringify(t.respResponse)}</div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitCommand(input);
        }}
        className="flex items-center gap-2 border-t border-slate-800 bg-slate-900/80 px-3 py-2"
      >
        <span className="font-mono text-xs font-bold text-cyan-400">redisnt&gt;</span>
        <input
          ref={inputRef}
          type="text"
          value={input}
          disabled={disabled || running}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={disabled ? 'Provisioning warehouse...' : 'SET key value [EX 60] | MSET a 1 b 2 c 3 | HSET ...'}
          aria-label="Redis command input"
          className="flex-1 bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={disabled || running || !input.trim()}
          className="flex items-center gap-1 rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
        >
          <Play className="h-3 w-3" />
          {running ? 'Running...' : 'Run'}
        </button>
      </form>
    </div>
  );
}
