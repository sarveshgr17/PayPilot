import type {
  NormalisedInvoice,
  PoMatchResult,
  RuleResult,
  VendorMatchResult,
} from '@paypilot/shared';
import type { AppEnv } from '../../config/env.js';
import type { DecisionOutcome } from '../../rules/decision.js';
import type { GeminiRetryDelayOptions, GeminiTextClient } from '../../services/gemini-client.js';
import {
  generateRunExplanation,
  type ExplanationGenerationResult,
} from '../../services/gemini-explanation.js';

export interface ExplanationStageResult {
  result: ExplanationGenerationResult;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 8 (explanation): generate plain-English clerk note from structured outputs only,
 * falling back to deterministic template text when Gemini is unavailable.
 */
export async function runExplanationStage(params: {
  normalised: NormalisedInvoice;
  vendorMatch: VendorMatchResult;
  poMatch: PoMatchResult;
  rules: ReadonlyArray<RuleResult>;
  outcome: DecisionOutcome;
  env: Pick<AppEnv, 'geminiApiKey' | 'geminiModel' | 'geminiFallbackModel'>;
  geminiClient?: GeminiTextClient;
  timeoutMs?: number;
  geminiRetry?: GeminiRetryDelayOptions;
}): Promise<ExplanationStageResult> {
  const result = await generateRunExplanation(
    {
      decision: params.outcome.decision,
      risk_score: params.outcome.risk_score,
      decision_reasons: params.outcome.decision_reasons,
      vendor_match: params.vendorMatch,
      po_match: params.poMatch,
      normalised: {
        vendor_name: params.normalised.vendor_name,
        vendor_tax_id: params.normalised.vendor_tax_id,
        invoice_number: params.normalised.invoice_number,
        invoice_date: params.normalised.invoice_date,
        invoice_date_iso: params.normalised.invoice_date_iso,
        invoice_date_ambiguous: params.normalised.invoice_date_ambiguous,
        po_references_norm: params.normalised.po_references_norm,
        currency_iso: params.normalised.currency_iso,
        subtotal_cents: params.normalised.subtotal_cents,
        tax_cents: params.normalised.tax_cents,
        total_cents: params.normalised.total_cents,
        notes: params.normalised.notes,
      },
      rules: params.rules,
      billed_lines: params.outcome.billed_lines,
    },
    params.env,
    {
      geminiClient: params.geminiClient,
      timeoutMs: params.timeoutMs,
      retry: params.geminiRetry,
    },
  );

  return {
    result,
    outputSnapshot: {
      explanation: result.explanation,
      source: result.source,
      model: result.model,
      fallback_reason: result.fallbackReason,
    },
  };
}
