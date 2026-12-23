'use client';

import React, { useMemo, useState } from 'react';
import type {
  CommandTrace,
  ContainerSnapshot,
  KeyRecordSummary,
  OperationEvent,
  RoomBlueprint,
  WorkerSnapshot
} from '@redisnt/shared';
import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { withCrewNames } from '@/lib/crew';
import { ItemPixelIcon } from './ItemPixelIcon';
import { StorageMap2D } from './StorageMap2D';

export type DrawerTab = 'keys' | 'activity' | 'blueprint';

interface InspectorDrawerProps {
  open: boolean;
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  keys: KeyRecordSummary[];
  traces: CommandTrace[];
  events: OperationEvent[];
  blueprint: RoomBlueprint;
  containers: ContainerSnapshot[];
  workers: WorkerSnapshot[];
  selectedContainerId: string | null;
  onSelectContainer: (containerId: string, slot?: number) => void;
}

const TYPE_DOT: Record<string, string> = {
  string: '#e7e3d8',
  list: '#10b981',
  hash: '#fb923c',
  set: '#c084fc'
};

export function InspectorDrawer({
  open,
  tab,
  onTabChange,
  onClose,
  keys,
  traces,
  events,
  blueprint,
  containers,
  workers,
  selectedContainerId,
  onSelectContainer
}: InspectorDrawerProps) {
  const [query, setQuery] = useState('');

  const filteredKeys = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return keys;
    return keys.filter(
      (k) =>
        k.key.toLowerCase().includes(q) ||
        k.preview.toLowerCase().includes(q) ||
        k.containerId.toLowerCase().includes(q)
    );
  }, [keys, query]);

  if (!open) return null;

  return (
    <aside
      aria-label="Database inspector"
      className="hud-glass fixed bottom-5 right-4 top-16 z-30 flex w-[calc(100vw-2rem)] max-w-sm flex-col overflow-hidden rounded-2xl"
    >
      {/* Clean segmented tabs + close */}
      <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-2.5">
        <div className="flex items-center gap-1 rounded-lg bg-black/30 p-0.5 text-xs">
          {(
            [
              { id: 'keys', label: `Keys (${keys.length})` },
              { id: 'activity', label: 'Activity' },
              { id: 'blueprint', label: 'Map' }
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                tab === item.id
                  ? 'bg-white/[0.12] text-[#f5f0e8]'
                  : 'text-[#8f867b] hover:text-[#d6cec3]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector drawer"
          className="rounded-lg p-1.5 text-[#8f867b] transition hover:bg-white/[0.08] hover:text-[#f5f0e8]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === 'keys' && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-black/30 px-2.5 py-1.5">
              <MagnifyingGlass className="h-3.5 w-3.5 text-[#78716c]" weight="bold" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter keys or containers..."
                aria-label="Filter keys"
                className="w-full bg-transparent font-mono text-xs text-[#f5f0e8] placeholder:text-[#6f675e] focus:outline-none"
              />
            </div>

            {filteredKeys.length === 0 ? (
              <p className="py-10 text-center font-mono text-xs text-[#78716c]">
                {keys.length === 0
                  ? 'No keys yet. Run a command below.'
                  : 'No keys match your filter.'}
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.07] bg-black/25">
                {filteredKeys.map((k) => (
                  <button
                    key={k.key}
                    type="button"
                    onClick={() => onSelectContainer(k.containerId, k.slots[0])}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-white/[0.05]"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1b1917]">
                      <ItemPixelIcon itemName={k.itemKind} size={20} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-medium text-[#f5f0e8]">
                          {k.key}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-[#9b9286]">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: TYPE_DOT[k.type] ?? '#a8a29e' }}
                          />
                          {k.type}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="truncate text-[#a8a095]">{k.preview}</span>
                        <span className="shrink-0 text-[10px] text-[#78716c]">
                          {k.containerId} #{k.slots[0]}
                        </span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'activity' && (
          <div className="space-y-4">
            {/* Recent Command Traces with honest physical timing */}
            <div>
              <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#78716c]">
                Command Execution Timing
              </div>
              {traces.length === 0 ? (
                <p className="py-4 font-mono text-xs text-[#78716c]">No commands run yet.</p>
              ) : (
                <div className="space-y-2">
                  {traces.slice(0, 8).map((tr) => (
                    <div
                      key={tr.traceId}
                      className="rounded-xl border border-white/[0.07] bg-black/25 p-2.5 font-mono text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-[#f5f0e8]">{tr.rawCommand}</span>
                        <span className={tr.ok ? 'text-emerald-400' : 'text-red-400'}>
                          {tr.timing.totalMs}ms
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-[#8f867b]">
                        <span>Queue {tr.timing.queueMs}ms</span>
                        <span>Walk {tr.timing.travelMs}ms</span>
                        <span>Chest {tr.timing.containerMs}ms</span>
                        <span>Write {tr.timing.persistenceMs}ms</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Real Mineflayer Event Stream */}
            <div>
              <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#78716c]">
                Mineflayer Physical Feed
              </div>
              <div className="space-y-1 font-mono text-[11px]">
                {events.slice(0, 30).map((ev) => (
                  <div
                    key={ev.id}
                    className="rounded-lg bg-black/20 px-2.5 py-1.5 text-[#c7bfb5]"
                  >
                    <div className="flex items-center justify-between text-[10px] text-[#78716c]">
                      <span className="text-red-400/90">{ev.stage}</span>
                      <span>{new Date(ev.timestamp).toLocaleTimeString()}</span>
                    </div>
                    <div className="mt-0.5 leading-snug">{withCrewNames(ev.summary, workers)}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'blueprint' && (
          <StorageMap2D
            blueprint={blueprint}
            containers={containers}
            workers={workers}
            selectedContainerId={selectedContainerId}
            onSelectContainer={onSelectContainer}
          />
        )}
      </div>
    </aside>
  );
}
