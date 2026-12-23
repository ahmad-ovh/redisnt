import { compareBytes } from './bytes.js';

export interface ScoredMember {
  member: string;
  score: number;
}

export const compareScored = (a: ScoredMember, b: ScoredMember): number =>
  a.score - b.score || (a.score === b.score ? compareBytes(a.member, b.member) : 0);

/** Redis stores whole scores of small sets as integers, which have no -0. */
const withoutNegativeZero = (score: number): number => score + 0;

/**
 * Members ordered by score, then by bytes. Redis pairs a hash table with a skiplist; a sorted
 * array gives the same O(log n) lookups, and its O(n) insert never matters at chest sizes.
 */
export class SortedSet {
  private readonly scores = new Map<string, number>();
  private readonly order: ScoredMember[] = [];

  constructor(entries: Iterable<[member: string, score: number]> = []) {
    for (const [member, rawScore] of entries) {
      const score = withoutNegativeZero(rawScore);
      this.scores.set(member, score);
      this.order.push({ member, score });
    }
    this.order.sort(compareScored);
  }

  get size(): number {
    return this.order.length;
  }

  score(member: string): number | undefined {
    return this.scores.get(member);
  }

  has(member: string): boolean {
    return this.scores.has(member);
  }

  /** Zero-based position from the lowest score, or -1. */
  rank(member: string): number {
    const score = this.scores.get(member);
    return score === undefined ? -1 : this.lowerBound({ member, score });
  }

  set(member: string, rawScore: number): void {
    const score = withoutNegativeZero(rawScore);
    this.delete(member);
    this.scores.set(member, score);
    const entry = { member, score };
    this.order.splice(this.lowerBound(entry), 0, entry);
  }

  delete(member: string): boolean {
    const rank = this.rank(member);
    if (rank === -1) return false;
    this.order.splice(rank, 1);
    this.scores.delete(member);
    return true;
  }

  at(rank: number): ScoredMember | undefined {
    return this.order[rank];
  }

  slice(start: number, end: number): ScoredMember[] {
    return this.order.slice(start, end);
  }

  /** Length of the leading run that satisfies `test`. */
  countWhile(test: (entry: ScoredMember) => boolean): number {
    const end = this.order.findIndex((entry) => !test(entry));
    return end === -1 ? this.order.length : end;
  }

  [Symbol.iterator](): IterableIterator<ScoredMember> {
    return this.order[Symbol.iterator]();
  }

  private lowerBound(target: ScoredMember): number {
    let low = 0;
    let high = this.order.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compareScored(this.order[mid], target) < 0) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}
