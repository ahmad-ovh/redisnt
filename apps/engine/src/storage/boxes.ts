import { encodeRecordToItem, type StoredRecordEnvelope } from './itemCodec.js';
import type { DecodedSlot, SlotMutation } from './storageInterface.js';

/**
 * Shulker boxes: how a chest of 27 slots holds hundreds of keys.
 *
 * A box is one item with 27 items inside. Slots 0 to 26 are the chest's own. The slots inside the
 * box at chest slot `s` are numbered from `27 + 27 * s`, so the rest of the engine only ever deals
 * with "a slot of this chest". Changing something in a box replaces the whole box in one move.
 */
export const CHEST_SLOTS = 27;
export const BOX_SLOTS = 27;

export interface StoredSlot {
  slot: number;
  envelope: StoredRecordEnvelope | null;
}

export interface SlotWrite {
  slot: number;
  env: StoredRecordEnvelope | null;
}

export const slotInBox = (box: number, inner: number): number => CHEST_SLOTS + box * BOX_SLOTS + inner;

/** The slot a player sees: the item itself, or the box it is in. */
export const chestSlotOf = (slot: number): number =>
  slot < CHEST_SLOTS ? slot : Math.floor((slot - CHEST_SLOTS) / BOX_SLOTS);

const unpacked = new WeakMap<readonly DecodedSlot[], StoredSlot[]>();

/** Lists the contents of boxes next to the chest's own items. A box itself has no envelope here. */
export function unpackBoxes(slots: readonly DecodedSlot[]): StoredSlot[] {
  let out = unpacked.get(slots);
  if (!out) {
    out = slots.flatMap(({ slot, envelope }): StoredSlot[] => {
      if (envelope?.kind !== 'box') return [{ slot, envelope }];
      return [
        { slot, envelope: null },
        ...envelope.items!.map(([inner, env]) => ({ slot: slotInBox(slot, inner), envelope: env }))
      ];
    });
    unpacked.set(slots, out);
  }
  return out;
}

/** The moves that carry out `writes`, one for each chest slot they touch. */
export function toMoves(writes: readonly SlotWrite[], slots: readonly DecodedSlot[]): SlotMutation[] {
  const loose = new Map<number, StoredRecordEnvelope | null>();
  const boxes = new Map<number, Map<number, StoredRecordEnvelope>>();
  const order = new Set<number>();
  for (const { slot, env } of writes) {
    const at = chestSlotOf(slot);
    order.add(at);
    if (slot < CHEST_SLOTS) {
      loose.set(slot, env);
      continue;
    }
    let box = boxes.get(at);
    if (!box) {
      const current = slots.find((s) => s.slot === at)?.envelope;
      boxes.set(at, (box = new Map(current?.kind === 'box' ? current.items : [])));
    }
    const inner = slot - slotInBox(at, 0);
    if (env) box.set(inner, env);
    else box.delete(inner);
  }
  return Array.from(order, (slot): SlotMutation => {
    const box = boxes.get(slot);
    const env = box && box.size > 0 ? packBox(box) : loose.get(slot);
    return env ? { op: 'put', slot, item: encodeRecordToItem(env) } : { op: 'clear', slot };
  });
}

function packBox(contents: ReadonlyMap<number, StoredRecordEnvelope>): StoredRecordEnvelope {
  const items = [...contents].sort(([a], [b]) => a - b);
  return {
    v: 2,
    kind: 'box',
    key: '',
    type: items[0][1].type,
    items,
    rev: Math.max(...items.map(([, env]) => env.rev))
  };
}
