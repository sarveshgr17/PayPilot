const TRAILING_LEGAL_SUFFIX_REGEX =
  /\s+(?:private limited|pvt ltd|inc|llc|ltd|corp|co)$/;

/**
 * Normalize a vendor name per spec.md Section 5 (normalisation):
 * lowercase, replace punctuation with spaces, collapse whitespace, and strip
 * recognized trailing legal suffixes only (never from the middle of a name).
 */
export function normalizeVendorName(raw: string): string {
  let normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[.,'"/\\()&!?:;\-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  while (TRAILING_LEGAL_SUFFIX_REGEX.test(normalized)) {
    normalized = normalized.replace(TRAILING_LEGAL_SUFFIX_REGEX, '').trim();
  }

  return normalized;
}

/**
 * Standard Wagner-Fischer Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  const curr: number[] = new Array<number>(b.length + 1).fill(0);

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    const charA = a.charAt(i - 1);

    for (let j = 1; j <= b.length; j += 1) {
      const cost = charA === b.charAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }

    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }

  return prev[b.length] ?? 0;
}

/**
 * Normalized Levenshtein similarity in [0, 1]:
 *   1 - levenshteinDistance(a, b) / Math.max(a.length, b.length)
 */
export function normalizedLevenshtein(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const maxLen = Math.max(a.length, b.length);
  return 1 - levenshteinDistance(a, b) / maxLen;
}

function sortTokens(normalized: string): string {
  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

/**
 * Token-aware normalized Levenshtein similarity (reused by Phase 3 vendor_check).
 *
 * Exact formula:
 *   tokenAwareLevenshteinSimilarity(a, b) = max(
 *     normalizedLevenshtein(a, b),
 *     normalizedLevenshtein(sortedTokens(a), sortedTokens(b))
 *   )
 * where sortedTokens(s) splits s on whitespace and joins tokens in lexicographical order.
 * Returns a score in [0, 1].
 */
export function tokenAwareLevenshteinSimilarity(
  aNorm: string,
  bNorm: string,
): number {
  const aTrim = aNorm.trim();
  const bTrim = bNorm.trim();
  if (aTrim.length === 0 && bTrim.length === 0) return 1;
  if (aTrim.length === 0 || bTrim.length === 0) return 0;

  const rawScore = normalizedLevenshtein(aTrim, bTrim);
  const sortedScore = normalizedLevenshtein(sortTokens(aTrim), sortTokens(bTrim));
  return Math.max(rawScore, sortedScore);
}
