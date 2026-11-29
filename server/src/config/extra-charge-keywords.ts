/**
 * Hardcoded extra-charge keywords per spec.md Section 5 (line_items_vs_po) & Section 8.
 * These are excluded from PO item matching in Tier 1 while remaining in the final total.
 */
export const EXTRA_CHARGE_KEYWORDS = [
  'shipping',
  'freight',
  'handling',
  'delivery',
  'surcharge',
  'packaging',
] as const;

/**
 * Return the matching extra-charge keyword if the lowercased description contains one.
 */
export function matchExtraChargeKeyword(description: string): string | null {
  const lower = description.toLowerCase();
  for (const keyword of EXTRA_CHARGE_KEYWORDS) {
    if (lower.includes(keyword)) {
      return keyword;
    }
  }
  return null;
}
