import { describe, expect, it } from 'vitest';
import {
  PoMatchOutcomeSchema,
  VendorMatchOutcomeSchema,
  type Decision,
  type DecisionReason,
  type PoMatchOutcome,
  type PoMatchResult,
  type VendorMatchOutcome,
  type VendorMatchResult,
} from '@paypilot/shared';
import { decideOutcome } from '../rules/decision.js';

function makeVendorMatch(
  outcome: VendorMatchOutcome,
  notes: string[] = [],
): VendorMatchResult {
  return {
    outcome,
    matched_vendor: null,
    score: null,
    candidates: [],
    notes,
  };
}

function makePoMatch(
  outcome: PoMatchOutcome,
  notes: string[] = [],
): PoMatchResult {
  return {
    outcome,
    po: null,
    references: [],
    notes,
  };
}

interface ExpectedOutcomeCase {
  outcome: VendorMatchOutcome | PoMatchOutcome;
  expectedDecision: Decision;
  expectedRiskScore: number;
  expectedReasonWithoutNote: DecisionReason | null;
  expectedReasonWithNote: DecisionReason | null;
}

const VENDOR_OUTCOME_CASES: ReadonlyArray<ExpectedOutcomeCase> = [
  {
    outcome: 'missing',
    expectedDecision: 'Approve',
    expectedRiskScore: 0,
    expectedReasonWithoutNote: null,
    expectedReasonWithNote: null,
  },
  {
    outcome: 'exact_or_alias_match',
    expectedDecision: 'Approve',
    expectedRiskScore: 0,
    expectedReasonWithoutNote: null,
    expectedReasonWithNote: null,
  },
  {
    outcome: 'probable_match',
    expectedDecision: 'Approve',
    expectedRiskScore: 0,
    expectedReasonWithoutNote: null,
    expectedReasonWithNote: null,
  },
  {
    outcome: 'blocked',
    expectedDecision: 'Reject',
    expectedRiskScore: 90,
    expectedReasonWithoutNote: {
      signal_id: 'vendor_blocked',
      tier: 1,
      severity: 'critical',
      summary: 'Matched blocked vendor',
    },
    expectedReasonWithNote: {
      signal_id: 'vendor_blocked',
      tier: 1,
      severity: 'critical',
      summary: 'Custom note: blocked',
    },
  },
  {
    outcome: 'lookalike',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 75,
    expectedReasonWithoutNote: {
      signal_id: 'vendor_lookalike',
      tier: 3,
      severity: 'high',
      summary: 'Potential lookalike vendor detected',
    },
    expectedReasonWithNote: {
      signal_id: 'vendor_lookalike',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: lookalike',
    },
  },
  {
    outcome: 'ambiguous',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 75,
    expectedReasonWithoutNote: {
      signal_id: 'vendor_ambiguous',
      tier: 3,
      severity: 'high',
      summary: 'Vendor match is ambiguous',
    },
    expectedReasonWithNote: {
      signal_id: 'vendor_ambiguous',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: ambiguous',
    },
  },
  {
    outcome: 'unknown',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 60,
    expectedReasonWithoutNote: {
      signal_id: 'vendor_unknown',
      tier: 3,
      severity: 'high',
      summary: 'Unknown vendor',
    },
    expectedReasonWithNote: {
      signal_id: 'vendor_unknown',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: unknown',
    },
  },
];

const PO_OUTCOME_CASES: ReadonlyArray<ExpectedOutcomeCase> = [
  {
    outcome: 'found',
    expectedDecision: 'Approve',
    expectedRiskScore: 0,
    expectedReasonWithoutNote: null,
    expectedReasonWithNote: null,
  },
  {
    outcome: 'missing',
    expectedDecision: 'Request info',
    expectedRiskScore: 30,
    expectedReasonWithoutNote: {
      signal_id: 'po_missing',
      tier: 2,
      severity: 'high',
      summary: 'PO reference missing',
    },
    expectedReasonWithNote: {
      signal_id: 'po_missing',
      tier: 2,
      severity: 'high',
      summary: 'Custom note: missing',
    },
  },
  {
    outcome: 'not_found',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 30,
    expectedReasonWithoutNote: {
      signal_id: 'po_not_found',
      tier: 3,
      severity: 'high',
      summary: 'PO reference not found',
    },
    expectedReasonWithNote: {
      signal_id: 'po_not_found',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: not_found',
    },
  },
  {
    outcome: 'closed',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 30,
    expectedReasonWithoutNote: {
      signal_id: 'po_closed',
      tier: 3,
      severity: 'high',
      summary: 'PO is closed',
    },
    expectedReasonWithNote: {
      signal_id: 'po_closed',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: closed',
    },
  },
  {
    outcome: 'expired',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 30,
    expectedReasonWithoutNote: {
      signal_id: 'po_expired',
      tier: 3,
      severity: 'high',
      summary: 'PO is expired',
    },
    expectedReasonWithNote: {
      signal_id: 'po_expired',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: expired',
    },
  },
  {
    outcome: 'multiple_references',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 30,
    expectedReasonWithoutNote: {
      signal_id: 'po_multiple_references',
      tier: 3,
      severity: 'high',
      summary: 'Multiple PO references found',
    },
    expectedReasonWithNote: {
      signal_id: 'po_multiple_references',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: multiple_references',
    },
  },
  {
    outcome: 'belongs_to_other_vendor',
    expectedDecision: 'Flag for review',
    expectedRiskScore: 40,
    expectedReasonWithoutNote: {
      signal_id: 'po_wrong_vendor',
      tier: 3,
      severity: 'high',
      summary: 'PO belongs to a different vendor',
    },
    expectedReasonWithNote: {
      signal_id: 'po_wrong_vendor',
      tier: 3,
      severity: 'high',
      summary: 'Custom note: belongs_to_other_vendor',
    },
  },
];

describe('decideOutcome vendor & PO outcome signal mappings', () => {
  it('covers every VendorMatchOutcomeSchema and PoMatchOutcomeSchema enum value', () => {
    expect(VENDOR_OUTCOME_CASES.map((c) => c.outcome).sort()).toEqual(
      [...VendorMatchOutcomeSchema.options].sort(),
    );
    expect(PO_OUTCOME_CASES.map((c) => c.outcome).sort()).toEqual(
      [...PoMatchOutcomeSchema.options].sort(),
    );
  });

  it.each(VENDOR_OUTCOME_CASES)(
    'maps vendor outcome "$outcome" identically with and without notes[0]',
    (testCase) => {
      const outcome = testCase.outcome as VendorMatchOutcome;

      const withoutNote = decideOutcome({
        vendorMatch: makeVendorMatch(outcome, []),
        poMatch: makePoMatch('found', []),
        rules: [],
        billedLines: [],
      });
      expect(withoutNote.decision).toBe(testCase.expectedDecision);
      expect(withoutNote.risk_score).toBe(testCase.expectedRiskScore);
      expect(withoutNote.decision_reasons).toEqual(
        testCase.expectedReasonWithoutNote ? [testCase.expectedReasonWithoutNote] : [],
      );

      const withNote = decideOutcome({
        vendorMatch: makeVendorMatch(outcome, [`Custom note: ${outcome}`]),
        poMatch: makePoMatch('found', []),
        rules: [],
        billedLines: [],
      });
      expect(withNote.decision).toBe(testCase.expectedDecision);
      expect(withNote.risk_score).toBe(testCase.expectedRiskScore);
      expect(withNote.decision_reasons).toEqual(
        testCase.expectedReasonWithNote ? [testCase.expectedReasonWithNote] : [],
      );
    },
  );

  it.each(PO_OUTCOME_CASES)(
    'maps PO outcome "$outcome" identically with and without notes[0]',
    (testCase) => {
      const outcome = testCase.outcome as PoMatchOutcome;

      const withoutNote = decideOutcome({
        vendorMatch: makeVendorMatch('exact_or_alias_match', []),
        poMatch: makePoMatch(outcome, []),
        rules: [],
        billedLines: [],
      });
      expect(withoutNote.decision).toBe(testCase.expectedDecision);
      expect(withoutNote.risk_score).toBe(testCase.expectedRiskScore);
      expect(withoutNote.decision_reasons).toEqual(
        testCase.expectedReasonWithoutNote ? [testCase.expectedReasonWithoutNote] : [],
      );

      const withNote = decideOutcome({
        vendorMatch: makeVendorMatch('exact_or_alias_match', []),
        poMatch: makePoMatch(outcome, [`Custom note: ${outcome}`]),
        rules: [],
        billedLines: [],
      });
      expect(withNote.decision).toBe(testCase.expectedDecision);
      expect(withNote.risk_score).toBe(testCase.expectedRiskScore);
      expect(withNote.decision_reasons).toEqual(
        testCase.expectedReasonWithNote ? [testCase.expectedReasonWithNote] : [],
      );
    },
  );

  it('preserves signal insertion order at equal tiers and sorts strictly by ascending tier', () => {
    // Both Tier 3 -> vendor signal precedes PO signal
    const equalTier = decideOutcome({
      vendorMatch: makeVendorMatch('lookalike', ['Lookalike detail']),
      poMatch: makePoMatch('closed', ['Closed detail']),
      rules: [],
      billedLines: [],
    });
    expect(equalTier.decision).toBe('Flag for review');
    expect(equalTier.decision_reasons.map((r) => r.signal_id)).toEqual([
      'vendor_lookalike',
      'po_closed',
    ]);

    // Vendor Tier 3 + PO Tier 2 -> PO Tier 2 sorts before Vendor Tier 3 and wins decision
    const higherPoTier = decideOutcome({
      vendorMatch: makeVendorMatch('unknown', ['Unknown vendor detail']),
      poMatch: makePoMatch('missing', ['PO missing detail']),
      rules: [],
      billedLines: [],
    });
    expect(higherPoTier.decision).toBe('Request info');
    expect(higherPoTier.risk_score).toBe(90);
    expect(higherPoTier.decision_reasons.map((r) => r.signal_id)).toEqual([
      'po_missing',
      'vendor_unknown',
    ]);
  });
});
