import {
  VendorMatchResultSchema,
  type NormalisedInvoice,
  type SettingsMap,
  type Vendor,
  type VendorCandidateScore,
  type VendorMatchResult,
} from '@paypilot/shared';
import {
  normalizeVendorName,
  tokenAwareLevenshteinSimilarity,
} from '../services/vendor-similarity.js';

interface ScoredVendor {
  vendor: Vendor;
  candidate: VendorCandidateScore;
}

function scoreVendor(targetNorm: string, vendor: Vendor): ScoredVendor {
  let bestScore = tokenAwareLevenshteinSimilarity(targetNorm, vendor.normalized_name);
  let matchedVia: 'name' | 'alias' = 'name';

  for (const alias of vendor.aliases) {
    const aliasNorm = normalizeVendorName(alias);
    if (aliasNorm.length === 0) continue;
    const aliasScore = tokenAwareLevenshteinSimilarity(targetNorm, aliasNorm);
    if (aliasScore > bestScore) {
      bestScore = aliasScore;
      matchedVia = 'alias';
    }
  }

  return {
    vendor,
    candidate: {
      vendor_id: vendor.id,
      vendor_name: vendor.name,
      status: vendor.status,
      score: bestScore,
      matched_via: matchedVia,
    },
  };
}

/**
 * Stage 4 deterministic vendor matching per spec.md Section 5 (vendor_check).
 * Reuses server/src/services/vendor-similarity.ts exclusively.
 */
export function matchVendor(
  invoice: NormalisedInvoice,
  vendors: ReadonlyArray<Vendor>,
  settings: SettingsMap,
): VendorMatchResult {
  const targetNorm = invoice.vendor_name_norm?.trim() ?? '';
  if (targetNorm.length === 0) {
    return VendorMatchResultSchema.parse({
      outcome: 'missing',
      matched_vendor: null,
      score: null,
      candidates: [],
      notes: ['Vendor name is missing on the invoice'],
    });
  }

  // 1. Exact normalized name or alias check
  const exactMatches: ScoredVendor[] = [];
  for (const vendor of vendors) {
    if (vendor.normalized_name === targetNorm) {
      exactMatches.push({
        vendor,
        candidate: {
          vendor_id: vendor.id,
          vendor_name: vendor.name,
          status: vendor.status,
          score: 1,
          matched_via: 'name',
        },
      });
      continue;
    }

    const aliasMatched = vendor.aliases.some(
      (alias) => normalizeVendorName(alias) === targetNorm,
    );
    if (aliasMatched) {
      exactMatches.push({
        vendor,
        candidate: {
          vendor_id: vendor.id,
          vendor_name: vendor.name,
          status: vendor.status,
          score: 1,
          matched_via: 'alias',
        },
      });
    }
  }

  if (exactMatches.length > 1) {
    return VendorMatchResultSchema.parse({
      outcome: 'ambiguous',
      matched_vendor: null,
      score: 1,
      candidates: exactMatches.map((m) => m.candidate),
      notes: ['Exact normalized name or alias matches multiple vendor records'],
    });
  }

  if (exactMatches.length === 1) {
    const match = exactMatches[0];
    if (!match) throw new Error('Expected exact match entry');
    if (match.vendor.status === 'blocked') {
      return VendorMatchResultSchema.parse({
        outcome: 'blocked',
        matched_vendor: match.vendor,
        score: 1,
        candidates: [match.candidate],
        notes: [`Matched blocked vendor ${match.vendor.name} (${match.vendor.id})`],
      });
    }
    return VendorMatchResultSchema.parse({
      outcome: 'exact_or_alias_match',
      matched_vendor: match.vendor,
      score: 1,
      candidates: [match.candidate],
      notes: [],
    });
  }

  // 2. Fuzzy token-aware normalized Levenshtein scoring
  const scoredAll = vendors
    .map((vendor) => scoreVendor(targetNorm, vendor))
    .sort((a, b) => {
      if (b.candidate.score !== a.candidate.score) {
        return b.candidate.score - a.candidate.score;
      }
      return a.vendor.id.localeCompare(b.vendor.id);
    });

  const probableThreshold = settings.vendor_match_probable_threshold;
  const lookalikeThreshold = settings.vendor_match_lookalike_threshold;
  const ambiguityMargin = settings.vendor_match_ambiguity_margin;

  const approvedAboveProbable = scoredAll.filter(
    (entry) =>
      entry.vendor.status === 'approved' &&
      entry.candidate.score > probableThreshold,
  );

  if (approvedAboveProbable.length > 1) {
    const first = approvedAboveProbable[0];
    const second = approvedAboveProbable[1];
    if (
      first &&
      second &&
      first.candidate.score - second.candidate.score < ambiguityMargin
    ) {
      return VendorMatchResultSchema.parse({
        outcome: 'ambiguous',
        matched_vendor: null,
        score: first.candidate.score,
        candidates: approvedAboveProbable.slice(0, 5).map((e) => e.candidate),
        notes: [
          `Multiple approved vendors scored above ${String(probableThreshold)} within ambiguity margin ${String(ambiguityMargin)}`,
        ],
      });
    }
  }

  const topOverall = scoredAll[0];
  if (topOverall && topOverall.candidate.score > probableThreshold) {
    if (topOverall.vendor.status === 'blocked') {
      return VendorMatchResultSchema.parse({
        outcome: 'blocked',
        matched_vendor: topOverall.vendor,
        score: topOverall.candidate.score,
        candidates: scoredAll.slice(0, 5).map((e) => e.candidate),
        notes: [
          `Probable match to blocked vendor ${topOverall.vendor.name} (${topOverall.vendor.id}, score ${topOverall.candidate.score.toFixed(3)})`,
        ],
      });
    }

    return VendorMatchResultSchema.parse({
      outcome: 'probable_match',
      matched_vendor: topOverall.vendor,
      score: topOverall.candidate.score,
      candidates: scoredAll.slice(0, 5).map((e) => e.candidate),
      notes: [
        `Probable match via ${topOverall.candidate.matched_via} (score ${topOverall.candidate.score.toFixed(3)})`,
      ],
    });
  }

  // Below/equal probable threshold: compare against approved vendors (spec.md lines 127-128)
  const approvedScored = scoredAll.filter(
    (entry) => entry.vendor.status === 'approved',
  );
  const topApproved = approvedScored[0] ?? null;

  if (topApproved && topApproved.candidate.score >= lookalikeThreshold) {
    return VendorMatchResultSchema.parse({
      outcome: 'lookalike',
      matched_vendor: null,
      score: topApproved.candidate.score,
      candidates: approvedScored.slice(0, 5).map((e) => e.candidate),
      notes: [
        `Potential impersonation/lookalike of ${topApproved.vendor.name} (${topApproved.vendor.id}, similarity ${topApproved.candidate.score.toFixed(3)})`,
      ],
    });
  }

  return VendorMatchResultSchema.parse({
    outcome: 'unknown',
    matched_vendor: null,
    score: topApproved ? topApproved.candidate.score : null,
    candidates: approvedScored.slice(0, 5).map((e) => e.candidate),
    notes: topApproved
      ? [
          `Unknown vendor (closest approved: ${topApproved.vendor.name}, similarity ${topApproved.candidate.score.toFixed(3)})`,
        ]
      : ['Unknown vendor (no approved vendors configured)'],
  });
}
