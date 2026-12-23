import type { ContainerSnapshot, RoomBlueprint } from '@redisnt/shared';
import { clearLeftBooks, JOURNAL_CHEST, journalBooks, removeBooks, shelveBooks, withBook, type ChestWrites } from '../storage/journal.js';
import { toMoves, unpackBoxes, type SlotWrite } from '../storage/boxes.js';
import { ResourceLocks, type LockMode, type LockRequest } from '../storage/resourceLocks.js';
import type {
  ContainerMutateResult,
  DecodedSlot,
  PhysicalOpContext,
  PhysicalOpTiming,
  PhysicalStorageDriver
} from '../storage/storageInterface.js';
import type { RespValue } from '../resp/codec.js';
import type { Directory } from './directory.js';
import { outOfMemory, RedisError } from './errors.js';
import { chestLock, Keyspace, keyLock, MissingResources, type CommitPlan } from './keyspace.js';

/** Thrown by a blocking command that found nothing. The executor parks it until a key changes. */
export class BlockOnKeys extends Error {
  constructor(
    readonly keys: string[],
    readonly timeoutMs: number,
    readonly otherwise: RespValue,
    /** The command to run after waking, when it is not the original one (`$` in XREAD). */
    readonly resumeAs?: string[]
  ) {
    super('waiting for keys');
  }
}

/** What a transaction body returns: its reply, plus what to do once the commit is in place. */
export interface BodyResult {
  reply: RespValue;
  afterCommit?: Array<() => void>;
}

export type TransactionBody = (ks: Keyspace) => BodyResult;

export type TransactionOutcome = { kind: 'done'; reply: RespValue } | { kind: 'blocked'; on: BlockOnKeys };

export interface TransactionTrace {
  context: (preferredWorkerIndex?: number) => PhysicalOpContext;
  addTiming: (timing: PhysicalOpTiming) => void;
  onChest: (snapshot: ContainerSnapshot) => void;
}

/** Chests a transaction has looked into, and how often each had been written by then. */
type Seen = Map<string, { slots: DecodedSlot[]; writes: number }>;

const CHEST_PREFIX = chestLock('');
const ATTEMPTS = 3;
/** A room holds less than this. Only asking for the same thing over and over gets here. */
const MAX_REPLY_WEIGHT = 32 * 1024 * 1024;

/** Roughly the bytes a reply takes in memory. Stops counting once it is too much. */
function weigh(reply: RespValue): number {
  if (typeof reply.value === 'string') return reply.value.length + 64;
  if (!Array.isArray(reply.value)) return 64;
  let total = 64;
  for (const item of reply.value) {
    total += Array.isArray(item) ? weigh(item[0]) + weigh(item[1]) : weigh(item);
    if (total > MAX_REPLY_WEIGHT) break;
  }
  return total;
}

type Attempt = TransactionOutcome | { kind: 'missing'; resources: LockRequest };
type Evaluation = Exclude<Attempt, { kind: 'done' }> | { kind: 'done'; result: BodyResult; plan: CommitPlan };

/**
 * Runs command logic as serializable transactions against chests.
 *
 * 1. Lock the keys and chests the body is expected to use.
 * 2. Send bots to read those chests.
 * 3. Run the body, which is plain synchronous code, on what they found. If it needs something
 *    that is not locked yet, let everything go and start over with the bigger set. Chests that
 *    nobody wrote to meanwhile need no second visit.
 * 4. Write the difference back. More than one item goes through a journal first (`journal.ts`).
 * 5. Only then update the directory, wake blocked clients and answer.
 *
 * Locks are held from 1 to 5 (strict two-phase locking) and taken all at once, so transactions
 * behave as if they ran one by one, while those on different chests run side by side.
 */
export class TransactionExecutor {
  private readonly locks = new ResourceLocks();
  private readonly versions = new Map<string, number>();
  private readonly chestWrites = new Map<string, number>();
  private readonly keyListeners = new Set<(keys: string[]) => void>();
  private revision = 1;
  private journalId = Date.now();
  /** Journaled commits that failed part way. They are finished before anything else may run. */
  private readonly stuck = new Map<number, { writes: ChestWrites; plan: CommitPlan }>();
  private repair: Promise<void> | null = null;

  constructor(
    private readonly driver: PhysicalStorageDriver,
    private readonly directory: Directory,
    private readonly blueprint: RoomBlueprint
  ) {}

  readonly nextRev = (): number => ++this.revision;

  /** Revisions must keep growing across restarts. */
  sawRevision(rev: number): void {
    this.revision = Math.max(this.revision, rev);
  }

  /** Changes every time the key is written. This is what WATCH compares. */
  version(key: string, now: number): string {
    return `${this.versions.get(key) ?? 0}:${this.directory.get(key, now) ? 1 : 0}`;
  }

  onKeysChanged(listener: (keys: string[]) => void): void {
    this.keyListeners.add(listener);
  }

  /**
   * `onBlocked` runs while the locks are still held, so a caller that starts listening there
   * cannot miss a write that happens right after. `urgent` is for clients that waited and were just
   * woken: Redis serves them as part of the write itself, so they go before commands already queued.
   */
  async run(
    body: TransactionBody,
    expected: LockRequest,
    trace: TransactionTrace,
    { urgent = false, onBlocked }: { urgent?: boolean; onBlocked?: (on: BlockOnKeys) => void } = {}
  ): Promise<TransactionOutcome> {
    const wanted = new Map(expected);
    const seen: Seen = new Map();
    for (;;) {
      const release = await this.locks.acquire(new Map(wanted), urgent);
      let background: Promise<void> | undefined;
      try {
        if (this.stuck.size > 0) await this.finishStuck(trace);
        const attempt = await this.attempt(wanted, seen, body, trace, (work) => (background = work));
        if (attempt.kind !== 'missing') {
          if (attempt.kind === 'blocked') onBlocked?.(attempt.on);
          return attempt;
        }
        for (const [resource, mode] of attempt.resources) {
          if (wanted.get(resource) !== 'exclusive') wanted.set(resource, mode);
        }
      } finally {
        if (background) void background.finally(release);
        else release();
      }
    }
  }

  private async attempt(
    held: LockRequest,
    seen: Seen,
    body: TransactionBody,
    trace: TransactionTrace,
    runAfterReply: (work: Promise<void>) => void
  ): Promise<Attempt> {
    const chests = [...held].filter(([r]) => r.startsWith(CHEST_PREFIX)).map(([r, mode]) => ({ id: r.slice(CHEST_PREFIX.length), mode }));
    const opened = new Map<string, DecodedSlot[]>();
    for (const { id } of chests) {
      const last = seen.get(id);
      if (last?.writes === this.writesTo(id)) opened.set(id, last.slots);
    }
    // Many commands finish without a chest: errors, EXISTS, a NX that fails. Find out before walking.
    const dry = this.evaluate(held, opened, body);
    if (dry.kind === 'done') return this.commit(dry, opened, trace, runAfterReply);
    if (dry.kind === 'blocked') return dry;
    const covered = [...dry.resources].every(([r, mode]) => held.get(r) === 'exclusive' || held.get(r) === mode);
    if (!covered) return dry;

    if (chests.length === 1 && chests[0].mode === 'exclusive') {
      return this.attemptInOneVisit(chests[0].id, held, seen, body, trace, runAfterReply);
    }

    const unread = chests.filter(({ id }) => !opened.has(id));
    await Promise.all(
      unread.map(async ({ id }, i) => {
        const res = await this.readChest(id, trace, unread.length > 1 ? i : undefined);
        trace.addTiming(res.timing);
        trace.onChest(res.snapshot);
        opened.set(id, res.slots);
        seen.set(id, { slots: res.slots, writes: this.writesTo(id) });
      })
    );
    const outcome = this.evaluate(held, opened, body);
    return outcome.kind === 'done' ? this.commit(outcome, opened, trace, runAfterReply) : outcome;
  }

  private async commit(
    { result, plan }: Extract<Evaluation, { kind: 'done' }>,
    opened: ReadonlyMap<string, DecodedSlot[]>,
    trace: TransactionTrace,
    runAfterReply: (work: Promise<void>) => void
  ): Promise<Attempt> {
    const [only] = plan.writes;
    const alone = plan.writes.size === 1 && withBook(0, only[0], only[1], opened.get(only[0])!) !== null;
    if (alone) await this.writeAlone(only[0], only[1], plan, trace);
    else if (plan.writes.size > 0) await this.commitWithJournal(plan, trace, runAfterReply);
    return this.finish(result, plan);
  }

  /** The common case. The bot decides while the lid is open, so reading and writing share a walk. */
  private async attemptInOneVisit(
    chest: string,
    held: LockRequest,
    seen: Seen,
    body: TransactionBody,
    trace: TransactionTrace,
    runAfterReply: (work: Promise<void>) => void
  ): Promise<Attempt> {
    let outcome!: Evaluation;
    let noRoomForBook = false;
    let jammed = false;
    let after: DecodedSlot[] = [];
    for (let attempt = 0; !outcome; attempt++) {
      let opened = false;
      try {
        const res = await this.driver.mutateContainer(chest, trace.context(attempt || undefined), (slots) => {
          opened = true;
          after = slots;
          outcome = this.evaluate(held, new Map([[chest, slots]]), body);
          const writes = outcome.kind === 'done' ? outcome.plan.writes.get(chest) ?? [] : [];
          const mutations = withBook(++this.journalId, chest, writes, slots);
          noRoomForBook = mutations === null;
          return { mutations: mutations ?? [], result: undefined };
        });
        this.record(res, trace);
        after = res.slots;
      } catch (err) {
        // Jammed before the lid opened: nothing has happened, so another bot may try. Jammed after
        // the decision: some items may have moved, and the check below writes them all again.
        if (!outcome && (opened || attempt === ATTEMPTS - 1)) throw err;
        jammed = true;
      }
    }
    if (outcome.kind !== 'done') {
      if (!jammed) seen.set(chest, { slots: after, writes: this.writesTo(chest) });
      return outcome;
    }
    if (outcome.plan.writes.has(chest)) this.countWrite(chest);
    if (noRoomForBook) {
      await this.commitWithJournal(outcome.plan, trace, runAfterReply);
      return this.finish(outcome.result, outcome.plan);
    }
    const writes = outcome.plan.writes.get(chest) ?? [];
    if (jammed ? writes.length > 0 : !landed(after, writes)) await this.writeAlone(chest, writes, outcome.plan, trace);
    return this.finish(outcome.result, outcome.plan);
  }

  private evaluate(held: LockRequest, chests: ReadonlyMap<string, DecodedSlot[]>, body: TransactionBody): Evaluation {
    const ks = new Keyspace(this.directory, this.blueprint, held, chests, this.nextRev, Date.now());
    try {
      const result = body(ks);
      if (weigh(result.reply) > MAX_REPLY_WEIGHT) throw new RedisError('ERR the reply is too big, ask for less at once');
      return { kind: 'done', result, plan: ks.plan() };
    } catch (err) {
      if (err instanceof MissingResources) return { kind: 'missing', resources: err.resources };
      if (err instanceof BlockOnKeys) return { kind: 'blocked', on: err };
      throw err;
    }
  }

  private finish({ reply, afterCommit }: BodyResult, plan: CommitPlan): TransactionOutcome {
    plan.updateDirectory();
    for (const key of plan.touchedKeys) this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
    for (const effect of afterCommit ?? []) effect();
    if (plan.touchedKeys.length > 0) for (const listener of this.keyListeners) listener(plan.touchedKeys);
    return { kind: 'done', reply };
  }

  // ---------------------------------------------------------------- writing

  private async commitWithJournal(
    plan: CommitPlan,
    trace: TransactionTrace,
    runAfterReply: (work: Promise<void>) => void
  ): Promise<void> {
    const id = ++this.journalId;
    const books = journalBooks(id, plan.writes);
    let fits = true;
    try {
      for (let attempt = 0, shelved = false; !shelved && fits; attempt++) {
        try {
          const res = await this.driver.mutateContainer(JOURNAL_CHEST, trace.context(attempt || undefined), (slots) => {
            const earlier = removeBooks(new Set([id]), slots);
            if (earlier.length === books.length) return { mutations: [], result: undefined };
            const mutations = shelveBooks(books, slots);
            fits = mutations !== null;
            return { mutations: mutations ? [...earlier, ...mutations] : [], result: undefined };
          });
          this.record(res, trace);
          shelved = removeBooks(new Set([id]), res.slots).length === books.length;
          if (!shelved && fits && attempt >= ATTEMPTS - 1) throw new Error('the journal book did not stay in its barrel');
        } catch (err) {
          if (attempt >= ATTEMPTS - 1) throw err;
        }
      }
      if (fits) await this.writeAll(plan.writes, trace);
    } catch (err) {
      // The book may be in the barrel, and then a restart would carry this out. So it has to happen.
      this.stuck.set(id, { writes: plan.writes, plan });
      throw err;
    }
    if (!fits) throw outOfMemory(JOURNAL_CHEST);
    // The data is safe now, so the client need not wait for the bot to take the book out again.
    // The locks do wait: a stale book must never be replayed over a newer write.
    runAfterReply(
      this.retire(id, trace).catch(() => {
        this.stuck.set(id, { writes: plan.writes, plan });
      })
    );
  }

  /** A commit within one chest. Should it fail half way, it is finished before anything else runs. */
  private async writeAlone(chest: string, writes: SlotWrite[], plan: CommitPlan, trace: TransactionTrace): Promise<void> {
    try {
      await this.writeChest(chest, writes, trace.context(), trace, true);
    } catch (err) {
      this.stuck.set(++this.journalId, { writes: plan.writes, plan });
      throw err;
    }
  }

  /** Reads a chest. When a lid jams, another bot tries. */
  private async readChest(id: string, trace: TransactionTrace, bot?: number): ReturnType<PhysicalStorageDriver['readContainer']> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.driver.readContainer(id, trace.context(attempt === 0 ? bot : (bot ?? 0) + attempt));
      } catch (err) {
        if (attempt === ATTEMPTS - 1) throw err;
      }
    }
  }

  private finishStuck(trace: TransactionTrace): Promise<void> {
    this.repair ??= (async () => {
      for (const [id, { writes, plan }] of [...this.stuck].sort(([a], [b]) => a - b)) {
        await this.writeAll(writes, trace);
        await this.retire(id, trace);
        plan.updateDirectory();
        this.stuck.delete(id);
      }
    })().finally(() => {
      this.repair = null;
    });
    return this.repair;
  }

  private async writeAll(writes: ChestWrites, trace: TransactionTrace): Promise<void> {
    await Promise.all([...writes].map(([id, w], i) => this.writeChest(id, w, trace.context(i), trace)));
  }

  private async retire(id: number, trace: TransactionTrace): Promise<void> {
    const res = await this.driver.mutateContainer(JOURNAL_CHEST, trace.context(), (slots) => ({
      mutations: removeBooks(new Set([id]), slots),
      result: undefined
    }));
    trace.onChest(res.snapshot);
  }

  /** Writes slots and checks that they landed. Repeating is safe: each write sets a whole slot. */
  private async writeChest(
    id: string,
    writes: SlotWrite[],
    context: PhysicalOpContext,
    trace: TransactionTrace,
    /** Keep a journal book in the chest meanwhile. Off when the journal barrel already has one. */
    ownBook = false
  ): Promise<void> {
    let failure: unknown = new Error(`items did not stay in ${id}`);
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      try {
        this.countWrite(id);
        const res = await this.driver.mutateContainer(id, context, (slots) => {
          const guarded = ownBook ? withBook(++this.journalId, id, writes, slots) : null;
          return { mutations: guarded ?? [...toMoves(writes, slots), ...(id === JOURNAL_CHEST ? [] : clearLeftBooks(slots))], result: undefined };
        });
        this.record(res, trace);
        if (landed(res.slots, writes)) return;
      } catch (err) {
        failure = err;
      }
    }
    throw failure;
  }

  private writesTo(chest: string): number {
    return this.chestWrites.get(chest) ?? 0;
  }

  private countWrite(chest: string): void {
    this.chestWrites.set(chest, this.writesTo(chest) + 1);
  }

  private record(res: ContainerMutateResult<unknown>, trace: TransactionTrace): void {
    trace.addTiming(res.timing);
    trace.onChest(res.snapshot);
  }
}

/** Compares contents and not just revisions: Minecraft cuts off what is too long without an error. */
function landed(slots: DecodedSlot[], writes: SlotWrite[]): boolean {
  const found = new Map(unpackBoxes(slots).map((s) => [s.slot, s.envelope]));
  return writes.every(({ slot, env }) => {
    const there = found.get(slot) ?? null;
    return env ? there?.rev === env.rev && JSON.stringify(there) === JSON.stringify(env) : there === null;
  });
}

/** Locks for the keys a command names, and for the chests those keys are in right now. */
export function expectedLocks(
  keys: Iterable<string>,
  mode: LockMode,
  chestsOf: (key: string) => string[]
): Map<string, LockMode> {
  const request = new Map<string, LockMode>();
  for (const key of keys) {
    request.set(keyLock(key), mode);
    for (const chest of chestsOf(key)) request.set(chestLock(chest), mode);
  }
  return request;
}
