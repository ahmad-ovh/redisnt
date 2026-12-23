import { encodeRecordToItem, type StoredRecordEnvelope } from './itemCodec.js';
import { CHEST_SLOTS, chestSlotOf, toMoves, type SlotWrite } from './boxes.js';
import type { DecodedSlot, SlotMutation } from './storageInterface.js';

export const JOURNAL_CHEST = 'journal-0';

/** Keeps a journal book well inside what one Minecraft packet can carry. */
const BOOK_BYTES = 64 * 1024;

export type ChestWrites = Map<string, SlotWrite[]>;

/**
 * Write-ahead journal for commits that change more than one item.
 *
 * A bot moves items one at a time, so a crash can strike when half of a commit is in place.
 * Before the first item moves, the whole commit is written down in a book. If the engine finds
 * that book when it starts, it finishes the job. Writes name an exact slot and its full content,
 * so doing them twice is harmless.
 *
 * A commit inside one chest keeps its book in that same chest, for the length of a single visit
 * (`withBook`). A commit across chests uses the journal barrel.
 */
export function journalBooks(id: number, writes: ChestWrites): StoredRecordEnvelope[] {
  const text = JSON.stringify([...writes]);
  const total = Math.ceil(text.length / BOOK_BYTES);
  return Array.from({ length: total }, (_, i) => ({
    v: 2,
    kind: 'journal',
    key: '',
    type: 'journal',
    value: text.slice(i * BOOK_BYTES, (i + 1) * BOOK_BYTES),
    part: [i, total],
    rev: id
  }));
}

/** Puts the books in free slots. The caller runs this inside a write to the journal chest. */
export function shelveBooks(books: StoredRecordEnvelope[], slots: DecodedSlot[]): SlotMutation[] | null {
  const used = new Set(slots.map((s) => s.slot));
  const free = Array.from({ length: CHEST_SLOTS }, (_, slot) => slot).filter((slot) => !used.has(slot));
  if (free.length < books.length) return null;
  return books.map((book, i) => ({ op: 'put', slot: free[i], item: encodeRecordToItem(book) }));
}

/**
 * Slot writes for a commit that fits in one chest, wrapped in a book when there is more than one.
 * Null means that chest has no room for the book, so the journal barrel has to be used.
 */
export function withBook(
  id: number,
  chest: string,
  writes: SlotWrite[],
  slots: DecodedSlot[]
): SlotMutation[] | null {
  const moves = toMoves(writes, slots);
  const old = clearLeftBooks(slots);
  if (moves.length < 2) return [...moves, ...old];
  const books = journalBooks(id, new Map([[chest, writes]]));
  const taken = writes.map(({ slot }) => ({ slot: chestSlotOf(slot) }) as DecodedSlot);
  const shelved = shelveBooks(books, [...slots, ...taken]);
  return shelved && [...shelved, ...moves, ...shelved.map((m): SlotMutation => ({ op: 'clear', slot: m.slot })), ...old];
}

/**
 * Takes out books that a failed visit left in a chest. Its commit is always the next one to write
 * there, so this belongs at the end of that write. Left in, a book would undo later writes when
 * the engine restarts and replays it.
 */
export function clearLeftBooks(slots: DecodedSlot[]): SlotMutation[] {
  return slots.filter((s) => s.envelope?.kind === 'journal').map((s) => ({ op: 'clear', slot: s.slot }));
}

export function removeBooks(ids: ReadonlySet<number>, slots: DecodedSlot[]): SlotMutation[] {
  return slots
    .filter((s) => s.envelope?.kind === 'journal' && ids.has(s.envelope.rev))
    .map((s) => ({ op: 'clear', slot: s.slot }));
}

/**
 * Commits to finish, oldest first. An entry with a missing book was never started (chests are
 * only touched once the last book is in place), so it is reported as `abandoned` instead.
 */
export function readJournal(slots: DecodedSlot[]): {
  unfinished: Array<{ id: number; writes: ChestWrites }>;
  abandoned: number[];
} {
  const entries = new Map<number, StoredRecordEnvelope[]>();
  for (const { envelope } of slots) {
    if (envelope?.kind !== 'journal') continue;
    entries.set(envelope.rev, [...(entries.get(envelope.rev) ?? []), envelope]);
  }
  const unfinished: Array<{ id: number; writes: ChestWrites }> = [];
  const abandoned: number[] = [];
  for (const [id, books] of [...entries].sort(([a], [b]) => a - b)) {
    books.sort((a, b) => a.part![0] - b.part![0]);
    if (books.length !== books[0].part![1]) {
      abandoned.push(id);
      continue;
    }
    const text = books.map((b) => b.value ?? '').join('');
    unfinished.push({ id, writes: new Map(JSON.parse(text) as Array<[string, never[]]>) });
  }
  return { unfinished, abandoned };
}
