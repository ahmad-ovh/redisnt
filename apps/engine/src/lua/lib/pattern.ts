import type { Meter } from './args.js';
import { RaisedError } from '../errors.js';
import type { LuaValue } from '../value.js';

const MAX_CAPTURES = 32;

/** Special values for the length of a capture. */
const UNFINISHED = -1;
const POSITION = -2;

const enum Char {
  Dollar = 36,
  Percent = 37,
  OpenParen = 40,
  CloseParen = 41,
  Star = 42,
  Plus = 43,
  Minus = 45,
  Dot = 46,
  Question = 63,
  OpenBracket = 91,
  CloseBracket = 93,
  Caret = 94,
  LowerB = 98,
  LowerF = 102
}

/** Classes as C's <ctype.h> defines them in the "C" locale, by lowercase letter. */
const CLASSES: Record<string, (c: number) => boolean> = {
  a: (c) => isLetter(c),
  c: (c) => c < 32 || c === 127,
  d: (c) => c >= 48 && c <= 57,
  l: (c) => c >= 97 && c <= 122,
  p: (c) => c > 32 && c < 127 && !isLetter(c) && !(c >= 48 && c <= 57),
  s: (c) => c === 32 || (c >= 9 && c <= 13),
  u: (c) => c >= 65 && c <= 90,
  w: (c) => isLetter(c) || (c >= 48 && c <= 57),
  x: (c) => (c >= 48 && c <= 57) || ((c | 32) >= 97 && (c | 32) <= 102),
  z: (c) => c === 0
};

const isLetter = (c: number) => (c | 32) >= 97 && (c | 32) <= 122;

/** CLASSES by character code of the letter, for the matcher's inner loop. */
const CLASS_TABLE: (((c: number) => boolean) | undefined)[] = [];
for (const [letter, test] of Object.entries(CLASSES)) CLASS_TABLE[letter.charCodeAt(0)] = test;

/**
 * Lua's backtracking pattern matcher, after lstrlib.c. Positions are zero-based, and a
 * failed match is -1.
 */
export class PatternMatcher {
  private level = 0;
  private readonly starts: number[] = [];
  private readonly lengths: number[] = [];

  constructor(
    readonly source: string,
    private readonly pattern: string,
    /** Backtracking can take longer than the age of the universe, so every step counts as work. */
    private readonly meter: Meter
  ) {}

  /** Matches at exactly `start`. Returns the end of the match. */
  matchAt(start: number, patternStart: number): number {
    this.level = 0;
    return this.match(start, patternStart);
  }

  /** The captures of the last match, or the whole match if the pattern has none. */
  captures(start: number, end: number): LuaValue[] {
    const count = this.level === 0 ? 1 : this.level;
    const values: LuaValue[] = [];
    for (let i = 0; i < count; i++) values.push(this.capture(i, start, end));
    return values;
  }

  /** Only the explicit captures, which is what `find` returns after the positions. */
  explicitCaptures(): LuaValue[] {
    return this.level === 0 ? [] : this.captures(0, 0);
  }

  capture(index: number, start: number, end: number): string | number {
    if (index >= this.level) {
      if (index === 0) return this.source.slice(start, end);
      throw new RaisedError('invalid capture index');
    }
    const length = this.lengths[index];
    if (length === UNFINISHED) throw new RaisedError('unfinished capture');
    if (length === POSITION) return this.starts[index] + 1;
    return this.source.substr(this.starts[index], length);
  }

  private match(from: number, patternFrom: number): number {
    this.meter.spend(1);
    const { source, pattern } = this;
    let s = from;
    let p = patternFrom;
    while (p < pattern.length) {
      switch (pattern.charCodeAt(p)) {
        case Char.OpenParen:
          return pattern.charCodeAt(p + 1) === Char.CloseParen
            ? this.startCapture(s, p + 2, POSITION)
            : this.startCapture(s, p + 1, UNFINISHED);
        case Char.CloseParen:
          return this.endCapture(s, p + 1);
        case Char.Percent: {
          const next = pattern.charCodeAt(p + 1);
          if (next === Char.LowerB) {
            s = this.matchBalance(s, p + 2);
            if (s < 0) return -1;
            p += 4;
            continue;
          }
          if (next === Char.LowerF) {
            p += 2;
            if (pattern.charCodeAt(p) !== Char.OpenBracket) {
              throw new RaisedError("missing '[' after '%f' in pattern");
            }
            const end = this.classEnd(p);
            // Both ends of the subject count as NUL characters.
            const previous = s === 0 ? 0 : source.charCodeAt(s - 1);
            const current = s < source.length ? source.charCodeAt(s) : 0;
            if (this.matchesSet(previous, p, end - 1) || !this.matchesSet(current, p, end - 1)) return -1;
            p = end;
            continue;
          }
          if (next >= 48 && next <= 57) {
            s = this.matchBackReference(s, next);
            if (s < 0) return -1;
            p += 2;
            continue;
          }
          break;
        }
        case Char.Dollar:
          // Only an anchor at the very end of the pattern.
          if (p + 1 === pattern.length) return s === source.length ? s : -1;
          break;
      }

      const end = this.classEnd(p);
      const matches = s < source.length && this.matchesSingle(source.charCodeAt(s), p, end);
      switch (pattern.charCodeAt(end)) {
        case Char.Question: {
          if (matches) {
            const result = this.match(s + 1, end + 1);
            if (result >= 0) return result;
          }
          p = end + 1;
          continue;
        }
        case Char.Star:
          return this.expandGreedy(s, p, end);
        case Char.Plus:
          return matches ? this.expandGreedy(s + 1, p, end) : -1;
        case Char.Minus:
          return this.expandLazy(s, p, end);
        default:
          if (!matches) return -1;
          s++;
          p = end;
      }
    }
    return s;
  }

  /** The index just past the single-character class that starts at `p`. */
  private classEnd(p: number): number {
    const { pattern } = this;
    const c = pattern.charCodeAt(p++);
    if (c === Char.Percent) {
      if (p >= pattern.length) throw new RaisedError("malformed pattern (ends with '%')");
      return p + 1;
    }
    if (c === Char.OpenBracket) {
      if (pattern.charCodeAt(p) === Char.Caret) p++;
      // Checking after the first step makes a leading ']' an ordinary member.
      do {
        if (p >= pattern.length) throw new RaisedError("malformed pattern (missing ']')");
        if (pattern.charCodeAt(p++) === Char.Percent && p < pattern.length) p++;
      } while (pattern.charCodeAt(p) !== Char.CloseBracket);
      return p + 1;
    }
    return p;
  }

  private matchesSingle(c: number, p: number, end: number): boolean {
    const first = this.pattern.charCodeAt(p);
    switch (first) {
      case Char.Dot:
        return true;
      case Char.Percent:
        return matchesClass(c, this.pattern.charCodeAt(p + 1));
      case Char.OpenBracket:
        return this.matchesSet(c, p, end - 1);
      default:
        return first === c;
    }
  }

  /** Tests a `[set]`, with `p` at the opening and `last` at the closing bracket. */
  private matchesSet(c: number, p: number, last: number): boolean {
    const { pattern } = this;
    let found = true;
    if (pattern.charCodeAt(p + 1) === Char.Caret) {
      found = false;
      p++;
    }
    while (++p < last) {
      const member = pattern.charCodeAt(p);
      if (member === Char.Percent) {
        p++;
        if (matchesClass(c, pattern.charCodeAt(p))) return found;
      } else if (pattern.charCodeAt(p + 1) === Char.Minus && p + 2 < last) {
        p += 2;
        if (member <= c && c <= pattern.charCodeAt(p)) return found;
      } else if (member === c) {
        return found;
      }
    }
    return !found;
  }

  private matchBalance(s: number, p: number): number {
    const { source, pattern } = this;
    if (p + 1 >= pattern.length) throw new RaisedError('unbalanced pattern');
    const open = pattern.charCodeAt(p);
    const close = pattern.charCodeAt(p + 1);
    if (s >= source.length || source.charCodeAt(s) !== open) return -1;
    this.meter.spend((source.length - s) >> 3);
    let depth = 1;
    for (let i = s + 1; i < source.length; i++) {
      const c = source.charCodeAt(i);
      if (c === close) {
        if (--depth === 0) return i + 1;
      } else if (c === open) {
        depth++;
      }
    }
    return -1;
  }

  private expandGreedy(s: number, p: number, end: number): number {
    const { source } = this;
    let count = 0;
    while (s + count < source.length && this.matchesSingle(source.charCodeAt(s + count), p, end)) count++;
    this.meter.spend(count >> 3);
    for (; count >= 0; count--) {
      const result = this.match(s + count, end + 1);
      if (result >= 0) return result;
    }
    return -1;
  }

  private expandLazy(s: number, p: number, end: number): number {
    const { source } = this;
    for (let at = s; ; at++) {
      const result = this.match(at, end + 1);
      if (result >= 0) return result;
      if (at >= source.length || !this.matchesSingle(source.charCodeAt(at), p, end)) return -1;
    }
  }

  private startCapture(s: number, p: number, kind: number): number {
    if (this.level >= MAX_CAPTURES) throw new RaisedError('too many captures');
    this.starts[this.level] = s;
    this.lengths[this.level] = kind;
    this.level++;
    const result = this.match(s, p);
    if (result < 0) this.level--;
    return result;
  }

  private endCapture(s: number, p: number): number {
    let index = this.level - 1;
    while (index >= 0 && this.lengths[index] !== UNFINISHED) index--;
    if (index < 0) throw new RaisedError('invalid pattern capture');
    this.lengths[index] = s - this.starts[index];
    const result = this.match(s, p);
    if (result < 0) this.lengths[index] = UNFINISHED;
    return result;
  }

  private matchBackReference(s: number, digit: number): number {
    const index = digit - 49;
    if (index < 0 || index >= this.level || this.lengths[index] === UNFINISHED) {
      throw new RaisedError('invalid capture index');
    }
    const captured = this.source.substr(this.starts[index], this.lengths[index]);
    return this.source.startsWith(captured, s) ? s + captured.length : -1;
  }
}

/** `%a` and friends. An uppercase letter negates the class, any other character is literal. */
function matchesClass(c: number, letter: number): boolean {
  const test = CLASS_TABLE[letter | 32];
  if (test === undefined || !isLetter(letter)) return letter === c;
  return test(c) === (letter >= 97);
}
