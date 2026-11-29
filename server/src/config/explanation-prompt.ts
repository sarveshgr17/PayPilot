import type {
  BilledLine,
  Decision,
  DecisionReason,
  NormalisedInvoice,
  PoMatchResult,
  RuleResult,
  VendorMatchResult,
} from '@paypilot/shared';

export interface StructuredExplanationContext {
  decision: Decision;
  risk_score: number;
  decision_reasons: ReadonlyArray<DecisionReason>;
  vendor_match: VendorMatchResult;
  po_match: PoMatchResult;
  normalised: Pick<
    NormalisedInvoice,
    | 'vendor_name'
    | 'vendor_tax_id'
    | 'invoice_number'
    | 'invoice_date'
    | 'invoice_date_iso'
    | 'invoice_date_ambiguous'
    | 'po_references_norm'
    | 'currency_iso'
    | 'subtotal_cents'
    | 'tax_cents'
    | 'total_cents'
    | 'notes'
  >;
  rules: ReadonlyArray<RuleResult>;
  billed_lines: ReadonlyArray<BilledLine>;
}

export const EXPLANATION_SYSTEM_INSTRUCTION = `You are writing an internal Accounts Payable audit note for an AP clerk reviewing a processed vendor invoice.
You receive ONLY deterministic pipeline stage and rule outputs—never the PDF.
You MUST faithfully explain the deterministic decision and risk score; never alter, override, or contradict them, and never invent validation checks not present in the provided JSON.`;

/**
 * Build a plain-text prompt containing strictly structured deterministic evidence
 * (never PDF bytes, file paths, or environment secrets).
 */
export function buildExplanationPrompt(
  ctx: StructuredExplanationContext,
): string {
  const payload = {
    decision: ctx.decision,
    risk_score: ctx.risk_score,
    decision_reasons: ctx.decision_reasons,
    vendor_match: {
      outcome: ctx.vendor_match.outcome,
      matched_vendor: ctx.vendor_match.matched_vendor
        ? {
            id: ctx.vendor_match.matched_vendor.id,
            name: ctx.vendor_match.matched_vendor.name,
            tax_id: ctx.vendor_match.matched_vendor.tax_id,
            status: ctx.vendor_match.matched_vendor.status,
          }
        : null,
      score: ctx.vendor_match.score,
      top_candidate: ctx.vendor_match.candidates[0] ?? null,
      notes: ctx.vendor_match.notes,
    },
    po_match: {
      outcome: ctx.po_match.outcome,
      po_id: ctx.po_match.po?.id ?? null,
      po_status: ctx.po_match.po?.status ?? null,
      po_valid_from: ctx.po_match.po?.valid_from ?? null,
      po_valid_until: ctx.po_match.po?.valid_until ?? null,
      po_total_cents: ctx.po_match.po?.total_cents ?? null,
      references: ctx.po_match.references,
      notes: ctx.po_match.notes,
    },
    invoice_summary: {
      invoice_number: ctx.normalised.invoice_number.value,
      invoice_date: ctx.normalised.invoice_date.value,
      invoice_date_iso: ctx.normalised.invoice_date_iso,
      invoice_date_ambiguous: ctx.normalised.invoice_date_ambiguous,
      currency_iso: ctx.normalised.currency_iso,
      total_cents: ctx.normalised.total_cents,
      po_references_norm: ctx.normalised.po_references_norm,
      notes: ctx.normalised.notes,
    },
    rules: ctx.rules.map((r) => ({
      id: r.id,
      status: r.status,
      severity: r.severity,
      detail: r.detail,
      evidence: r.evidence ?? null,
    })),
  };

  return `Write a concise 2-4 sentence plain-English AP clerk summary explaining this processed invoice run.

Requirements:
1. State what the deterministic outcome is (Decision: "${ctx.decision}", Risk Score: ${String(ctx.risk_score)}/100), why it occurred (citing exact rule IDs, signal IDs, and stage outcomes from the JSON), and the concrete next action for the AP clerk.
2. Surface ALL active secondary risk or fraud signals even if a higher-precedence outcome (such as "Request info") won.
3. If vendor_match.outcome is "lookalike" or "ambiguous", or if tax_id_match failed, explicitly advise verifying vendor identity/details directly with the registered vendor.
4. If Decision is "Request info", explicitly list every missing or ambiguous required field from required_fields evidence.
5. If cumulative_billing or amount_vs_po failed due to an overrun, cite the prior invoice run/numbers, PO total, billed-to-date, and overrun amount.
6. Return plain text only (no JSON wrapper or markdown headings). Never invent facts not in the payload below.

Structured evaluation data:
${JSON.stringify(payload, null, 2)}`;
}
