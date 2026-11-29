import type { Vendor } from '@paypilot/shared';
import { SEED_VENDORS } from '../../src/db/seed-data.js';
import {
  normalizeVendorName,
  tokenAwareLevenshteinSimilarity,
} from '../../src/services/vendor-similarity.js';

export interface VendorSimilarityMatch {
  vendorId: string;
  vendorName: string;
  score: number;
}

/**
 * Score a normalized vendor name against a seeded vendor's normalized name and aliases.
 */
export function scoreAgainstVendor(
  candidateNorm: string,
  vendor: Vendor,
): number {
  let best = tokenAwareLevenshteinSimilarity(candidateNorm, vendor.normalized_name);
  for (const alias of vendor.aliases) {
    const aliasNorm = normalizeVendorName(alias);
    const aliasScore = tokenAwareLevenshteinSimilarity(candidateNorm, aliasNorm);
    if (aliasScore > best) {
      best = aliasScore;
    }
  }
  return best;
}

/**
 * Verify that Scenario 8's fake vendor scores in [0.65, 0.80] against the
 * target vendor and strictly below 0.65 against every other seeded vendor.
 */
export function verifyScenario8VendorSimilarity(
  fakeVendorName: string,
  targetVendorId: string,
  vendors: ReadonlyArray<Vendor> = SEED_VENDORS,
): { targetScore: number; allScores: VendorSimilarityMatch[] } {
  const fakeNorm = normalizeVendorName(fakeVendorName);
  const allScores: VendorSimilarityMatch[] = vendors.map((vendor) => ({
    vendorId: vendor.id,
    vendorName: vendor.name,
    score: scoreAgainstVendor(fakeNorm, vendor),
  }));

  const targetMatch = allScores.find((entry) => entry.vendorId === targetVendorId);
  if (!targetMatch) {
    throw new Error(`Target vendor ${targetVendorId} not found in SEED_VENDORS`);
  }

  if (targetMatch.score < 0.65 || targetMatch.score > 0.80) {
    throw new Error(
      `Scenario 8 vendor "${fakeVendorName}" scored ${targetMatch.score.toFixed(4)} against ${targetVendorId}; expected [0.65, 0.80]`,
    );
  }

  for (const entry of allScores) {
    if (entry.vendorId !== targetVendorId && entry.score >= 0.65) {
      throw new Error(
        `Scenario 8 vendor "${fakeVendorName}" collided with ${entry.vendorId} (${entry.score.toFixed(4)} >= 0.65)`,
      );
    }
  }

  return {
    targetScore: targetMatch.score,
    allScores,
  };
}
