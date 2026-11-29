import type {
  BilledLine,
  NormalisedInvoice,
  PoMatchResult,
  RuleResult,
  SettingsMap,
  VendorMatchResult,
} from '@paypilot/shared';
import type { SqliteDb } from '../../db/connection.js';
import { getPurchaseOrderBillingLedger } from '../../db/purchase-orders.repo.js';
import { findDuplicateCandidates } from '../../db/runs.repo.js';
import { evaluateAllRules } from '../../rules/evaluate-rules.js';

export interface RulesStageResult {
  rules: RuleResult[];
  billedLines: BilledLine[];
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 6 (rules): execute all 12 independent deterministic rules reusing Phase 3 evaluateAllRules
 * with excludeRunId so the active run never double-counts itself in PO ledger or duplicate lookup.
 */
export function runRulesStage(
  db: SqliteDb,
  params: {
    runId: string;
    invoice: NormalisedInvoice;
    vendorMatch: VendorMatchResult;
    poMatch: PoMatchResult;
    settings: SettingsMap;
    asOf: string;
  },
): RulesStageResult {
  const duplicateCandidates = findDuplicateCandidates(db, params.runId);
  const poLedger =
    params.poMatch.outcome === 'found' && params.poMatch.po !== null
      ? getPurchaseOrderBillingLedger(db, params.poMatch.po.id, params.runId)
      : null;

  const evaluated = evaluateAllRules({
    invoice: params.invoice,
    vendorMatch: params.vendorMatch,
    poMatch: params.poMatch,
    poLedger,
    duplicateCandidates,
    settings: params.settings,
    asOf: params.asOf,
  });

  return {
    rules: evaluated.rules,
    billedLines: evaluated.billedLines,
    outputSnapshot: {
      rules: evaluated.rules,
      billed_lines: evaluated.billedLines,
    },
  };
}
