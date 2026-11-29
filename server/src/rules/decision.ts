import type {
  BilledLine,
  Decision,
  DecisionReason,
  DecisionTier,
  PoMatchResult,
  RuleResult,
  VendorMatchResult,
} from '@paypilot/shared';

export const SIGNAL_RISK_WEIGHTS: Readonly<Record<string, number>> = {
  vendor_blocked: 90,
  duplicate_exact: 90,
  non_positive_amount: 90,

  vendor_lookalike: 75,
  vendor_ambiguous: 75,
  tax_id_mismatch: 75,

  vendor_unknown: 60,

  cumulative_billing_exceeded: 45,
  amount_vs_po_exceeded: 45,

  invoice_consistency_failed: 40,
  tax_arithmetic_failed: 40,
  line_items_sum_failed: 40,
  po_wrong_vendor: 40,

  required_fields_missing: 35,

  po_missing: 30,
  po_not_found: 30,
  po_closed: 30,
  po_expired: 30,
  po_multiple_references: 30,
  duplicate_suspected: 30,

  date_validity_failed: 25,
  line_items_vs_po_failed: 25,
  currency_match_failed: 25,
};

const DEFAULT_ACTIVE_WARNING_WEIGHT = 10;

interface RuleSignalMapping {
  failSignal?: { signal_id: string; tier: DecisionTier };
  warnSignal?: { signal_id: string; tier: DecisionTier };
}

const RULE_SIGNAL_MAP: Readonly<Record<string, RuleSignalMapping>> = {
  required_fields: {
    failSignal: { signal_id: 'required_fields_missing', tier: 2 },
    warnSignal: { signal_id: 'required_fields_low_confidence', tier: 4 },
  },
  positive_amount: {
    failSignal: { signal_id: 'non_positive_amount', tier: 1 },
  },
  invoice_consistency: {
    failSignal: { signal_id: 'invoice_consistency_failed', tier: 3 },
    warnSignal: { signal_id: 'invoice_consistency_warn', tier: 4 },
  },
  line_items_sum: {
    failSignal: { signal_id: 'line_items_sum_failed', tier: 3 },
    warnSignal: { signal_id: 'line_items_sum_warn', tier: 4 },
  },
  tax_arithmetic: {
    failSignal: { signal_id: 'tax_arithmetic_failed', tier: 3 },
    warnSignal: { signal_id: 'tax_arithmetic_warn', tier: 4 },
  },
  tax_id_match: {
    failSignal: { signal_id: 'tax_id_mismatch', tier: 3 },
    warnSignal: { signal_id: 'tax_id_warn', tier: 4 },
  },
  amount_vs_po: {
    failSignal: { signal_id: 'amount_vs_po_exceeded', tier: 3 },
    warnSignal: { signal_id: 'amount_vs_po_tolerance_warn', tier: 4 },
  },
  line_items_vs_po: {
    failSignal: { signal_id: 'line_items_vs_po_failed', tier: 3 },
    warnSignal: { signal_id: 'line_items_vs_po_empty_warn', tier: 4 },
  },
  cumulative_billing: {
    failSignal: { signal_id: 'cumulative_billing_exceeded', tier: 3 },
    warnSignal: { signal_id: 'cumulative_billing_tolerance_warn', tier: 4 },
  },
  date_validity: {
    failSignal: { signal_id: 'date_validity_failed', tier: 3 },
  },
  duplicate_detection: {
    failSignal: { signal_id: 'duplicate_exact', tier: 1 },
    warnSignal: { signal_id: 'duplicate_suspected', tier: 3 },
  },
  currency_match: {
    failSignal: { signal_id: 'currency_match_failed', tier: 3 },
  },
};

function isRuleSkipped(rule: RuleResult): boolean {
  return rule.evidence?.skipped === true;
}

/**
 * Pure risk score computation (0-100 capped; informational only).
 * Counts each distinct triggered signal_id at most once and gives 0 points to skipped rules.
 */
export function computeRiskScore(reasons: ReadonlyArray<DecisionReason>): number {
  const seenSignals = new Set<string>();
  let total = 0;

  for (const reason of reasons) {
    if (seenSignals.has(reason.signal_id)) {
      continue;
    }
    seenSignals.add(reason.signal_id);

    const specificWeight = SIGNAL_RISK_WEIGHTS[reason.signal_id];
    if (specificWeight !== undefined) {
      total += specificWeight;
    } else {
      total += DEFAULT_ACTIVE_WARNING_WEIGHT;
    }
  }

  return Math.min(100, total);
}

export interface DecisionOutcome {
  decision: Decision;
  risk_score: number;
  decision_reasons: DecisionReason[];
  billed_lines: BilledLine[];
}

function tierToDecision(tier: DecisionTier): Decision {
  switch (tier) {
    case 1:
      return 'Reject';
    case 2:
      return 'Request info';
    case 3:
      return 'Flag for review';
    case 4:
      return 'Approve';
  }
}

/**
 * Stage 7 deterministic decision aggregation per spec.md Section 6.
 * Precedence: Reject (Tier 1) > Request info (Tier 2) > Flag for review (Tier 3) > Approve (Tier 4).
 */
export function decideOutcome(params: {
  vendorMatch: VendorMatchResult;
  poMatch: PoMatchResult;
  rules: ReadonlyArray<RuleResult>;
  billedLines: ReadonlyArray<BilledLine>;
}): DecisionOutcome {
  const reasons: DecisionReason[] = [];

  // Vendor-check signals
  switch (params.vendorMatch.outcome) {
    case 'blocked':
      reasons.push({
        signal_id: 'vendor_blocked',
        tier: 1,
        severity: 'critical',
        summary: params.vendorMatch.notes[0] ?? 'Matched blocked vendor',
      });
      break;
    case 'lookalike':
      reasons.push({
        signal_id: 'vendor_lookalike',
        tier: 3,
        severity: 'high',
        summary: params.vendorMatch.notes[0] ?? 'Potential lookalike vendor detected',
      });
      break;
    case 'ambiguous':
      reasons.push({
        signal_id: 'vendor_ambiguous',
        tier: 3,
        severity: 'high',
        summary: params.vendorMatch.notes[0] ?? 'Vendor match is ambiguous',
      });
      break;
    case 'unknown':
      reasons.push({
        signal_id: 'vendor_unknown',
        tier: 3,
        severity: 'high',
        summary: params.vendorMatch.notes[0] ?? 'Unknown vendor',
      });
      break;
    default:
      break;
  }

  // PO-match signals
  switch (params.poMatch.outcome) {
    case 'missing':
      reasons.push({
        signal_id: 'po_missing',
        tier: 2,
        severity: 'high',
        summary: params.poMatch.notes[0] ?? 'PO reference missing',
      });
      break;
    case 'not_found':
      reasons.push({
        signal_id: 'po_not_found',
        tier: 3,
        severity: 'high',
        summary: params.poMatch.notes[0] ?? 'PO reference not found',
      });
      break;
    case 'closed':
      reasons.push({
        signal_id: 'po_closed',
        tier: 3,
        severity: 'high',
        summary: params.poMatch.notes[0] ?? 'PO is closed',
      });
      break;
    case 'expired':
      reasons.push({
        signal_id: 'po_expired',
        tier: 3,
        severity: 'high',
        summary: params.poMatch.notes[0] ?? 'PO is expired',
      });
      break;
    case 'multiple_references':
      reasons.push({
        signal_id: 'po_multiple_references',
        tier: 3,
        severity: 'high',
        summary: params.poMatch.notes[0] ?? 'Multiple PO references found',
      });
      break;
    case 'belongs_to_other_vendor':
      reasons.push({
        signal_id: 'po_wrong_vendor',
        tier: 3,
        severity: 'high',
        summary: params.poMatch.notes[0] ?? 'PO belongs to a different vendor',
      });
      break;
    default:
      break;
  }

  // Rule signals (skipping upstream-skipped warnings so they add 0 risk points)
  for (const rule of params.rules) {
    if (rule.status === 'pass' || isRuleSkipped(rule)) {
      continue;
    }

    const mapping = RULE_SIGNAL_MAP[rule.id];
    if (!mapping) continue;

    if (rule.status === 'fail' && mapping.failSignal) {
      reasons.push({
        signal_id: mapping.failSignal.signal_id,
        tier: mapping.failSignal.tier,
        severity: rule.severity,
        summary: rule.detail,
      });
    } else if (rule.status === 'warn' && mapping.warnSignal) {
      reasons.push({
        signal_id: mapping.warnSignal.signal_id,
        tier: mapping.warnSignal.tier,
        severity: rule.severity,
        summary: rule.detail,
      });
    }
  }

  reasons.sort((a, b) => a.tier - b.tier);

  const winningTier: DecisionTier = reasons[0]?.tier ?? 4;
  const decision = tierToDecision(winningTier);
  const riskScore = computeRiskScore(reasons);

  return {
    decision,
    risk_score: riskScore,
    decision_reasons: reasons,
    billed_lines: [...params.billedLines],
  };
}
