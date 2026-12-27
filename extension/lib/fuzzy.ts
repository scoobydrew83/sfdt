const EXACT = 1000;
const PREFIX_BASE = 900;
const CONTAINS_BASE = 800;
const WORD_BOUNDARY_BASE = 500;
const LOOSE_BASE = 100;

/**
 * Score `candidate` against `query`. Higher is better; `null` = no match.
 * Case-insensitive. An empty/whitespace query matches everything at score 0
 * (the caller decides whether to show all candidates when the box is empty).
 */
export function fuzzyScore(query: string, candidate: string): number | null {
  const q = query.toLowerCase().trim();
  if (q === '') return 0;
  const c = candidate.toLowerCase();

  if (c === q) return EXACT;
  if (c.startsWith(q)) return PREFIX_BASE - Math.min(c.length - q.length, 98);

  const idx = c.indexOf(q);
  if (idx !== -1) return CONTAINS_BASE - Math.min(idx, 49) - Math.min(c.length - q.length, 49);

  const wb = wordBoundaryScore(q, candidate);
  if (wb !== null) return wb;

  return looseSubsequenceScore(q, c);
}

/**
 * Score a candidate that carries both an api-name key and a human label —
 * returns the better (higher) of the two, or null if neither matches. Undefined
 * keys are skipped, so callers can pass an optional api name.
 */
export function fuzzyScoreFields(
  query: string,
  ...keys: Array<string | undefined | null>
): number | null {
  let best: number | null = null;
  for (const key of keys) {
    if (key == null) continue;
    const s = fuzzyScore(query, key);
    if (s !== null && (best === null || s > best)) best = s;
  }
  return best;
}

/**
 * Stable descending sort by a numeric score: equal scores keep their input
 * order. (Array.sort is spec-stable on modern engines, but the explicit index
 * tiebreaker documents the guarantee and can't regress.)
 */
export function stableSortByScore<T>(items: readonly T[], score: (item: T) => number): T[] {
  return items
    .map((item, i) => ({ item, i, s: score(item) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

// GUARD(test: extension/test/lib-guards.test.ts::ranks initials of a camel-case name above scattered letters): initials of camel-case names would not match
function wordBoundaryScore(q: string, candidate: string): number | null {
  const boundaries: number[] = [];
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate.charAt(i);
    if (!/[a-z0-9]/i.test(ch)) continue;
    const prev = candidate.charAt(i - 1);
    const isStart = i === 0;
    const afterSep = prev !== '' && !/[a-z0-9]/i.test(prev);
    const camelHump = /[a-z]/.test(prev) && /[A-Z]/.test(ch);
    if (isStart || afterSep || camelHump) boundaries.push(i);
  }

  let qi = 0;
  const matchedAt: number[] = [];
  for (let bIdx = 0; bIdx < boundaries.length && qi < q.length; bIdx++) {
    const b = boundaries[bIdx];
    if (b !== undefined && candidate.charAt(b).toLowerCase() === q.charAt(qi)) {
      matchedAt.push(bIdx);
      qi++;
    }
  }
  if (qi < q.length) return null;
  // GUARD(test: extension/test/fuzzy.test.ts::ranks a tight acronym above the same letters scattered across more words): scattered initials would rank as high
  const first = matchedAt[0] ?? 0;
  const last = matchedAt[matchedAt.length - 1] ?? 0;
  const skipped = last - first - (matchedAt.length - 1);
  const contiguityBonus = Math.max(0, 100 - skipped * 12);
  const earlyBonus = Math.max(0, 40 - first * 8);
  return WORD_BOUNDARY_BASE + Math.min(contiguityBonus + earlyBonus, 199);
}

// GUARD(test: extension/test/lib-guards.test.ts::ranks letters that stand together above scattered ones): scattered letters would rank as high
function looseSubsequenceScore(q: string, c: string): number | null {
  let qi = 0;
  let firstIdx = -1;
  let contiguous = 0;
  let lastMatch = -2;
  for (let i = 0; i < c.length && qi < q.length; i++) {
    if (c.charAt(i) === q.charAt(qi)) {
      if (firstIdx === -1) firstIdx = i;
      if (i === lastMatch + 1) contiguous++;
      lastMatch = i;
      qi++;
    }
  }
  if (qi < q.length) return null;
  const earlyBonus = Math.max(0, 60 - firstIdx);
  return LOOSE_BASE + Math.min(contiguous * 20 + earlyBonus, 299);
}
