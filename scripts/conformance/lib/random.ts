/** Deterministic randomness: the same seed text always yields the same command sequence. */
export class Random {
  private state: number;

  constructor(seed: string) {
    // FNV-1a, so that similar seeds ("1/lists/1", "1/lists/2") start far apart.
    let hash = 0x811c9dc5;
    for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
    this.state = hash >>> 0;
  }

  /** Uniform in [0, 1). Mulberry32. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  }

  /** Integer in [min, max]. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(choices: readonly T[]): T {
    return choices[Math.floor(this.next() * choices.length)]!;
  }

  /** `min` to `max` independent draws. */
  many<T>(min: number, max: number, draw: () => T): T[] {
    return Array.from({ length: this.int(min, max) }, draw);
  }

  /** The given arguments, or none of them. */
  maybe(probability: number, draw: () => string[]): string[] {
    return this.chance(probability) ? draw() : [];
  }
}
