/** Redis glob patterns: `*`, `?`, `[abc]`, `[^a-z]` and backslash escapes, matched on bytes. */
export function globMatcher(pattern: string): (text: string) => boolean {
  if (pattern === '*') return () => true;
  return (text) => matches(pattern, 0, text, 0);
}

function matches(p: string, pi: number, t: string, ti: number): boolean {
  // Where to resume after the last `*` if a later part fails. One is enough: an earlier star can
  // never match more than the last one can, so this stays linear instead of exponential.
  let starP = -1;
  let starT = 0;
  for (;;) {
    if (pi < p.length && p[pi] === '*') {
      starP = ++pi;
      starT = ti;
      continue;
    }
    if (ti === t.length) return pi >= p.length;
    const step = pi < p.length ? matchOne(p, pi, t[ti]) : null;
    if (step !== null) {
      pi = step;
      ti++;
    } else if (starP !== -1) {
      pi = starP;
      ti = ++starT;
    } else {
      return false;
    }
  }
}

/** Returns the pattern index after matching one character, or null. */
function matchOne(p: string, pi: number, ch: string): number | null {
  if (p[pi] === '?') return pi + 1;
  if (p[pi] === '\\' && pi + 1 < p.length) return p[pi + 1] === ch ? pi + 2 : null;
  if (p[pi] !== '[') return p[pi] === ch ? pi + 1 : null;

  let i = pi + 1;
  const negated = p[i] === '^';
  if (negated) i++;
  let found = false;
  while (i < p.length && p[i] !== ']') {
    if (p[i] === '\\' && i + 1 < p.length) i++;
    if (p[i + 1] === '-' && i + 2 < p.length) {
      const [low, high] = p[i] <= p[i + 2] ? [p[i], p[i + 2]] : [p[i + 2], p[i]];
      if (ch >= low && ch <= high) found = true;
      i += 3;
    } else {
      if (p[i] === ch) found = true;
      i++;
    }
  }
  return found !== negated ? i + 1 : null;
}
