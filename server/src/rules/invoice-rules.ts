import type { RuleResult } from '@paypilot/shared';
import { buildRuleResult, buildSkippedRule, type RuleEvaluationContext } from './types.js';

/**
 * Rule 1: required_fields
 * Validates presence (and unambiguity) of all 7 required fields and flags
 * low-confidence present fields as warnings (never fail by confidence alone).
 */
export function evalRequiredFields(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, settings } = ctx;
  const missing: string[] = [];

  if (!invoice.vendor_name.found || invoice.vendor_name_norm === null) {
    missing.push('vendor_name');
  }
  if (!invoice.vendor_tax_id.found || invoice.vendor_tax_id_norm === null) {
    missing.push('vendor_tax_id');
  }
  if (!invoice.invoice_number.found || invoice.invoice_number_norm === null) {
    missing.push('invoice_number');
  }
  if (
    !invoice.invoice_date.found ||
    invoice.invoice_date_ambiguous ||
    invoice.invoice_date_iso === null
  ) {
    missing.push(invoice.invoice_date_ambiguous ? 'invoice_date (ambiguous)' : 'invoice_date');
  }
  if (invoice.po_references_norm.length === 0) {
    missing.push('po_references');
  }
  if (!invoice.currency.found || invoice.currency_iso === null) {
    missing.push('currency');
  }
  if (!invoice.total.found || invoice.total_cents === null) {
    missing.push('total');
  }

  if (missing.length > 0) {
    return buildRuleResult(
      'required_fields',
      'Required Fields',
      'fail',
      'high',
      `Missing or ambiguous required fields: ${missing.join(', ')}`,
      {
        missing_fields: missing,
        invoice_date_ambiguous: invoice.invoice_date_ambiguous,
        notes: invoice.notes,
      },
    );
  }

  const threshold = settings.low_confidence_threshold;
  const lowConfidenceFields: Array<{ field: string; confidence: number }> = [];

  const checkedFields: ReadonlyArray<{ name: string; confidence: number }> = [
    { name: 'vendor_name', confidence: invoice.vendor_name.confidence },
    { name: 'vendor_tax_id', confidence: invoice.vendor_tax_id.confidence },
    { name: 'invoice_number', confidence: invoice.invoice_number.confidence },
    { name: 'invoice_date', confidence: invoice.invoice_date.confidence },
    { name: 'currency', confidence: invoice.currency.confidence },
    { name: 'total', confidence: invoice.total.confidence },
  ];

  for (const field of checkedFields) {
    if (field.confidence < threshold) {
      lowConfidenceFields.push({ field: field.name, confidence: field.confidence });
    }
  }

  if (lowConfidenceFields.length > 0) {
    return buildRuleResult(
      'required_fields',
      'Required Fields',
      'warn',
      'low',
      `All required fields present, but ${lowConfidenceFields.map((f) => f.field).join(', ')} below confidence threshold ${String(threshold)}`,
      {
        low_confidence_fields: lowConfidenceFields,
        threshold,
      },
    );
  }

  return buildRuleResult(
    'required_fields',
    'Required Fields',
    'pass',
    'low',
    'All 7 required fields are present and unambiguous',
    { threshold },
  );
}

/**
 * Rule 2: positive_amount
 */
export function evalPositiveAmount(ctx: RuleEvaluationContext): RuleResult {
  const { total_cents: totalCents } = ctx.invoice;

  if (totalCents === null) {
    return buildSkippedRule(
      'positive_amount',
      'Positive Invoice Total',
      'Total missing; handled by required_fields',
    );
  }

  if (totalCents <= 0) {
    return buildRuleResult(
      'positive_amount',
      'Positive Invoice Total',
      'fail',
      'critical',
      `Invoice total must be positive (received ${String(totalCents)} cents)`,
      { total_cents: totalCents },
    );
  }

  return buildRuleResult(
    'positive_amount',
    'Positive Invoice Total',
    'pass',
    'low',
    `Invoice total is positive (${String(totalCents)} cents)`,
    { total_cents: totalCents },
  );
}

/**
 * Rule 3: invoice_consistency
 */
export function evalInvoiceConsistency(ctx: RuleEvaluationContext): RuleResult {
  const findings = ctx.invoice.consistency_findings;

  if (findings.length === 0) {
    return buildRuleResult(
      'invoice_consistency',
      'Internal Document Consistency',
      'pass',
      'low',
      'No internal contradictions detected',
      { findings: [] },
    );
  }

  const verified = findings.filter((f) => f.verified);
  if (verified.length > 0) {
    return buildRuleResult(
      'invoice_consistency',
      'Internal Document Consistency',
      'fail',
      'high',
      verified.map((v) => v.detail).join('; '),
      {
        verified_contradictions: verified,
        all_findings: findings,
      },
    );
  }

  return buildRuleResult(
    'invoice_consistency',
    'Internal Document Consistency',
    'warn',
    'low',
    findings.map((f) => f.detail).join('; '),
    {
      unverified_findings: findings,
    },
  );
}

/**
 * Rule 4: line_items_sum
 * Per spec.md line 149 & Phase 3 clarification:
 * - Missing line items or subtotal_cents === null -> warn (cannot verify).
 * - Otherwise verify |sum(line_items.amount_cents) - subtotal_cents| <= tax_rounding_tolerance_cents.
 * - If no separate tax is stated and sum(line_items.amount_cents) matches total_cents within tolerance
 *   (with subtotal_cents present), pass with an embedded-tax note; otherwise fail.
 */
export function evalLineItemsSum(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, settings } = ctx;
  const tol = settings.tax_rounding_tolerance_cents;

  if (invoice.line_items.length === 0 || invoice.subtotal_cents === null) {
    if (invoice.total_cents === null) {
      return buildSkippedRule(
        'line_items_sum',
        'Line Items Sum',
        'Line items, subtotal, and total unavailable; handled by required_fields',
        {
          line_count: invoice.line_items.length,
          subtotal_cents: invoice.subtotal_cents,
          total_cents: invoice.total_cents,
        },
      );
    }

    return buildRuleResult(
      'line_items_sum',
      'Line Items Sum',
      'warn',
      'low',
      'Cannot verify line-items sum: missing line items or subtotal',
      {
        line_count: invoice.line_items.length,
        subtotal_cents: invoice.subtotal_cents,
      },
    );
  }

  const lineSumCents = invoice.line_items.reduce(
    (sum, item) => sum + item.amount_cents,
    0,
  );
  const diffSubtotal = Math.abs(lineSumCents - invoice.subtotal_cents);
  const matchesSubtotal = diffSubtotal <= tol;

  const embeddedTaxMatch =
    !invoice.tax_amount.found &&
    invoice.total_cents !== null &&
    Math.abs(lineSumCents - invoice.total_cents) <= tol;

  if (matchesSubtotal && embeddedTaxMatch) {
    return buildRuleResult(
      'line_items_sum',
      'Line Items Sum',
      'pass',
      'low',
      'Line items sum matches subtotal and total (tax embedded or not separately stated)',
      {
        line_sum_cents: lineSumCents,
        subtotal_cents: invoice.subtotal_cents,
        total_cents: invoice.total_cents,
        tolerance_cents: tol,
        embedded_tax: true,
      },
    );
  }

  if (matchesSubtotal) {
    return buildRuleResult(
      'line_items_sum',
      'Line Items Sum',
      'pass',
      'low',
      'Line items sum matches subtotal within tolerance',
      {
        line_sum_cents: lineSumCents,
        subtotal_cents: invoice.subtotal_cents,
        tolerance_cents: tol,
      },
    );
  }

  if (embeddedTaxMatch) {
    return buildRuleResult(
      'line_items_sum',
      'Line Items Sum',
      'pass',
      'low',
      'Line items sum matches total with no separate tax stated (tax embedded in line prices)',
      {
        line_sum_cents: lineSumCents,
        subtotal_cents: invoice.subtotal_cents,
        total_cents: invoice.total_cents,
        tolerance_cents: tol,
        embedded_tax: true,
      },
    );
  }

  return buildRuleResult(
    'line_items_sum',
    'Line Items Sum',
    'fail',
    'high',
    `Line items sum (${String(lineSumCents)} cents) differs from subtotal (${String(invoice.subtotal_cents)} cents) by ${String(diffSubtotal)} cents`,
    {
      line_sum_cents: lineSumCents,
      subtotal_cents: invoice.subtotal_cents,
      total_cents: invoice.total_cents,
      difference_cents: diffSubtotal,
      tolerance_cents: tol,
    },
  );
}

/**
 * Rule 5: tax_arithmetic
 */
export function evalTaxArithmetic(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, settings } = ctx;
  const tol = settings.tax_rounding_tolerance_cents;

  if (invoice.total_cents === null) {
    return buildSkippedRule(
      'tax_arithmetic',
      'Tax Arithmetic',
      'Total missing; handled by required_fields',
    );
  }

  if (invoice.subtotal_cents === null) {
    return buildRuleResult(
      'tax_arithmetic',
      'Tax Arithmetic',
      'warn',
      'low',
      'Subtotal unavailable; tax arithmetic cannot be verified',
      {
        subtotal_cents: null,
        tax_cents: invoice.tax_cents,
        total_cents: invoice.total_cents,
      },
    );
  }

  if (invoice.tax_amount.found && invoice.tax_cents !== null) {
    const expectedTotal = invoice.subtotal_cents + invoice.tax_cents;
    const diff = Math.abs(expectedTotal - invoice.total_cents);

    if (diff <= tol) {
      return buildRuleResult(
        'tax_arithmetic',
        'Tax Arithmetic',
        'pass',
        'low',
        'Subtotal + tax matches total within tolerance',
        {
          subtotal_cents: invoice.subtotal_cents,
          tax_cents: invoice.tax_cents,
          total_cents: invoice.total_cents,
          difference_cents: diff,
          tolerance_cents: tol,
        },
      );
    }

    return buildRuleResult(
      'tax_arithmetic',
      'Tax Arithmetic',
      'fail',
      'high',
      `Subtotal (${String(invoice.subtotal_cents)}) + tax (${String(invoice.tax_cents)}) = ${String(expectedTotal)} does not match total (${String(invoice.total_cents)})`,
      {
        subtotal_cents: invoice.subtotal_cents,
        tax_cents: invoice.tax_cents,
        total_cents: invoice.total_cents,
        difference_cents: diff,
        tolerance_cents: tol,
      },
    );
  }

  // Tax absent: never calculate using a null tax amount
  const subtotalDiff = Math.abs(invoice.subtotal_cents - invoice.total_cents);
  if (subtotalDiff <= tol) {
    return buildRuleResult(
      'tax_arithmetic',
      'Tax Arithmetic',
      'pass',
      'low',
      'Tax not separately stated or may be embedded; subtotal matches total within tolerance',
      {
        subtotal_cents: invoice.subtotal_cents,
        tax_cents: null,
        total_cents: invoice.total_cents,
        difference_cents: subtotalDiff,
        tolerance_cents: tol,
      },
    );
  }

  return buildRuleResult(
    'tax_arithmetic',
    'Tax Arithmetic',
    'warn',
    'medium',
    'Tax amount unavailable; arithmetic cannot be verified because subtotal differs from total',
    {
      subtotal_cents: invoice.subtotal_cents,
      tax_cents: null,
      total_cents: invoice.total_cents,
      difference_cents: subtotalDiff,
    },
  );
}
