'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildRoomBlueprint,
  type CapacitySnapshot,
  type CommandTrace,
  type ContainerSnapshot,
  type DatabaseStateSnapshot,
  type DatabaseStatus,
  type KeyRecordSummary,
  type OperationEvent,
  type PlacedBlockSnapshot,
  type ServerToClientMessage,
  type WorkerSnapshot
} from '@redisnt/shared';
import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  BookOpen,
  Clock,
  DotsThree,
  DownloadSimple,
  HourglassMedium,
  SpeakerHigh,
  SpeakerSlash,
  Stack,
  Trash
} from '@phosphor-icons/react';
import { mcAudio } from '@/lib/mcAudio';
import {
  ApiError,
  deleteDatabase,
  downloadExport,
  executeCommand,
  fetchSession,
  inspectContainerPhysical,
  openEngineSocket,
  provisionDatabase,
  recoverRegion,
  triggerReconstruct
} from '@/lib/api';
import { REPO_URL, type EngineSocket } from '@/lib/demo';
import type { Showcase } from '@/lib/showcases';
import { useShowcase } from '@/lib/useShowcase';
import { Warehouse3DView, type CameraMode } from './Warehouse3DView';
import { ChestInventoryDialog } from './ChestInventoryDialog';
import { CommandDock, type ExperienceMode } from './CommandDock';
import { InspectorDrawer, type DrawerTab } from './InspectorDrawer';
import { OnboardingOverlay } from './OnboardingOverlay';

function formatCountdown(expiresAt: number): string {
  const rem = Math.max(0, expiresAt - Date.now());
  const h = Math.floor(rem / 3_600_000);
  const m = Math.floor((rem % 3_600_000) / 60_000);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function PlaygroundApp() {
  const [snapshot, setSnapshot] = useState<DatabaseStateSnapshot | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [provisioning, setProvisioning] = useState(false);
  const [runningCmd, setRunningCmd] = useState(false);
  const [reconstructing, setReconstructing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const [allowRecovery, setAllowRecovery] = useState(false);
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null);
  const [checkingCapacity, setCheckingCapacity] = useState(false);

  // Calm progressive-disclosure UI state
  const [cameraMode, setCameraMode] = useState<CameraMode>('point_x');
  const [cameraResetNonce, setCameraResetNonce] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('keys');
  const [menuOpen, setMenuOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [experienceMode, setExperienceMode] = useState<ExperienceMode>('simple');
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  // Persist audience mode preference across reloads
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('redisnt_mode');
      if (saved === 'simple' || saved === 'cli') setExperienceMode(saved);
    } catch {
      // ignore
    }
  }, []);

  const updateExperienceMode = (next: ExperienceMode) => {
    setExperienceMode(next);
    try {
      window.localStorage.setItem('redisnt_mode', next);
    } catch {
      // ignore
    }
  };

  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [dialogContainerId, setDialogContainerId] = useState<string | null>(null);
  const [dialogInitialSlot, setDialogInitialSlot] = useState<number | null>(null);
  const [activeOpenContainers, setActiveOpenContainers] = useState<Set<string>>(new Set());
  const [countdown, setCountdown] = useState('--');
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<EngineSocket | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Ambient architectural preview blueprint for landing screen (before DB exists)
  const previewScene = useMemo(() => {
    const bp = buildRoomBlueprint(0);
    const blocks: PlacedBlockSnapshot[] = bp.blocks.map((b) => ({
      x: b.pos.x,
      y: b.pos.y,
      z: b.pos.z,
      block: b.block,
      facing: b.facing
    }));
    return { blueprint: bp, blocks };
  }, []);

  // Close workspace menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // Connect live WebSocket stream
  const connectWebSocket = useCallback((dbId: string) => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const ws = openEngineSocket(dbId);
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
            void mcAudio.play('block_place', { volume: 0.22, minIntervalMs: 110 });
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
                stats: {
                  ...prev.stats,
                  activeWorkers: nextWorkers.filter((w) => w.status !== 'disconnected').length
                }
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
              const isBarrel = opEvent.containerId.startsWith('hash-');
              if (opEvent.stage === 'container_opened') {
                void mcAudio.play(isBarrel ? 'barrel_open' : 'chest_open', { volume: 0.35 });
                setActiveOpenContainers((prev) => new Set(prev).add(opEvent.containerId!));
              } else if (opEvent.stage === 'container_closed') {
                void mcAudio.play(isBarrel ? 'barrel_close' : 'chest_close', { volume: 0.3 });
                setActiveOpenContainers((prev) => {
                  const next = new Set(prev);
                  next.delete(opEvent.containerId!);
                  return next;
                });
              } else if (opEvent.stage === 'item_transferred') {
                void mcAudio.play('item_pop', { volume: 0.28, pitchMin: 0.85, pitchMax: 1.25 });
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
            const st = msg.payload as {
              status: DatabaseStatus;
              buildProgress: { placed: number; total: number };
            };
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

  const refreshSession = useCallback(async () => {
    setCheckingCapacity(true);
    try {
      const res = await fetchSession();
      setAllowRecovery(Boolean(res.allowRecovery));
      setCapacity(res.capacity ?? null);
      if (res.snapshot) {
        setSnapshot(res.snapshot);
        setErrorMsg(null);
        setErrorCode(null);
        connectWebSocket(res.snapshot.dbId);
      } else if (res.capacity && !res.capacity.atCapacity && errorCode === 'AT_CAPACITY') {
        setErrorMsg(null);
        setErrorCode(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingCapacity(false);
    }
  }, [connectWebSocket, errorCode]);

  // Load initial anonymous signed-cookie session
  useEffect(() => {
    let mounted = true;
    fetchSession()
      .then((res) => {
        if (!mounted) return;
        setAllowRecovery(Boolean(res.allowRecovery));
        setCapacity(res.capacity ?? null);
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

  // Countdown tick for capacity / rate-limit retry UX
  useEffect(() => {
    if (retryCountdown <= 0) return;
    const t = setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [retryCountdown]);

  useEffect(() => {
    if (!snapshot) return;
    setCountdown(formatCountdown(snapshot.expiresAt));
    const timer = setInterval(() => {
      setCountdown(formatCountdown(snapshot.expiresAt));
    }, 30_000);
    return () => clearInterval(timer);
  }, [snapshot?.expiresAt]);

  const toggleSound = () => {
    mcAudio.unlock();
    const next = !soundEnabled;
    setSoundEnabled(next);
    mcAudio.setEnabled(next);
    if (next) void mcAudio.play('ui_click', { volume: 0.3 });
  };

  const applyApiError = (err: unknown) => {
    if (err instanceof ApiError) {
      setErrorMsg(err.message);
      setErrorCode(err.code);
      if (err.capacity) setCapacity(err.capacity);
      if (err.retryAfterSec && err.retryAfterSec > 0) {
        setRetryCountdown(err.retryAfterSec);
      }
      return;
    }
    setErrorMsg(err instanceof Error ? err.message : String(err));
    setErrorCode(null);
  };

  const handleProvision = async () => {
    mcAudio.unlock();
    void mcAudio.play('ui_click', { volume: 0.25 });
    setErrorMsg(null);
    setErrorCode(null);
    setProvisioning(true);
    try {
      const res = await provisionDatabase();
      if (res.capacity) setCapacity(res.capacity);
      setSnapshot(res.snapshot);
      setOnboardingOpen(true);
      connectWebSocket(res.dbId);
    } catch (err) {
      applyApiError(err);
    } finally {
      setProvisioning(false);
    }
  };

  const handleRecoverRegion0 = async () => {
    mcAudio.unlock();
    void mcAudio.play('ui_click', { volume: 0.25 });
    setErrorMsg(null);
    setErrorCode(null);
    setProvisioning(true);
    try {
      const res = await recoverRegion(0);
      if (res.capacity) setCapacity(res.capacity);
      setSnapshot(res.snapshot);
      connectWebSocket(res.dbId);
    } catch (err) {
      applyApiError(err);
    } finally {
      setProvisioning(false);
    }
  };

  const handleExecuteCommand = async (cmd: string) => {
    if (!snapshot) return;
    mcAudio.unlock();
    setErrorMsg(null);
    setErrorCode(null);
    setRunningCmd(true);
    try {
      await executeCommand(snapshot.dbId, cmd);
    } catch (err) {
      applyApiError(err);
    } finally {
      setRunningCmd(false);
    }
  };

  const handleSelectContainer = (containerId: string, slot?: number) => {
    setSelectedContainerId(containerId);
    setDialogInitialSlot(typeof slot === 'number' ? slot : null);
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

  const { progress: showcase, play: playShowcase, stop: stopShowcase } = useShowcase({
    setCamera: (mode) => {
      setCameraMode(mode);
      setCameraResetNonce((n) => n + 1);
    },
    showContainer: (target) => {
      if (target) handleSelectContainer(target.containerId, target.slot);
      else {
        setSelectedContainerId(null);
        setDialogContainerId(null);
      }
    },
    onError: applyApiError
  });

  const handlePlayShowcase = (next: Showcase) => {
    if (!snapshot) return;
    mcAudio.unlock();
    setErrorMsg(null);
    setErrorCode(null);
    setDrawerOpen(false);
    void playShowcase(snapshot.dbId, next, snapshot.keys);
  };

  const handleReconstruct = async () => {
    if (!snapshot) return;
    setMenuOpen(false);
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
    stopShowcase();
    setMenuOpen(false);
    setErrorMsg(null);
    setErrorCode(null);
    try {
      const res = await deleteDatabase(snapshot.dbId);
      if (res.capacity) setCapacity(res.capacity);
      wsRef.current?.close();
      setSnapshot(null);
      setSelectedContainerId(null);
      setDialogContainerId(null);
      setDrawerOpen(false);
    } catch (err) {
      applyApiError(err);
    }
  };

  const handleDownloadExport = async (format: 'json' | 'resp') => {
    if (!snapshot) return;
    setMenuOpen(false);
    setErrorMsg(null);
    try {
      await downloadExport(snapshot.dbId, format);
    } catch (err) {
      applyApiError(err);
    }
  };

  const activeDialogContainer = useMemo(() => {
    if (!snapshot || !dialogContainerId) return null;
    return snapshot.containers.find((c) => c.id === dialogContainerId) ?? null;
  }, [snapshot, dialogContainerId]);

  if (loadingSession) {
    return (
      <main className="flex h-screen w-screen items-center justify-center bg-[#0c0b0a] text-[#a8a095]">
        <div className="flex items-center gap-2.5 font-mono text-xs">
          <ArrowsClockwise className="h-3.5 w-3.5 animate-spin text-red-400" weight="bold" />
          Connecting to Redisn&apos;t…
        </div>
      </main>
    );
  }

  // Calm, editorial spatial landing — live 3D warehouse slowly orbiting behind one clear action
  if (!snapshot) {
    return (
      <main className="relative h-screen w-screen overflow-hidden bg-[#0c0b0a]">
        <div className="absolute inset-0 opacity-60">
          <Warehouse3DView
            blueprint={previewScene.blueprint}
            placedBlocks={previewScene.blocks}
            containers={[]}
            workers={[]}
            cameraMode="point_x"
            cameraResetNonce={0}
            selectedContainerId={null}
            activeOpenContainers={new Set()}
            ambientPreview
          />
        </div>

        {/* Soft radial vignette so foreground text stays effortless to read */}
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(12,11,10,0.45)_0%,rgba(12,11,10,0.9)_75%)]" />

        <div className="relative z-10 flex h-full flex-col items-center justify-center px-6 text-center">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/50 px-3 py-1 font-mono text-[11px] text-[#c7bfb5] backdrop-blur-md">
            <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
            PaperMC 1.20.4 · Zero Plugins · Mineflayer Workers
          </div>

          <h1 className="text-5xl font-bold tracking-tight text-[#faf7f2] sm:text-6xl">
            Redisn&apos;t
          </h1>

          <p className="mt-3 max-w-lg text-base leading-relaxed text-[#b8afa4]">
            Redis, but it&apos;s Minecraft&apos;s problem now. A real Redis engine that keeps its data in Minecraft chests, run by three bots.
          </p>

          {(capacity?.atCapacity || errorCode === 'AT_CAPACITY') ? (
            <div className="mt-6 w-full max-w-md rounded-2xl border border-amber-500/30 bg-[#161310]/85 px-5 py-4 text-left backdrop-blur-md">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
                <HourglassMedium className="h-4 w-4 text-amber-400" weight="duotone" />
                All warehouses are currently in use
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#b8afa4]">
                {capacity
                  ? `All ${capacity.maxDatabases} live warehouses (${capacity.maxWorkers} Minecraft workers) are currently occupied. A slot opens up as soon as another visitor resets or expires.`
                  : 'All Minecraft worker slots are currently occupied — please retry in a moment.'}
              </p>
              <div className="mt-3.5 flex items-center justify-between gap-3">
                <span className="font-mono text-[11px] text-amber-300/80">
                  {retryCountdown > 0 ? `Retry suggested in ${retryCountdown}s` : 'Ready to check again'}
                </span>
                <button
                  type="button"
                  onClick={() => void refreshSession()}
                  disabled={checkingCapacity}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-50"
                >
                  <ArrowsClockwise className={`h-3.5 w-3.5 ${checkingCapacity ? 'animate-spin' : ''}`} weight="bold" />
                  {checkingCapacity ? 'Checking…' : 'Check Availability'}
                </button>
              </div>
            </div>
          ) : errorMsg ? (
            <div className="mt-5 max-w-md rounded-xl border border-red-500/30 bg-red-950/60 px-4 py-2.5 font-mono text-xs text-red-200">
              {errorMsg}
              {retryCountdown > 0 && (
                <span className="ml-2 text-red-300/80">({retryCountdown}s)</span>
              )}
            </div>
          ) : null}

          <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row">
            <button
              type="button"
              onClick={handleProvision}
              disabled={provisioning || Boolean(capacity?.atCapacity)}
              className="rounded-xl bg-red-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-red-950/50 transition hover:bg-red-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {provisioning
                ? 'Spawning 3 workers…'
                : capacity?.atCapacity
                  ? 'All Warehouses Busy'
                  : 'Build My Database'}
            </button>

            {allowRecovery && (
              <button
                type="button"
                onClick={handleRecoverRegion0}
                disabled={provisioning || Boolean(capacity?.atCapacity)}
                className="rounded-xl border border-white/12 bg-black/50 px-5 py-3 text-sm font-medium text-[#e7e0d6] backdrop-blur-md transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Recover Region #0
              </button>
            )}
          </div>

          <p className="mt-6 rounded-full border border-white/[0.08] bg-black/45 px-3.5 py-1 font-mono text-[11px] text-[#b8afa4] backdrop-blur-sm">
            {capacity
              ? `${capacity.availableSlots} of ${capacity.maxDatabases} warehouse slots open · 3 bots each · 24h ephemeral session`
              : '3 workers construct your open-wall room live · 24h ephemeral session'}
          </p>

          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="mt-4 text-xs text-[#b8afa4] underline decoration-white/25 underline-offset-4 transition hover:text-[#faf7f2] hover:decoration-white"
          >
            Read the source on GitHub
          </a>
        </div>
      </main>
    );
  }

  const buildPct = snapshot.buildProgress.total
    ? Math.min(100, Math.round((snapshot.buildProgress.placed / snapshot.buildProgress.total) * 100))
    : 0;

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#0c0b0a] text-[#f3efe8]">
      {/* 100% Full-Bleed Living 3D Warehouse Stage */}
      <div className="absolute inset-0">
        <Warehouse3DView
          blueprint={snapshot.blueprint}
          placedBlocks={snapshot.placedBlocks}
          containers={snapshot.containers}
          workers={snapshot.workers}
          cameraMode={cameraMode}
          cameraResetNonce={cameraResetNonce}
          selectedContainerId={selectedContainerId}
          activeOpenContainers={activeOpenContainers}
          onSelectContainer={handleSelectContainer}
        />
      </div>

      {/* Minimal Top-Left Brand & Status Pill */}
      <div className="pointer-events-none fixed left-4 top-4 z-20 flex items-center gap-2">
        <div className="hud-glass pointer-events-auto flex items-center gap-2.5 rounded-xl px-3.5 py-2">
          <span className="h-2.5 w-2.5 rounded-xs bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.65)]" />
          <span className="text-sm font-semibold tracking-tight text-[#faf7f2]">Redisn&apos;t</span>
          <span className="text-white/20">/</span>
          <span className="font-mono text-xs text-[#b8afa4]">{snapshot.dbId}</span>
          <span className="inline-flex items-center gap-1.5 pl-1 font-mono text-[11px]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                snapshot.status === 'ready' && wsConnected
                  ? 'bg-emerald-400'
                  : snapshot.status === 'error'
                    ? 'bg-red-500'
                    : 'animate-pulse bg-amber-400'
              }`}
            />
            <span className="text-[#9b9286]">
              {snapshot.status === 'building'
                ? `Building ${buildPct}%`
                : snapshot.status === 'recovering'
                  ? 'Scanning MC…'
                  : 'Live'}
            </span>
          </span>
        </div>

        {errorMsg && (
          <div className="pointer-events-auto rounded-xl border border-red-500/35 bg-red-950/85 px-3 py-2 font-mono text-xs text-red-200 backdrop-blur-md">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Minimal Top-Right Controls: Camera Toggle + Inspector Drawer + Workspace Menu */}
      <div className="fixed right-4 top-4 z-20 flex items-center gap-2">
        {/* Smooth Camera Mode Pill */}
        <div className="hud-glass flex items-center rounded-xl p-1 text-xs">
          <button
            type="button"
            onClick={() => {
              setCameraMode('point_x');
              setCameraResetNonce((n) => n + 1);
            }}
            className={`rounded-lg px-2.5 py-1 font-medium transition ${
              cameraMode === 'point_x'
                ? 'bg-white/14 text-[#faf7f2]'
                : 'text-[#8f867b] hover:text-[#e7e0d6]'
            }`}
          >
            Side view
          </button>
          <button
            type="button"
            onClick={() => {
              setCameraMode('top_down');
              setCameraResetNonce((n) => n + 1);
            }}
            className={`rounded-lg px-2.5 py-1 font-medium transition ${
              cameraMode === 'top_down'
                ? 'bg-white/14 text-[#faf7f2]'
                : 'text-[#8f867b] hover:text-[#e7e0d6]'
            }`}
          >
            Top view
          </button>
        </div>

        {/* Sound Toggle (Official Minecraft .ogg Effects) */}
        <button
          type="button"
          onClick={toggleSound}
          aria-label={soundEnabled ? 'Mute Minecraft sounds' : 'Enable Minecraft sounds'}
          title={soundEnabled ? 'Minecraft sounds: ON' : 'Minecraft sounds: MUTED'}
          className="hud-glass rounded-xl p-2 text-[#b8afa4] transition hover:text-[#faf7f2]"
        >
          {soundEnabled ? (
            <SpeakerHigh className="h-4 w-4 text-emerald-400" weight="duotone" />
          ) : (
            <SpeakerSlash className="h-4 w-4 text-[#78716c]" weight="bold" />
          )}
        </button>

        {/* Progressive Disclosure Inspector Drawer Trigger */}
        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          className={`hud-glass inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition ${
            drawerOpen
              ? 'border-red-500/50 text-[#faf7f2]'
              : 'text-[#d6cec3] hover:text-[#faf7f2]'
          }`}
        >
          <Stack className="h-3.5 w-3.5 text-red-400" weight="duotone" />
          <span>{experienceMode === 'simple' ? 'Stored' : 'Keys'}</span>
          <span className="rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-[#f5f0e8]">
            {snapshot.keys.length}
          </span>
        </button>

        {/* Quiet Overflow Menu for Secondary Lifecycle Actions */}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Database actions"
            className="hud-glass rounded-xl p-2 text-[#b8afa4] transition hover:text-[#faf7f2]"
          >
            <DotsThree className="h-4 w-4" weight="bold" />
          </button>

          {menuOpen && (
            <div className="hud-glass absolute right-0 mt-2 w-56 overflow-hidden rounded-xl p-1.5 text-xs">
              <div className="flex items-center justify-between px-2.5 py-1.5 font-mono text-[11px] text-[#8f867b]">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-amber-400" weight="duotone" />
                  Expires in
                </span>
                <span className="text-[#d6cec3]">{countdown}</span>
              </div>
              <div className="my-1 border-t border-white/[0.07]" />

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setOnboardingOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[#e7e0d6] transition hover:bg-white/[0.07]"
              >
                <BookOpen className="h-3.5 w-3.5 text-red-400" weight="duotone" />
                How It Works
              </button>

              <button
                type="button"
                onClick={handleReconstruct}
                disabled={reconstructing || snapshot.status !== 'ready'}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[#e7e0d6] transition hover:bg-white/[0.07] disabled:opacity-40"
              >
                <ArrowCounterClockwise className={`h-3.5 w-3.5 ${reconstructing ? 'animate-spin' : ''}`} weight="bold" />
                Reconstruct from Minecraft
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadExport('json')}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[#e7e0d6] transition hover:bg-white/[0.07]"
              >
                <DownloadSimple className="h-3.5 w-3.5" weight="bold" />
                Export JSON
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadExport('resp')}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[#e7e0d6] transition hover:bg-white/[0.07]"
              >
                <DownloadSimple className="h-3.5 w-3.5" weight="bold" />
                Export RESP2
              </button>

              <div className="my-1 border-t border-white/[0.07]" />

              <button
                type="button"
                onClick={handleResetDatabase}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-red-400 transition hover:bg-red-500/15"
              >
                <Trash className="h-3.5 w-3.5" weight="duotone" />
                Reset Warehouse
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Progressive-Disclosure Slide-Over Right Drawer (Closed by Default!) */}
      <InspectorDrawer
        open={drawerOpen}
        tab={drawerTab}
        onTabChange={setDrawerTab}
        onClose={() => setDrawerOpen(false)}
        keys={snapshot.keys}
        traces={snapshot.recentTraces}
        events={snapshot.recentEvents}
        blueprint={snapshot.blueprint}
        containers={snapshot.containers}
        workers={snapshot.workers}
        selectedContainerId={selectedContainerId}
        onSelectContainer={handleSelectContainer}
      />

      {/* Bottom-Center Spotlight Command Dock (hidden while onboarding card is open) */}
      {!onboardingOpen && (
        <CommandDock
          disabled={snapshot.status !== 'ready'}
          running={runningCmd || reconstructing}
          drawerOpen={drawerOpen}
          mode={experienceMode}
          onModeChange={updateExperienceMode}
          traces={snapshot.recentTraces}
          latestEvent={snapshot.recentEvents[0] ?? null}
          workers={snapshot.workers}
          onExecute={handleExecuteCommand}
          showcase={showcase}
          onPlayShowcase={handlePlayShowcase}
          onStopShowcase={stopShowcase}
        />
      )}

      {/* Post-Build Interactive Onboarding (shown right after clicking Build My Database) */}
      <OnboardingOverlay
        open={onboardingOpen}
        status={snapshot.status}
        buildPct={buildPct}
        onComplete={(mode) => {
          updateExperienceMode(mode);
          setOnboardingOpen(false);
        }}
        onSkip={() => setOnboardingOpen(false)}
      />

      {/* Native <dialog> Tactile Minecraft Chest / Barrel Inspector */}
      <ChestInventoryDialog
        container={activeDialogContainer}
        initialSlot={dialogInitialSlot}
        caption={showcase?.caption}
        onClose={() => {
          setDialogContainerId(null);
          setDialogInitialSlot(null);
        }}
        onPhysicalInspect={handlePhysicalInspect}
      />
    </main>
  );
}
