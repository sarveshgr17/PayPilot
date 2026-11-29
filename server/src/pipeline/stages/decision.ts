import type {
  BilledLine,
  NormalisedInvoice,
  PoMatchResult,
  RuleResult,
  VendorMatchResult,
} from '@paypilot/shared';
import type { SqliteDb } from '../../db/connection.js';
import { updateRun } from '../../db/runs.repo.js';
import { decideOutcome, type DecisionOutcome } from '../../rules/decision.js';

export interface DecisionStageResult {
  outcome: DecisionOutcome;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 7 (decision): apply Phase 3 decision table & risk score and persist run outcome + billed_lines.
 */
export function runDecisionStage(
  db: SqliteDb,
  params: {
    runId: string;
    normalised: NormalisedInvoice;
    vendorMatch: VendorMatchResult;
    poMatch: PoMatchResult;
    rules: ReadonlyArray<RuleResult>;
    billedLines: ReadonlyArray<BilledLine>;
  },
): DecisionStageResult {
  const outcome = decideOutcome({
    vendorMatch: params.vendorMatch,
    poMatch: params.poMatch,
    rules: params.rules,
    billedLines: params.billedLines,
  });

  updateRun(db, params.runId, {
    vendor_id: params.vendorMatch.matched_vendor?.id ?? null,
    vendor_name_norm: params.normalised.vendor_name_norm,
    po_id: params.poMatch.po?.id ?? null,
    invoice_number_norm: params.normalised.invoice_number_norm,
    invoice_date: params.normalised.invoice_date_iso,
    invoice_total_cents: params.normalised.total_cents,
    decision: outcome.decision,
    risk_score: outcome.risk_score,
    decision_reasons: outcome.decision_reasons,
    billed_lines: outcome.billed_lines,
  });

  return {
    outcome,
    outputSnapshot: {
      decision: outcome.decision,
      risk_score: outcome.risk_score,
      decision_reasons: outcome.decision_reasons,
      billed_lines: outcome.billed_lines,
    },
  };
}
