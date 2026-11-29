import type { RuleResult } from '@paypilot/shared';
import { levenshteinDistance } from '../services/vendor-similarity.js';
import { buildRuleResult, buildSkippedRule, type RuleEvaluationContext } from './types.js';

/**
 * Rule 6: tax_id_match
 */
export function evalTaxIdMatch(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, vendorMatch, settings } = ctx;

  if (!invoice.vendor_tax_id.found || invoice.vendor_tax_id_norm === null) {
    return buildSkippedRule(
      'tax_id_match',
      'Vendor Tax ID Match',
      'Invoice tax ID missing; handled by required_fields',
    );
  }

  const matchedVendor = vendorMatch.matched_vendor;
  if (!matchedVendor) {
    return buildSkippedRule(
      'tax_id_match',
      'Vendor Tax ID Match',
      'Vendor unmatched; tax ID could not be verified',
      { vendor_outcome: vendorMatch.outcome },
    );
  }

  if (matchedVendor.tax_id === null) {
    return buildRuleResult(
      'tax_id_match',
      'Vendor Tax ID Match',
      'fail',
      'high',
      `Supplied tax ID (${invoice.vendor_tax_id_norm}) cannot be verified against vendor record ${matchedVendor.id} (no stored tax ID)`,
      {
        invoice_tax_id_norm: invoice.vendor_tax_id_norm,
        vendor_id: matchedVendor.id,
        vendor_tax_id: null,
      },
    );
  }

  const distance = levenshteinDistance(
    invoice.vendor_tax_id_norm,
    matchedVendor.tax_id,
  );

  if (distance === 0) {
    return buildRuleResult(
      'tax_id_match',
      'Vendor Tax ID Match',
      'pass',
      'low',
      'Invoice tax ID matches registered vendor tax ID exactly',
      {
        invoice_tax_id_norm: invoice.vendor_tax_id_norm,
        vendor_tax_id: matchedVendor.tax_id,
        edit_distance: 0,
      },
    );
  }

  if (distance <= settings.tax_id_warn_distance) {
    return buildRuleResult(
      'tax_id_match',
      'Vendor Tax ID Match',
      'warn',
      'medium',
      `Possible tax ID OCR misread (edit distance ${String(distance)} <= ${String(settings.tax_id_warn_distance)})`,
      {
        invoice_tax_id_norm: invoice.vendor_tax_id_norm,
        vendor_tax_id: matchedVendor.tax_id,
        edit_distance: distance,
        warn_distance: settings.tax_id_warn_distance,
      },
    );
  }

  return buildRuleResult(
    'tax_id_match',
    'Vendor Tax ID Match',
    'fail',
    'critical',
    `Tax ID mismatch against ${matchedVendor.name} (edit distance ${String(distance)})`,
    {
      invoice_tax_id_norm: invoice.vendor_tax_id_norm,
      vendor_tax_id: matchedVendor.tax_id,
      edit_distance: distance,
      warn_distance: settings.tax_id_warn_distance,
    },
  );
}

/**
 * Rule 7: amount_vs_po
 */
export function evalAmountVsPo(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, poMatch, settings } = ctx;
  const totalCents = invoice.total_cents;

  if (
    poMatch.outcome !== 'found' ||
    poMatch.po === null ||
    totalCents === null ||
    totalCents <= 0
  ) {
    return buildSkippedRule(
      'amount_vs_po',
      'Invoice Amount vs PO',
      'Skipped; no usable PO or valid positive total',
      { po_outcome: poMatch.outcome },
    );
  }

  const po = poMatch.po;
  const capCents =
    po.total_cents + Math.round((po.total_cents * settings.tolerance_bps) / 10_000);

  if (totalCents <= po.total_cents) {
    return buildRuleResult(
      'amount_vs_po',
      'Invoice Amount vs PO',
      'pass',
      'low',
      `Invoice total (${String(totalCents)} cents) is within PO total (${String(po.total_cents)} cents)`,
      {
        invoice_total_cents: totalCents,
        po_total_cents: po.total_cents,
        po_cap_cents: capCents,
        tolerance_bps: settings.tolerance_bps,
      },
    );
  }

  if (totalCents <= capCents) {
    return buildRuleResult(
      'amount_vs_po',
      'Invoice Amount vs PO',
      'warn',
      'medium',
      `Invoice total (${String(totalCents)} cents) exceeds PO (${String(po.total_cents)} cents) but is within ${String(settings.tolerance_bps)} bps cap (${String(capCents)} cents)`,
      {
        invoice_total_cents: totalCents,
        po_total_cents: po.total_cents,
        po_cap_cents: capCents,
        overage_cents: totalCents - po.total_cents,
        tolerance_bps: settings.tolerance_bps,
      },
    );
  }

  return buildRuleResult(
    'amount_vs_po',
    'Invoice Amount vs PO',
    'fail',
    'high',
    `Invoice total (${String(totalCents)} cents) exceeds PO cap (${String(capCents)} cents)`,
    {
      invoice_total_cents: totalCents,
      po_total_cents: po.total_cents,
      po_cap_cents: capCents,
      overage_cents: totalCents - po.total_cents,
      tolerance_bps: settings.tolerance_bps,
    },
  );
}

/**
 * Rule 9: cumulative_billing
 */
export function evalCumulativeBilling(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, poMatch, poLedger, settings } = ctx;
  const totalCents = invoice.total_cents;

  if (poMatch.outcome !== 'found' || poMatch.po === null || totalCents === null) {
    return buildSkippedRule(
      'cumulative_billing',
      'Cumulative PO Billing',
      'Skipped; no usable PO or invoice total missing',
      { po_outcome: poMatch.outcome },
    );
  }

  const po = poMatch.po;
  const priorEntries = poLedger?.entries ?? [];
  const priorBilledCents = poLedger?.billed_total_cents ?? 0;
  const projectedCents = priorBilledCents + totalCents;
  const capCents =
    po.total_cents + Math.round((po.total_cents * settings.tolerance_bps) / 10_000);
  const remainingAfterCents = po.total_cents - projectedCents;

  const evidence = {
    po_id: po.id,
    po_total_cents: po.total_cents,
    po_cap_cents: capCents,
    prior_billed_cents: priorBilledCents,
    current_invoice_cents: totalCents,
    projected_billed_cents: projectedCents,
    remaining_balance_cents: remainingAfterCents,
    prior_ledger: priorEntries,
  };

  if (projectedCents <= po.total_cents) {
    return buildRuleResult(
      'cumulative_billing',
      'Cumulative PO Billing',
      'pass',
      'low',
      `Cumulative billing (${String(projectedCents)} cents) is within PO total (${String(po.total_cents)} cents); remaining balance ${String(remainingAfterCents)} cents`,
      evidence,
    );
  }

  if (projectedCents <= capCents) {
    return buildRuleResult(
      'cumulative_billing',
      'Cumulative PO Billing',
      'warn',
      'medium',
      `Cumulative billing (${String(projectedCents)} cents) exceeds PO total (${String(po.total_cents)} cents) within tolerance cap (${String(capCents)} cents)`,
      evidence,
    );
  }

  return buildRuleResult(
    'cumulative_billing',
    'Cumulative PO Billing',
    'fail',
    'high',
    `Cumulative billing (${String(projectedCents)} cents) exceeds PO cap (${String(capCents)} cents) with prior billed ${String(priorBilledCents)} cents`,
    evidence,
  );
}

/**
 * Rule 10: date_validity
 * Validates against asOf and against any unambiguously retrieved PO record
 * (including closed, expired, or belongs_to_other_vendor).
 */
export function evalDateValidity(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, poMatch, asOf } = ctx;
  const invoiceDateIso = invoice.invoice_date_iso;

  if (invoiceDateIso === null || invoice.invoice_date_ambiguous) {
    return buildSkippedRule(
      'date_validity',
      'Invoice Date Validity',
      'Invoice date missing or ambiguous; handled by required_fields',
      { invoice_date_ambiguous: invoice.invoice_date_ambiguous },
    );
  }

  if (invoiceDateIso > asOf) {
    return buildRuleResult(
      'date_validity',
      'Invoice Date Validity',
      'fail',
      'high',
      `Invoice date ${invoiceDateIso} is in the future relative to ${asOf}`,
      { invoice_date_iso: invoiceDateIso, as_of: asOf },
    );
  }

  if (poMatch.po !== null) {
    const po = poMatch.po;
    if (invoiceDateIso < po.valid_from || invoiceDateIso > po.valid_until) {
      return buildRuleResult(
        'date_validity',
        'Invoice Date Validity',
        'fail',
        'high',
        `Invoice date ${invoiceDateIso} falls outside PO ${po.id} validity window (${po.valid_from}..${po.valid_until})`,
        {
          invoice_date_iso: invoiceDateIso,
          po_id: po.id,
          valid_from: po.valid_from,
          valid_until: po.valid_until,
          as_of: asOf,
        },
      );
    }

    return buildRuleResult(
      'date_validity',
      'Invoice Date Validity',
      'pass',
      'low',
      `Invoice date ${invoiceDateIso} is not in the future and falls within PO ${po.id} validity window`,
      {
        invoice_date_iso: invoiceDateIso,
        po_id: po.id,
        valid_from: po.valid_from,
        valid_until: po.valid_until,
        as_of: asOf,
      },
    );
  }

  return buildSkippedRule(
    'date_validity',
    'Invoice Date Validity',
    `Invoice date ${invoiceDateIso} is not in the future, but no resolved PO exists to verify validity window`,
    { invoice_date_iso: invoiceDateIso, po_outcome: poMatch.outcome, as_of: asOf },
  );
}

/**
 * Rule 12: currency_match
 * Validates USD requirement and checks PO currency whenever one unambiguous PO
 * record has been retrieved.
 */
export function evalCurrencyMatch(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, poMatch } = ctx;
  const currencyIso = invoice.currency_iso;

  if (currencyIso === null) {
    return buildSkippedRule(
      'currency_match',
      'Currency Match',
      'Currency missing; handled by required_fields',
    );
  }

  if (currencyIso !== 'USD') {
    return buildRuleResult(
      'currency_match',
      'Currency Match',
      'fail',
      'high',
      `Unsupported non-USD currency (${currencyIso}); V1 requires USD`,
      {
        currency_iso: currencyIso,
        po_currency: poMatch.po?.currency ?? null,
      },
    );
  }

  if (poMatch.po !== null && currencyIso !== poMatch.po.currency) {
    return buildRuleResult(
      'currency_match',
      'Currency Match',
      'fail',
      'high',
      `Invoice currency (${currencyIso}) does not match PO ${poMatch.po.id} currency (${poMatch.po.currency})`,
      {
        currency_iso: currencyIso,
        po_id: poMatch.po.id,
        po_currency: poMatch.po.currency,
      },
    );
  }

  return buildRuleResult(
    'currency_match',
    'Currency Match',
    'pass',
    'low',
    poMatch.po
      ? `Currency USD matches PO ${poMatch.po.id}`
      : 'Currency is USD',
    {
      currency_iso: currencyIso,
      po_currency: poMatch.po?.currency ?? null,
    },
  );
}
