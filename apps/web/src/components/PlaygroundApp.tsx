'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CommandTrace,
  ContainerSnapshot,
  DatabaseStateSnapshot,
  DatabaseStatus,
  KeyRecordSummary,
  OperationEvent,
  PlacedBlockSnapshot,
  ServerToClientMessage,
  WorkerSnapshot
} from '@redisnt/shared';
import {
  Activity,
  Box,
  Clock,
  Database,
  Download,
  Layers,
  Map as MapIcon,
  RefreshCw,
  RotateCcw,
  Trash2
} from 'lucide-react';
import {
  deleteDatabase,
  ENGINE_WS_URL,
  executeCommand,
  fetchSession,
  getExportUrl,
  inspectContainerPhysical,
  provisionDatabase,
  recoverRegion,
  triggerReconstruct
} from '@/lib/api';
import { Warehouse3DView } from './Warehouse3DView';
import { ChestInventoryDialog } from './ChestInventoryDialog';
import { CommandTerminal } from './CommandTerminal';
import { StorageMap2D } from './StorageMap2D';

type InspectorTab = 'explorer' | 'ops' | 'timeline' | 'map';

function formatCountdown(expiresAt: number): string {
  const rem = Math.max(0, expiresAt - Date.now());
  const h = Math.floor(rem / 3_600_000);
  const m = Math.floor((rem % 3_600_000) / 60_000);
  const s = Math.floor((rem % 60_000) / 1000);
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

const TYPE_BADGE: Record<string, string> = {
  string: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  list: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  hash: 'bg-orange-500/20 text-orange-300 border-orange-500/40',
  set: 'bg-purple-500/20 text-purple-300 border-purple-500/40'
};

export function PlaygroundApp() {
  const [snapshot, setSnapshot] = useState<DatabaseStateSnapshot | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [provisioning, setProvisioning] = useState(false);
  const [runningCmd, setRunningCmd] = useState(false);
  const [reconstructing, setReconstructing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>('explorer');
  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [dialogContainerId, setDialogContainerId] = useState<string | null>(null);
  const [activeOpenContainers, setActiveOpenContainers] = useState<Set<string>>(new Set());
  const [countdown, setCountdown] = useState('--h --m --s');
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);

  // Connect live WebSocket stream for a given database ID
  const connectWebSocket = useCallback((dbId: string) => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const ws = new WebSocket(`${ENGINE_WS_URL}?dbId=${encodeURIComponent(dbId)}`);
    wsRef.current = ws;

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerToClientMessage;
        switch (msg.type) {
          case 'snapshot':
            setSnapshot(msg.payload as DatabaseStateSnapshot);
            break;

          case 'block_placed': {
            const p = msg.payload as { block: PlacedBlockSnapshot; placed: number; total: number };
            setSnapshot((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                buildProgress: { placed: p.placed, total: p.total },
                placedBlocks: [...prev.placedBlocks, p.block]
              };
            });
            break;
          }

          case 'worker_update': {
            const worker = msg.payload as WorkerSnapshot;
            setSnapshot((prev) => {
              if (!prev) return prev;
              const exists = prev.workers.some((w) => w.id === worker.id);
              const nextWorkers = exists
                ? prev.workers.map((w) => (w.id === worker.id ? worker : w))
                : [...prev.workers, worker];
              return {
                ...prev,
                workers: nextWorkers,
                stats: { ...prev.stats, activeWorkers: nextWorkers.filter((w) => w.status !== 'disconnected').length }
              };
            });
            break;
          }

          case 'container_update': {
            const cSnap = msg.payload as ContainerSnapshot;
            setSnapshot((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                containers: prev.containers.map((c) => (c.id === cSnap.id ? cSnap : c))
              };
            });
            break;
          }

          case 'keys_update': {
            const keys = msg.payload as KeyRecordSummary[];
            setSnapshot((prev) => (prev ? { ...prev, keys } : prev));
            break;
          }

          case 'operation_event': {
            const opEvent = msg.payload as OperationEvent;
            if (opEvent.containerId) {
              if (opEvent.stage === 'container_opened') {
                setActiveOpenContainers((prev) => new Set(prev).add(opEvent.containerId!));
              } else if (opEvent.stage === 'container_closed') {
                setActiveOpenContainers((prev) => {
                  const next = new Set(prev);
                  next.delete(opEvent.containerId!);
                  return next;
                });
              }
            }
            setSnapshot((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                recentEvents: [opEvent, ...prev.recentEvents].slice(0, 100)
              };
            });
            break;
          }

          case 'command_trace': {
            const trace = msg.payload as CommandTrace;
            setSnapshot((prev) => {
              if (!prev) return prev;
              const dedup = prev.recentTraces.filter((t) => t.traceId !== trace.traceId);
              return {
                ...prev,
                recentTraces: [trace, ...dedup].slice(0, 40),
                stats: { ...prev.stats, totalCommands: prev.stats.totalCommands + 1 }
              };
            });
            break;
          }

          case 'status_update': {
            const st = msg.payload as { status: DatabaseStatus; buildProgress: { placed: number; total: number } };
            setSnapshot((prev) =>
              prev ? { ...prev, status: st.status, buildProgress: st.buildProgress } : prev
            );
            break;
          }
        }
      } catch {
        // ignore malformed frames
      }
    };
  }, []);

  // Load initial anonymous cookie session
  useEffect(() => {
    let mounted = true;
    fetchSession()
      .then((res) => {
        if (!mounted) return;
        if (res.snapshot) {
          setSnapshot(res.snapshot);
          connectWebSocket(res.snapshot.dbId);
        }
      })
      .catch((err) => {
        if (mounted) setErrorMsg(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (mounted) setLoadingSession(false);
      });

    return () => {
      mounted = false;
      wsRef.current?.close();
    };
  }, [connectWebSocket]);

  // Update expiry countdown every second
  useEffect(() => {
    if (!snapshot) return;
    setCountdown(formatCountdown(snapshot.expiresAt));
    const timer = setInterval(() => {
      setCountdown(formatCountdown(snapshot.expiresAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [snapshot?.expiresAt]);

  const handleProvision = async () => {
    setErrorMsg(null);
    setProvisioning(true);
    try {
      const res = await provisionDatabase();
      setSnapshot(res.snapshot);
      connectWebSocket(res.dbId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProvisioning(false);
    }
  };

  const handleRecoverRegion0 = async () => {
    setErrorMsg(null);
    setProvisioning(true);
    try {
      const res = await recoverRegion(0);
      setSnapshot(res.snapshot);
      connectWebSocket(res.dbId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProvisioning(false);
    }
  };

  const handleExecuteCommand = async (cmd: string) => {
    if (!snapshot) return;
    setErrorMsg(null);
    setRunningCmd(true);
    try {
      await executeCommand(snapshot.dbId, cmd);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningCmd(false);
    }
  };

  const handleInspectContainer = async (containerId: string) => {
    setSelectedContainerId(containerId);
    setDialogContainerId(containerId);
  };

  const handlePhysicalInspect = async (containerId: string) => {
    if (!snapshot) return;
    const updated = await inspectContainerPhysical(snapshot.dbId, containerId);
    setSnapshot((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        containers: prev.containers.map((c) => (c.id === updated.id ? updated : c))
      };
    });
  };

  const handleReconstruct = async () => {
    if (!snapshot) return;
    setReconstructing(true);
    setErrorMsg(null);
    try {
      const res = await triggerReconstruct(snapshot.dbId);
      setSnapshot(res.snapshot);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setReconstructing(false);
    }
  };

  const handleResetDatabase = async () => {
    if (!snapshot) return;
    setErrorMsg(null);
    try {
      await deleteDatabase(snapshot.dbId);
      wsRef.current?.close();
      setSnapshot(null);
      setSelectedContainerId(null);
      setDialogContainerId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const activeDialogContainer = useMemo(() => {
    if (!snapshot || !dialogContainerId) return null;
    return snapshot.containers.find((c) => c.id === dialogContainerId) ?? null;
  }, [snapshot, dialogContainerId]);

  if (loadingSession) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="flex items-center gap-3 font-mono text-sm">
          <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
          Connecting to Redisn&apos;t Engine...
        </div>
      </main>
    );
  }

  // Onboarding / Provisioning Screen
  if (!snapshot) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-6 py-12 text-slate-100">
        <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900/70 p-8 shadow-2xl">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 font-mono text-xs text-cyan-300">
            <Box className="h-3.5 w-3.5" />
            Vanilla / PaperMC 1.20.4 · Zero Plugins · Mineflayer Workers
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            Redisn&apos;t
          </h1>
          <p className="mt-2 text-base text-slate-300">
            Redis rebuilt from scratch where <span className="font-semibold text-cyan-300">Minecraft chests &amp; barrels are the authoritative storage medium</span>. Three Creative-mode Mineflayer workers construct your isolated open-wall warehouse live and physically execute every Redis command.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
              <div className="font-mono font-semibold text-cyan-300">Real Physical Storage</div>
              <p className="mt-1 text-slate-400">
                Paper (Strings), Gold Nuggets (Integers), Emeralds (Lists), Name Tags in Barrels (Hashes), Amethyst (Sets), Books (Overflow).
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
              <div className="font-mono font-semibold text-emerald-300">3 Parallel Workers</div>
              <p className="mt-1 text-slate-400">
                Run <code className="text-slate-200">MSET</code> and watch 3 bots navigate to different hash-bucket chests simultaneously.
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
              <div className="font-mono font-semibold text-amber-300">Cold Restart Recovery</div>
              <p className="mt-1 text-slate-400">
                Restart the Node.js engine anytime — workers scan your chests and reconstruct 100% of your keys from Minecraft.
              </p>
            </div>
          </div>

          {errorMsg && (
            <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 font-mono text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleProvision}
              disabled={provisioning}
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
            >
              <Database className="h-4 w-4" />
              {provisioning ? 'Spawning 3 Workers...' : 'Create My Minecraft Database'}
            </button>
            <button
              type="button"
              onClick={handleRecoverRegion0}
              disabled={provisioning}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-3 text-sm font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
              Recover Region #0 from World
            </button>
          </div>

          <p className="mt-4 font-mono text-[11px] text-slate-500">
            Anonymous session cookie · Ephemeral 24h region lifecycle · Export JSON or RESP anytime
          </p>
        </div>
      </main>
    );
  }

  const buildPct = snapshot.buildProgress.total
    ? Math.min(100, Math.round((snapshot.buildProgress.placed / snapshot.buildProgress.total) * 100))
    : 0;

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100 lg:h-screen lg:overflow-hidden">
      {/* Top Status Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 font-mono text-base font-bold text-white">
            <Database className="h-4 w-4 text-cyan-400" />
            <span>Redisn&apos;t</span>
          </div>
          <span className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-xs text-cyan-300">
            {snapshot.dbId} · Region #{snapshot.regionIndex}
          </span>
          <span
            className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase ${
              snapshot.status === 'ready'
                ? 'bg-emerald-500/20 text-emerald-300'
                : snapshot.status === 'error'
                  ? 'bg-rose-500/20 text-rose-300'
                  : 'bg-amber-500/20 text-amber-300'
            }`}
          >
            {snapshot.status === 'building' ? `Building ${buildPct}%` : snapshot.status}
          </span>
          <span className="hidden font-mono text-[11px] text-slate-400 md:inline">
            WS: {wsConnected ? 'LIVE' : 'RECONNECTING'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1 font-mono text-slate-300">
            <Clock className="h-3.5 w-3.5 text-amber-400" />
            <span>Expires: {countdown}</span>
          </div>

          <button
            type="button"
            onClick={handleReconstruct}
            disabled={reconstructing || snapshot.status !== 'ready'}
            className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
            title="Wipe in-memory directory and rebuild from Minecraft chests & barrels"
          >
            <RotateCcw className={`h-3.5 w-3.5 ${reconstructing ? 'animate-spin' : ''}`} />
            Reconstruct
          </button>

          <a
            href={getExportUrl(snapshot.dbId, 'json')}
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            JSON
          </a>
          <a
            href={getExportUrl(snapshot.dbId, 'resp')}
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            RESP
          </a>

          <button
            type="button"
            onClick={handleResetDatabase}
            className="flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-medium text-rose-300 transition hover:bg-rose-500/20"
            title="Clear this database region in Minecraft"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Reset
          </button>
        </div>
      </header>

      {errorMsg && (
        <div className="border-b border-rose-500/40 bg-rose-950/70 px-4 py-1.5 font-mono text-xs text-rose-200">
          Error: {errorMsg}
        </div>
      )}

      {/* Main Responsive Split Grid */}
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-12">
        {/* Left Column: 3D Warehouse View + Command Terminal */}
        <section className="flex min-h-0 flex-col gap-3 lg:col-span-7">
          <div className="relative h-[360px] lg:h-auto lg:min-h-[300px] lg:flex-[3]">
            <Warehouse3DView
              blueprint={snapshot.blueprint}
              placedBlocks={snapshot.placedBlocks}
              containers={snapshot.containers}
              workers={snapshot.workers}
              selectedContainerId={selectedContainerId}
              activeOpenContainers={activeOpenContainers}
              onSelectContainer={handleInspectContainer}
            />
          </div>
          <div className="h-[280px] lg:h-auto lg:min-h-[220px] lg:flex-[2]">
            <CommandTerminal
              disabled={snapshot.status !== 'ready'}
              running={runningCmd}
              traces={snapshot.recentTraces}
              onExecute={handleExecuteCommand}
            />
          </div>
        </section>

        {/* Right Column: Explorer / Live Ops / Execution Timeline / 2D Storage Map */}
        <aside className="flex min-h-[360px] flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900/50 lg:col-span-5 lg:min-h-0">
          <nav className="grid grid-cols-4 border-b border-slate-800 bg-slate-900 text-xs font-medium">
            {(
              [
                { id: 'explorer', label: `Keys (${snapshot.keys.length})`, icon: Layers },
                { id: 'ops', label: 'Live Ops', icon: Activity },
                { id: 'timeline', label: 'Timeline', icon: Clock },
                { id: 'map', label: '2D Map', icon: MapIcon }
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex items-center justify-center gap-1.5 border-b-2 px-2 py-2.5 transition ${
                  activeTab === id
                    ? 'border-cyan-400 bg-slate-950/60 text-cyan-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </nav>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {activeTab === 'explorer' && (
              <div className="space-y-2">
                {snapshot.keys.length === 0 ? (
                  <p className="py-8 text-center font-mono text-xs text-slate-500">
                    No keys stored yet. Run a command in the terminal to write items into Minecraft chests &amp; barrels.
                  </p>
                ) : (
                  snapshot.keys.map((k) => (
                    <button
                      key={k.key}
                      type="button"
                      onClick={() => handleInspectContainer(k.containerId)}
                      className="w-full rounded-lg border border-slate-800 bg-slate-950/80 p-3 text-left transition hover:border-cyan-500/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-white">
                          {k.key}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                            TYPE_BADGE[k.type] ?? 'border-slate-700 text-slate-300'
                          }`}
                        >
                          {k.type}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-emerald-300">
                        {k.preview}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400">
                        <span>Container: {k.containerId}</span>
                        <span>Slot{k.slots.length > 1 ? 's' : ''}: #{k.slots.join(', #')}</span>
                        <span>Item: {k.itemKind}</span>
                        {k.ttlMs !== null && (
                          <span className="text-amber-300">TTL: {Math.ceil(k.ttlMs / 1000)}s</span>
                        )}
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}

            {activeTab === 'ops' && (
              <div className="space-y-1.5 font-mono text-[11px]">
                {snapshot.recentEvents.length === 0 ? (
                  <p className="py-8 text-center text-slate-500">Waiting for real Mineflayer events...</p>
                ) : (
                  snapshot.recentEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-md border border-slate-800/90 bg-slate-950/80 px-2.5 py-1.5"
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-500">
                        <span className="font-semibold uppercase text-cyan-400">{ev.stage}</span>
                        <span>{new Date(ev.timestamp).toLocaleTimeString()}</span>
                      </div>
                      <div className="mt-0.5 text-slate-200">{ev.summary}</div>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'timeline' && (
              <div className="space-y-3 font-mono text-xs">
                {snapshot.recentTraces.length === 0 ? (
                  <p className="py-8 text-center text-slate-500">No command executions recorded yet.</p>
                ) : (
                  snapshot.recentTraces.map((tr) => (
                    <div
                      key={tr.traceId}
                      className="rounded-lg border border-slate-800 bg-slate-950/80 p-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-cyan-300">{tr.rawCommand}</span>
                        <span className={tr.ok ? 'text-emerald-400' : 'text-rose-400'}>
                          {tr.timing.totalMs}ms
                        </span>
                      </div>
                      <div className="mt-1.5 grid grid-cols-4 gap-1.5 text-[10px] text-slate-400">
                        <div className="rounded bg-slate-900 p-1.5">
                          <div className="text-slate-500">Queue</div>
                          <div className="text-slate-200">{tr.timing.queueMs}ms</div>
                        </div>
                        <div className="rounded bg-slate-900 p-1.5">
                          <div className="text-slate-500">Travel</div>
                          <div className="text-slate-200">{tr.timing.travelMs}ms</div>
                        </div>
                        <div className="rounded bg-slate-900 p-1.5">
                          <div className="text-slate-500">Chest</div>
                          <div className="text-slate-200">{tr.timing.containerMs}ms</div>
                        </div>
                        <div className="rounded bg-slate-900 p-1.5">
                          <div className="text-slate-500">Persist</div>
                          <div className="text-slate-200">{tr.timing.persistenceMs}ms</div>
                        </div>
                      </div>
                      <div className="mt-2 space-y-1 border-l-2 border-slate-800 pl-2 text-[10px] text-slate-400">
                        {tr.events.map((e) => (
                          <div key={e.id}>
                            <span className="text-cyan-400">[{e.stage}]</span> {e.summary}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'map' && (
              <StorageMap2D
                blueprint={snapshot.blueprint}
                containers={snapshot.containers}
                workers={snapshot.workers}
                selectedContainerId={selectedContainerId}
                onSelectContainer={handleInspectContainer}
              />
            )}
          </div>
        </aside>
      </main>

      {/* Native <dialog> Minecraft Chest / Barrel Live Slot Inspector */}
      <ChestInventoryDialog
        container={activeDialogContainer}
        onClose={() => setDialogContainerId(null)}
        onPhysicalInspect={handlePhysicalInspect}
      />
    </div>
  );
}
