'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ContainerSnapshot, SlotItemSnapshot } from '@redisnt/shared';
import { ArrowsClockwise, X } from '@phosphor-icons/react';
import { ItemPixelIcon } from './ItemPixelIcon';

interface ChestInventoryDialogProps {
  container: ContainerSnapshot | null;
  initialSlot?: number | null;
  /** Narration shown while a showcase is playing. */
  caption?: string | null;
  onClose: () => void;
  onPhysicalInspect: (containerId: string) => Promise<void>;
}

export function ChestInventoryDialog({
  container,
  initialSlot = null,
  caption = null,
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
      setSelectedSlot((prev) => {
        if (initialSlot !== null) {
          const exact = container.slots.find((s) => s.slot === initialSlot);
          if (exact) return exact;
        }
        if (prev && container.slots.some((s) => s.slot === prev.slot)) {
          return container.slots.find((s) => s.slot === prev.slot) ?? null;
        }
        return container.slots[0] ?? null;
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [container, initialSlot]);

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
      className="m-auto w-[calc(100vw-2rem)] max-w-xl rounded-2xl border border-white/15 bg-[#151311] p-0 text-[#f3efe8] shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm"
    >
      {container && (
        <div className="flex flex-col">
          {caption && (
            <p className="border-b border-white/[0.08] bg-red-500/15 px-5 py-3 text-base font-medium leading-snug text-[#faf7f2]">
              {caption}
            </p>
          )}
          {/* Header */}
          <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
            <div>
              <div className="flex items-center gap-2">
                <h1 id="chest-inspector-title" className="font-mono text-sm font-semibold text-[#f5f0e8]">
                  {container.label}
                </h1>
                <span className="rounded-md bg-white/[0.07] px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[#c7bfb5]">
                  {container.blockKind}
                </span>
              </div>
              <p className="mt-0.5 font-mono text-[11px] text-[#8f867b]">
                xyz ({container.pos.x}, {container.pos.y}, {container.pos.z}) · {container.usedSlots}/27 occupied
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePhysicalRefresh}
                disabled={inspecting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-xs font-medium text-[#e7e0d6] transition hover:bg-white/[0.1] disabled:opacity-45"
              >
                <ArrowsClockwise className={`h-3.5 w-3.5 ${inspecting ? 'animate-spin' : ''}`} weight="bold" />
                {inspecting ? 'Opening...' : 'Re-read in MC'}
              </button>
              <form method="dialog">
                <button
                  type="submit"
                  autoFocus
                  aria-label="Close container inspector"
                  className="rounded-lg p-1.5 text-[#8f867b] transition hover:bg-white/[0.08] hover:text-[#f5f0e8]"
                >
                  <X className="h-4 w-4" />
                </button>
              </form>
            </div>
          </div>

          {/* 9x3 Tactile Minecraft Inventory Grid */}
          <div className="p-5">
            <div className="grid grid-cols-9 gap-1.5 rounded-xl border border-white/[0.07] bg-[#0e0d0c] p-2.5">
              {Array.from({ length: 27 }, (_, idx) => {
                const item = slotsByIndex.get(idx);
                const isSelected = selectedSlot?.slot === idx;

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedSlot(item ?? null)}
                    aria-label={
                      item
                        ? `Slot ${idx}: ${item.displayName} (${item.itemName}${item.count > 1 ? ` x${item.count}` : ''})`
                        : `Empty slot ${idx}`
                    }
                    title={item ? `${item.displayName} (minecraft:${item.itemName})` : `Slot #${idx} (empty)`}
                    className={`relative flex aspect-square items-center justify-center rounded-md transition ${
                      isSelected ? 'mc-slot-active' : 'mc-slot'
                    }`}
                  >
                    {item ? (
                      <>
                        <ItemPixelIcon itemName={item.itemName} size={28} />
                        {item.count > 1 && (
                          <span className="absolute bottom-0.5 right-1 font-mono text-[10px] font-bold text-[#fde047] drop-shadow-[0_1px_1px_rgba(0,0,0,0.95)]">
                            {item.count}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="font-mono text-[9px] text-[#3f3a35]">{idx}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Authentic Minecraft-style NBT Tooltip Card */}
            <div className="mt-4 rounded-xl border border-white/[0.08] bg-[#0f0e0d] p-3.5">
              {selectedSlot ? (
                <div className="space-y-1.5 font-mono text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ItemPixelIcon itemName={selectedSlot.itemName} size={18} />
                      <span className="font-semibold text-[#fbbf24]">
                        {selectedSlot.displayName}
                      </span>
                    </div>
                    <span className="text-[11px] text-[#8f867b]">
                      slot #{selectedSlot.slot} · minecraft:{selectedSlot.itemName}
                      {selectedSlot.count > 1 ? ` ×${selectedSlot.count}` : ''}
                    </span>
                  </div>

                  {selectedSlot.redisKey && (
                    <div className="text-[11px] text-[#b8afa4]">
                      key <span className="text-[#f5f0e8]">{selectedSlot.redisKey}</span>
                      {' · '}
                      type <span className="uppercase text-red-400">{selectedSlot.redisType}</span>
                    </div>
                  )}

                  {selectedSlot.previewValue !== undefined && (
                    <div className="max-h-24 overflow-y-auto break-all rounded-lg bg-black/40 p-2.5 text-[11px] text-emerald-300">
                      {selectedSlot.previewValue}
                    </div>
                  )}

                  <div className="space-y-0.5 pt-1 text-[11px] text-[#8f867b]">
                    {selectedSlot.lore
                      .filter((line) => !line.startsWith('R1:'))
                      .map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                  </div>
                </div>
              ) : (
                <p className="font-mono text-xs text-[#78716c]">
                  Click any occupied slot above to inspect its vanilla Minecraft NBT item &amp; Redis payload.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
