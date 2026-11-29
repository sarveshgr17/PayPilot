import type {
  NormalisedInvoice,
  PoMatchResult,
  RuleResult,
  RuleSeverity,
  RunRecord,
  SettingsMap,
  VendorMatchResult,
} from '@paypilot/shared';
import type { PoBillingLedger } from '../db/purchase-orders.repo.js';

export interface RuleEvaluationContext {
  invoice: NormalisedInvoice;
  vendorMatch: VendorMatchResult;
  poMatch: PoMatchResult;
  poLedger: PoBillingLedger | null;
  duplicateCandidates: ReadonlyArray<RunRecord>;
  settings: SettingsMap;
  asOf: string;
}

export function buildSkippedRule(
  id: string,
  name: string,
  detail: string,
  evidence: Record<string, unknown> = {},
): RuleResult {
  return {
    id,
    name,
    status: 'warn',
    severity: 'low',
    detail,
    evidence: { skipped: true, ...evidence },
  };
}

export function buildRuleResult(
  id: string,
  name: string,
  status: 'pass' | 'warn' | 'fail',
  severity: RuleSeverity,
  detail: string,
  evidence?: Record<string, unknown>,
): RuleResult {
  return {
    id,
    name,
    status,
    severity,
    detail,
    evidence,
  };
}
