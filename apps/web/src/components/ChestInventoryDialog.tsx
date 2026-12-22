'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ContainerSnapshot, SlotItemSnapshot } from '@redisnt/shared';
import { RefreshCw, X } from 'lucide-react';
import { ITEM_ICON_META } from '@/lib/textures';

interface ChestInventoryDialogProps {
  container: ContainerSnapshot | null;
  onClose: () => void;
  onPhysicalInspect: (containerId: string) => Promise<void>;
}

export function ChestInventoryDialog({
  container,
  onClose,
  onPhysicalInspect
}: ChestInventoryDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<SlotItemSnapshot | null>(null);
  const [inspecting, setInspecting] = useState(false);

  // Sync native <dialog> showModal() / close() per Modern Web Guidance
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (container) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setSelectedSlot(container.slots[0] ?? null);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [container]);

  // Fallback click-outside dismiss for browsers without native closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleCloseEvent = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    onClose();
  };

  const handlePhysicalRefresh = async () => {
    if (!container) return;
    setInspecting(true);
    try {
      await onPhysicalInspect(container.id);
    } finally {
      setInspecting(false);
    }
  };

  const slotsByIndex = new Map<number, SlotItemSnapshot>();
  if (container) {
    for (const s of container.slots) slotsByIndex.set(s.slot, s);
  }

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="chest-inspector-title"
      onClose={handleCloseEvent}
      className="m-auto w-full max-w-2xl rounded-xl border-2 border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/75 backdrop:backdrop-blur-xs"
    >
      {container && (
        <div className="flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
            <div>
              <h1 id="chest-inspector-title" className="font-mono text-base font-bold text-slate-100">
                {container.label}{' '}
                <span className="ml-1.5 rounded bg-slate-800 px-2 py-0.5 text-xs font-normal text-cyan-300">
                  {container.blockKind.toUpperCase()}
                </span>
              </h1>
              <p className="mt-0.5 font-mono text-xs text-slate-400">
                World ({container.pos.x}, {container.pos.y}, {container.pos.z}) · {container.usedSlots}/27 slots occupied
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePhysicalRefresh}
                disabled={inspecting}
                className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${inspecting ? 'animate-spin' : ''}`} />
                {inspecting ? 'Worker Inspecting...' : 'Re-inspect in Minecraft'}
              </button>
              <form method="dialog">
                <button
                  type="submit"
                  autoFocus
                  aria-label="Close container inspector"
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </form>
            </div>
          </div>

          {/* 9x3 Authentic Minecraft Container Grid */}
          <div className="p-5">
            <div className="grid grid-cols-9 gap-1.5 rounded-lg border border-slate-700 bg-slate-950/90 p-3">
              {Array.from({ length: 27 }, (_, idx) => {
                const item = slotsByIndex.get(idx);
                const meta = item ? ITEM_ICON_META[item.itemName] : undefined;
                const isSelected = selectedSlot?.slot === idx;

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedSlot(item ?? null)}
                    title={item ? `${item.displayName} (${item.itemName})` : `Empty slot #${idx}`}
                    className={`relative flex aspect-square flex-col items-center justify-center rounded border-2 text-center transition ${
                      isSelected
                        ? 'border-cyan-400 bg-slate-800 ring-2 ring-cyan-400/30'
                        : item
                          ? 'border-slate-700 bg-slate-800/80 hover:border-slate-500'
                          : 'border-slate-800/80 bg-slate-900/60 hover:border-slate-700'
                    }`}
                  >
                    <span className="absolute left-1 top-0.5 font-mono text-[9px] text-slate-500">
                      {idx}
                    </span>
                    {item ? (
                      <>
                        <span
                          className="text-xl leading-none"
                          style={{ color: meta?.color ?? '#e2e8f0' }}
                        >
                          {meta?.glyph ?? '■'}
                        </span>
                        {item.count > 1 && (
                          <span className="absolute bottom-0.5 right-1 rounded bg-slate-950/85 px-1 font-mono text-[10px] font-bold text-amber-300">
                            {item.count}
                          </span>
                        )}
                      </>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Selected Slot NBT / Redis Inspector */}
            <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/80 p-3.5">
              {selectedSlot ? (
                <div className="space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-amber-300">
                      Slot #{selectedSlot.slot} — {selectedSlot.displayName}
                    </span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      minecraft:{selectedSlot.itemName} ×{selectedSlot.count}
                    </span>
                  </div>
                  {selectedSlot.redisKey && (
                    <div className="font-mono text-slate-300">
                      <span className="text-slate-500">Redis Key:</span> {selectedSlot.redisKey}{' '}
                      <span className="ml-2 text-slate-500">Type:</span>{' '}
                      <span className="uppercase text-cyan-300">{selectedSlot.redisType}</span>
                    </div>
                  )}
                  {selectedSlot.previewValue !== undefined && (
                    <div className="break-all rounded bg-slate-900 p-2 font-mono text-emerald-300">
                      {selectedSlot.previewValue}
                    </div>
                  )}
                  <div className="pt-1 font-mono text-[11px] text-slate-400">
                    {selectedSlot.lore
                      .filter((line) => !line.startsWith('R1:'))
                      .map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Select any occupied slot above to inspect its real Minecraft NBT display name, lore, and Redis payload.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
