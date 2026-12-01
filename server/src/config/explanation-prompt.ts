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

export interface BusinessFinding {
  what_was_found: string;
  why_it_matters: string;
}

export interface MissingFieldDetail {
  field: string;
  why_needed: string;
}

export interface BusinessExplanationFacts {
  decision: Decision;
  outcome_label: 'Approved' | 'Flagged for review' | 'Rejected' | 'Needs more information';
  vendor_name: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  invoice_total: string | null;
  po_number: string | null;
  po_total: string | null;
  positive_findings: string[];
  missing_details: MissingFieldDetail[];
  findings: BusinessFinding[];
  minor_notes: string[];
  next_step: string;
}

const REQUIRED_FIELD_INFO: Readonly<Record<string, MissingFieldDetail>> = {
  vendor_name: {
    field: 'vendor name',
    why_needed: 'confirm who sent the invoice and match it to an approved supplier',
  },
  vendor_tax_id: {
    field: 'vendor tax ID',
    why_needed: 'verify the supplier’s tax registration before issuing payment',
  },
  invoice_number: {
    field: 'invoice number',
    why_needed: 'maintain accurate payment records and detect duplicate submissions',
  },
  invoice_date: {
    field: 'invoice date',
    why_needed: 'confirm billing timing and ensure it falls within authorized order dates',
  },
  'invoice_date (ambiguous)': {
    field: 'clear invoice date',
    why_needed: 'confirm the exact billing date without misreading day and month',
  },
  po_references: {
    field: 'purchase order number',
    why_needed: 'confirm the purchase was authorized and track remaining order budget',
  },
  currency: {
    field: 'currency',
    why_needed: 'confirm the exact currency to pay and verify it matches the order',
  },
  total: {
    field: 'invoice total',
    why_needed: 'know the exact amount requested before approving payment',
  },
};

const OUTCOME_LABELS: Readonly<
  Record<Decision, BusinessExplanationFacts['outcome_label']>
> = {
  Approve: 'Approved',
  'Flag for review': 'Flagged for review',
  Reject: 'Rejected',
  'Request info': 'Needs more information',
};

export function formatCurrencyAmount(cents: number, currency = 'USD'): string {
  const dollars = cents / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(dollars);
  } catch {
    const sign = dollars < 0 ? '-' : '';
    return `${sign}$${Math.abs(dollars).toFixed(2)}`;
  }
}

function formatUnitPriceE4Amount(unitPriceE4: number, currency = 'USD'): string {
  const dollars = unitPriceE4 / 10_000;
  const hasSubCent = unitPriceE4 % 100 !== 0;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: hasSubCent ? 4 : 2,
    }).format(dollars);
  } catch {
    return `$${dollars.toFixed(hasSubCent ? 4 : 2)}`;
  }
}

export function joinEnglishList(items: ReadonlyArray<string>): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0] ?? ''} and ${items[1] ?? ''}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1] ?? ''}`;
}

function asNonEmptyString(val: unknown): string | null {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function resolveCurrencyCode(ctx: StructuredExplanationContext): string {
  return ctx.normalised.currency_iso ?? ctx.po_match.po?.currency ?? 'USD';
}

function resolveVendorDisplayName(ctx: StructuredExplanationContext): string | null {
  return (
    asNonEmptyString(ctx.vendor_match.matched_vendor?.name) ??
    asNonEmptyString(ctx.normalised.vendor_name.value)
  );
}

function resolvePoDisplayReference(ctx: StructuredExplanationContext): string | null {
  return (
    asNonEmptyString(ctx.po_match.po?.id) ??
    asNonEmptyString(ctx.po_match.references[0]) ??
    asNonEmptyString(ctx.normalised.po_references_norm[0])
  );
}

function collectMissingDetails(ctx: StructuredExplanationContext): MissingFieldDetail[] {
  const missing: MissingFieldDetail[] = [];
  const seen = new Set<string>();
  const addDetail = (detail: MissingFieldDetail): void => {
    if (!seen.has(detail.field)) {
      seen.add(detail.field);
      missing.push(detail);
    }
  };

  const reqFieldsRule = ctx.rules.find((r) => r.id === 'required_fields');
  if (reqFieldsRule?.status === 'fail' && Array.isArray(reqFieldsRule.evidence?.missing_fields)) {
    for (const rawField of reqFieldsRule.evidence.missing_fields) {
      if (typeof rawField === 'string') {
        const mapped = REQUIRED_FIELD_INFO[rawField];
        if (mapped) {
          addDetail(mapped);
        } else {
          addDetail({
            field: rawField.replaceAll('_', ' '),
            why_needed: 'complete invoice verification accurately',
          });
        }
      }
    }
  }

  if (ctx.po_match.outcome === 'missing') {
    const poInfo = REQUIRED_FIELD_INFO.po_references;
    if (poInfo) {
      addDetail(poInfo);
    }
  }

  return missing;
}

function pushLineItemFindings(
  ctx: StructuredExplanationContext,
  poRef: string | null,
  currency: string,
  target: BusinessFinding[],
): void {
  const lineRule = ctx.rules.find((r) => r.id === 'line_items_vs_po');
  if (!lineRule || lineRule.status !== 'fail') return;

  const poLabel = poRef ? `purchase order ${poRef}` : 'the purchase order';
  const evidence = lineRule.evidence ?? {};
  const matches = Array.isArray(evidence.line_matches)
    ? (evidence.line_matches as Array<Record<string, unknown>>)
    : [];
  const qtyChecks = Array.isArray(evidence.quantity_checks)
    ? (evidence.quantity_checks as Array<Record<string, unknown>>)
    : [];

  const lineFindings: BusinessFinding[] = [];
  for (const m of matches) {
    const desc = asNonEmptyString(m.description) ?? 'an invoice item';
    if (m.matched_po_line === null) {
      const errText = asNonEmptyString(m.error) ?? '';
      lineFindings.push({
        what_was_found: errText.toLowerCase().includes('ambiguous')
          ? `The line item "${desc}" could match more than one line on ${poLabel}.`
          : `The line item "${desc}" could not be matched to any item authorized on ${poLabel}.`,
        why_it_matters: 'Paying for items not clearly covered by the order risks paying for unapproved goods or services.',
      });
      continue;
    }

    const invUnit = typeof m.unit_price_e4 === 'number' ? m.unit_price_e4 : null;
    const poUnit = typeof m.po_unit_price_e4 === 'number' ? m.po_unit_price_e4 : null;
    const unitCap = typeof m.unit_price_cap_e4 === 'number' ? m.unit_price_cap_e4 : null;
    if (invUnit === null) {
      lineFindings.push({
        what_was_found: `The line item "${desc}" is missing a unit price.`,
        why_it_matters: 'Without a unit price, we cannot confirm the vendor charged the agreed per-unit rate.',
      });
    } else if (unitCap !== null && invUnit > unitCap && poUnit !== null) {
      lineFindings.push({
        what_was_found: `The unit price for "${desc}" is ${formatUnitPriceE4Amount(invUnit, currency)}, compared with ${formatUnitPriceE4Amount(poUnit, currency)} agreed on ${poLabel}.`,
        why_it_matters: 'Billing above the contracted unit price increases your costs unless a price change was approved.',
      });
    }

    if (m.quantity_note === 'Invalid non-positive quantity') {
      lineFindings.push({
        what_was_found: `The quantity listed for "${desc}" is not a valid positive number.`,
        why_it_matters: 'A clear positive quantity is needed to confirm what was delivered before paying.',
      });
    }
  }

  for (const qc of qtyChecks) {
    const invQty = typeof qc.invoice_aggregated_quantity === 'number' ? qc.invoice_aggregated_quantity : null;
    const remQty = typeof qc.remaining_quantity === 'number' ? qc.remaining_quantity : null;
    const lineNum = typeof qc.po_line_number === 'number' ? qc.po_line_number : null;
    if (invQty !== null && remQty !== null && invQty > remQty) {
      const poLineDesc =
        lineNum !== null
          ? ctx.po_match.po?.line_items.find((l) => l.line_number === lineNum)?.description
          : undefined;
      const itemLabel = poLineDesc ? `"${poLineDesc}"` : `line ${String(lineNum ?? '')}`;
      lineFindings.push({
        what_was_found: `The invoice bills for ${String(invQty)} units of ${itemLabel}, while only ${String(remQty)} units remain open on ${poLabel}.`,
        why_it_matters: 'Paying this would mean paying for more units than the business originally ordered.',
      });
    }
  }

  if (lineFindings.length === 0) {
    target.push({
      what_was_found: `One or more line items on the invoice do not match the items authorized on ${poLabel}.`,
      why_it_matters: 'Unmatched line items need confirmation before paying so only approved goods or services are paid.',
    });
  } else {
    target.push(...lineFindings.slice(0, 2));
  }
}

function buildPriorInvoiceSummaryText(
  priorLedger: unknown,
  currency: string,
): string | null {
  if (!Array.isArray(priorLedger) || priorLedger.length === 0) {
    return null;
  }
  const items = priorLedger
    .slice(0, 3)
    .map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null;
      const row = entry as { invoice_number_norm?: unknown; amount_cents?: unknown };
      const invNum = asNonEmptyString(row.invoice_number_norm) ?? 'a prior invoice';
      const amt =
        typeof row.amount_cents === 'number'
          ? ` for ${formatCurrencyAmount(row.amount_cents, currency)}`
          : '';
      return `${invNum}${amt}`;
    })
    .filter((item): item is string => item !== null);

  if (items.length === 0) return null;
  const suffix = priorLedger.length > 3 ? ` and ${String(priorLedger.length - 3)} more` : '';
  return `${joinEnglishList(items)}${suffix}`;
}

function deriveNextStep(params: {
  ctx: StructuredExplanationContext;
  missingDetails: ReadonlyArray<MissingFieldDetail>;
  hasVendorVerificationIssue: boolean;
  hasPoOrAmountIssue: boolean;
  hasTaxIdIssue: boolean;
  hasMathIssue: boolean;
}): string {
  const {
    ctx,
    missingDetails,
    hasVendorVerificationIssue,
    hasPoOrAmountIssue,
    hasTaxIdIssue,
    hasMathIssue,
  } = params;
  const vendorName = resolveVendorDisplayName(ctx);
  const poRef = resolvePoDisplayReference(ctx);

  switch (ctx.decision) {
    case 'Approve': {
      const hasToleranceNote = ctx.rules.some(
        (r) =>
          (r.id === 'amount_vs_po' || r.id === 'cumulative_billing') && r.status === 'warn',
      );
      return hasToleranceNote
        ? 'You can proceed with scheduling payment through your normal payment process while noting the minor difference against the purchase order. Approval for processing does not mean payment has already been sent.'
        : 'You can go ahead and schedule this invoice through your normal payment process. Please note that approving the invoice for processing does not mean payment has already been sent.';
    }

    case 'Reject': {
      if (ctx.vendor_match.outcome === 'blocked') {
        return `Do not pay this invoice. If you believe ${vendorName ?? 'this supplier'} should be active again, check with your procurement or management team to review the vendor status separately before having the vendor resubmit.`;
      }
      if (ctx.rules.some((r) => r.id === 'duplicate_detection' && r.status === 'fail')) {
        return `Do not pay this invoice. Check your payment records to confirm the earlier submission${ctx.normalised.invoice_number.value ? ` for ${ctx.normalised.invoice_number.value}` : ''} was handled, and let ${vendorName ?? 'the vendor'} know this appears to be a duplicate.`;
      }
      return `Do not pay this invoice. Contact ${vendorName ?? 'the vendor'} to clarify whether this was meant to be a credit memo or ask them to send a corrected invoice if payment is owed.`;
    }

    case 'Request info': {
      const missingPhrase =
        missingDetails.length === 1
          ? `showing a clearly labelled ${missingDetails[0]?.field ?? 'detail'}`
          : 'with those missing or unclear details filled in';
      const actions = [
        `Hold payment and ask ${vendorName ?? 'the vendor'} to send a corrected invoice ${missingPhrase}.`,
      ];
      if (hasVendorVerificationIssue) {
        actions.push(
          'At the same time, verify the vendor’s identity, tax ID, and payment details using trusted contact information already on file.',
        );
      } else if (hasPoOrAmountIssue) {
        actions.push(
          `Also confirm with the buyer whether any extra charges above ${poRef ? `purchase order ${poRef}` : 'the purchase order'} were authorized.`,
        );
      }
      return actions.join(' ');
    }

    case 'Flag for review': {
      const actions: string[] = [];
      if (hasVendorVerificationIssue || hasTaxIdIssue) {
        actions.push(
          `Verify the vendor’s identity${hasTaxIdIssue ? ' and confirm the correct tax ID' : ''} and bank details using a trusted contact method already on file before approving.`,
        );
      }
      if (hasPoOrAmountIssue) {
        actions.push(
          `Check ${poRef ? `purchase order ${poRef}` : 'the original purchase order'} with the buyer to confirm whether the higher charges or quantities were authorized, or ask ${vendorName ?? 'the vendor'} for supporting documentation or a revised invoice.`,
        );
      }
      if (ctx.rules.some((r) => r.id === 'duplicate_detection' && r.status === 'warn')) {
        actions.push(
          'Check recent payment and invoice history to confirm this bill has not already been paid.',
        );
      }
      if (hasMathIssue) {
        actions.push(
          `Compare the line items, tax, and invoice total carefully and request a corrected invoice from ${vendorName ?? 'the vendor'} if the math is off.`,
        );
      }
      if (ctx.po_match.outcome !== 'found') {
        actions.push(
          `Confirm the purchase order number and order status with the buyer or ${vendorName ?? 'the vendor'} before processing payment.`,
        );
      }
      if (actions.length === 0) {
        return 'Hold payment and review the highlighted details with the buyer or vendor before approving.';
      }
      return `Hold payment for now. ${actions.slice(0, 2).join(' ')}`;
    }
  }
}

/**
 * Translate deterministic pipeline stage and rule outputs into plain-English
 * Accounts Payable facts with zero rule IDs, signal IDs, risk scores, or raw cents.
 */
export function buildBusinessExplanationFacts(
  ctx: StructuredExplanationContext,
): BusinessExplanationFacts {
  const currency = resolveCurrencyCode(ctx);
  const vendorName = resolveVendorDisplayName(ctx);
  const invoiceNumber = asNonEmptyString(ctx.normalised.invoice_number.value);
  const invoiceDate =
    asNonEmptyString(ctx.normalised.invoice_date_iso) ??
    asNonEmptyString(ctx.normalised.invoice_date.value);
  const invoiceTotal =
    ctx.normalised.total_cents !== null
      ? formatCurrencyAmount(ctx.normalised.total_cents, currency)
      : null;
  const poRef = resolvePoDisplayReference(ctx);
  const poTotal =
    ctx.po_match.po !== null
      ? formatCurrencyAmount(ctx.po_match.po.total_cents, ctx.po_match.po.currency)
      : null;

  const missingDetails = collectMissingDetails(ctx);
  const positiveFindings: string[] = [];
  const findings: BusinessFinding[] = [];
  const minorNotes: string[] = [];

  if (ctx.decision === 'Approve') {
    if (vendorName) {
      positiveFindings.push(`${vendorName} is recognized as an approved supplier.`);
    }
    if (ctx.po_match.outcome === 'found' && poRef) {
      positiveFindings.push(
        `The invoice matches open purchase order ${poRef}${poTotal ? ` (authorized for ${poTotal})` : ''}.`,
      );
    }
    if (invoiceTotal && ctx.po_match.po !== null && ctx.normalised.total_cents !== null) {
      if (ctx.normalised.total_cents <= ctx.po_match.po.total_cents) {
        positiveFindings.push(
          `The billed amount (${invoiceTotal}) is within the authorized purchase order amount.`,
        );
      }
    }
  }

  // 1. Rejection reasons
  if (ctx.vendor_match.outcome === 'blocked') {
    findings.push({
      what_was_found: `${vendorName ?? 'This vendor'} is marked as a blocked supplier in your vendor directory.`,
      why_it_matters: 'Blocked vendors are restricted from receiving company funds for compliance, dispute, or account-hold reasons.',
    });
  }

  const dupRule = ctx.rules.find((r) => r.id === 'duplicate_detection');
  if (dupRule?.status === 'fail') {
    const amountSuffix = invoiceTotal ? ` and total of ${invoiceTotal}` : '';
    const invPhrase = invoiceNumber ? `invoice number ${invoiceNumber}` : 'the same invoice number';
    findings.push({
      what_was_found: `This invoice appears to have already been submitted — an earlier invoice from ${vendorName ?? 'the same vendor'} has ${invPhrase}${amountSuffix}.`,
      why_it_matters: 'Approving a duplicate submission could cause the business to pay the same bill twice.',
    });
  }

  const positiveRule = ctx.rules.find((r) => r.id === 'positive_amount');
  if (positiveRule?.status === 'fail' && ctx.normalised.total_cents !== null) {
    if (ctx.normalised.total_cents === 0) {
      findings.push({
        what_was_found: 'The invoice requests a total payment of $0.00.',
        why_it_matters: 'An invoice with a zero balance has no payable amount to process.',
      });
    } else {
      findings.push({
        what_was_found: `The invoice shows a negative total of ${formatCurrencyAmount(ctx.normalised.total_cents, currency)}.`,
        why_it_matters: 'A negative invoice cannot be processed as an outgoing payment and typically represents a credit note or billing error.',
      });
    }
  }

  // 2. Vendor identity & tax ID checks
  const taxIdRule = ctx.rules.find((r) => r.id === 'tax_id_match');
  if (ctx.vendor_match.outcome === 'lookalike') {
    const closest = ctx.vendor_match.candidates[0];
    findings.push({
      what_was_found: closest
        ? `The supplier name on the invoice${ctx.normalised.vendor_name.value ? ` ("${ctx.normalised.vendor_name.value}")` : ''} is very similar to registered vendor ${closest.vendor_name}, but we could not confirm they are the exact same business.`
        : 'The supplier name closely resembles a registered vendor without matching clearly.',
      why_it_matters: 'Lookalike business names can be a sign of an impersonation attempt or a billing mistake that could send money to the wrong recipient.',
    });
  } else if (ctx.vendor_match.outcome === 'ambiguous') {
    findings.push({
      what_was_found: 'The supplier name on the invoice closely matches more than one registered vendor in your directory.',
      why_it_matters: 'Without confirming which vendor sent the bill, funds could be credited to the wrong supplier account.',
    });
  } else if (ctx.vendor_match.outcome === 'unknown') {
    findings.push({
      what_was_found: `${vendorName ? `"${vendorName}"` : 'The supplier on this invoice'} is not currently registered in your approved vendor directory.`,
      why_it_matters: 'Paying an unverified supplier without onboarding checks creates compliance and fraud exposure.',
    });
  }

  if (taxIdRule?.status === 'fail') {
    const invTaxId = asNonEmptyString(taxIdRule.evidence?.invoice_tax_id_norm);
    const regTaxId = asNonEmptyString(taxIdRule.evidence?.vendor_tax_id);
    if (regTaxId === null) {
      findings.push({
        what_was_found: `The invoice shows tax ID ${invTaxId ?? 'on file'}, but ${vendorName ?? 'this vendor'} does not have a registered tax ID on record to compare against.`,
        why_it_matters: 'Having a verified tax ID on file confirms tax details and protects against paying the wrong entity.',
      });
    } else {
      findings.push({
        what_was_found: `The tax ID printed on the invoice${invTaxId ? ` (${invTaxId})` : ''} does not match the tax ID registered for ${vendorName ?? 'this vendor'}${regTaxId ? ` (${regTaxId})` : ''}.`,
        why_it_matters: 'A mismatched tax ID can indicate outdated supplier records or an unauthorized invoice posing as your vendor.',
      });
    }
  } else if (taxIdRule?.status === 'warn') {
    const invTaxId = asNonEmptyString(taxIdRule.evidence?.invoice_tax_id_norm);
    const regTaxId = asNonEmptyString(taxIdRule.evidence?.vendor_tax_id);
    findings.push({
      what_was_found: `The tax ID printed on the invoice${invTaxId ? ` (${invTaxId})` : ''} differs slightly from the registered tax ID for ${vendorName ?? 'this vendor'}${regTaxId ? ` (${regTaxId})` : ''}.`,
      why_it_matters: 'Even small tax ID differences could be a scanning error or a sign that vendor records need updating.',
    });
  }

  // 3. PO match & amount/cumulative overruns
  const poLabel = poRef ? `purchase order ${poRef}` : 'the purchase order';
  switch (ctx.po_match.outcome) {
    case 'not_found':
      findings.push({
        what_was_found: `The invoice references purchase order ${poRef ?? 'unknown'}, which does not exist in your records.`,
        why_it_matters: 'Without a matching purchase order, we cannot confirm the expense was pre-approved.',
      });
      break;
    case 'closed':
      findings.push({
        what_was_found: `Purchase order ${poRef ?? ''} is already marked as closed.`,
        why_it_matters: 'Closed orders are no longer expected to receive new charges unless reopened or replaced.',
      });
      break;
    case 'expired':
      findings.push({
        what_was_found: `Purchase order ${poRef ?? ''} expired${ctx.po_match.po?.valid_until ? ` on ${ctx.po_match.po.valid_until}` : ''}.`,
        why_it_matters: 'Paying against an expired order risks honoring charges outside the approved contract period.',
      });
      break;
    case 'multiple_references':
      findings.push({
        what_was_found: `The invoice lists multiple purchase order numbers (${ctx.po_match.references.join(', ')}).`,
        why_it_matters: 'Because only one purchase order can be matched at a time, a clerk needs to confirm which order these charges belong to.',
      });
      break;
    case 'belongs_to_other_vendor':
      findings.push({
        what_was_found: `Purchase order ${poRef ?? ''} is assigned to a different supplier rather than ${vendorName ?? 'the vendor listed on this invoice'}.`,
        why_it_matters: 'Paying an invoice billed against another vendor’s purchase order can misallocate costs or signal a billing mistake.',
      });
      break;
    default:
      break;
  }

  const cumRule = ctx.rules.find((r) => r.id === 'cumulative_billing');
  const amtRule = ctx.rules.find((r) => r.id === 'amount_vs_po');
  if (cumRule?.status === 'fail' && cumRule.evidence) {
    const ev = cumRule.evidence;
    const poTotalCents = typeof ev.po_total_cents === 'number' ? ev.po_total_cents : 0;
    const priorBilled = typeof ev.prior_billed_cents === 'number' ? ev.prior_billed_cents : 0;
    const projected = typeof ev.projected_billed_cents === 'number' ? ev.projected_billed_cents : 0;
    const currentCents =
      typeof ev.current_invoice_cents === 'number'
        ? ev.current_invoice_cents
        : (ctx.normalised.total_cents ?? 0);
    const overrun = Math.max(0, projected - poTotalCents);

    if (priorBilled > 0) {
      const priorNames = buildPriorInvoiceSummaryText(ev.prior_ledger, currency);
      findings.push({
        what_was_found: `Previous invoices${priorNames ? ` (${priorNames})` : ''} have already billed ${formatCurrencyAmount(priorBilled, currency)} against ${poLabel} (${formatCurrencyAmount(poTotalCents, currency)} authorized). Adding this invoice for ${formatCurrencyAmount(currentCents, currency)} brings total billing to ${formatCurrencyAmount(projected, currency)}, creating an overrun of ${formatCurrencyAmount(overrun, currency)}.`,
        why_it_matters: 'Approving this without checking would spend more than the business originally authorized on the order.',
      });
    } else {
      findings.push({
        what_was_found: `The invoice requests payment of ${formatCurrencyAmount(currentCents, currency)}, while ${poLabel} authorizes ${formatCurrencyAmount(poTotalCents, currency)} — a difference of ${formatCurrencyAmount(overrun, currency)}.`,
        why_it_matters: 'The additional charges exceed the authorized order amount and need approval before paying.',
      });
    }
  } else if (amtRule?.status === 'fail' && amtRule.evidence) {
    const ev = amtRule.evidence;
    const invTotalCents = typeof ev.invoice_total_cents === 'number' ? ev.invoice_total_cents : 0;
    const poTotalCents = typeof ev.po_total_cents === 'number' ? ev.po_total_cents : 0;
    const overage = typeof ev.overage_cents === 'number' ? ev.overage_cents : invTotalCents - poTotalCents;
    findings.push({
      what_was_found: `The invoice requests payment of ${formatCurrencyAmount(invTotalCents, currency)}, while ${poLabel} authorizes ${formatCurrencyAmount(poTotalCents, currency)}, leaving a difference of ${formatCurrencyAmount(overage, currency)}.`,
      why_it_matters: 'Paying more than the authorized order amount requires confirming those extra charges were approved.',
    });
  } else if (cumRule?.status === 'warn' && cumRule.evidence) {
    const ev = cumRule.evidence;
    const poTotalCents = typeof ev.po_total_cents === 'number' ? ev.po_total_cents : 0;
    const projected = typeof ev.projected_billed_cents === 'number' ? ev.projected_billed_cents : 0;
    const overage = Math.max(0, projected - poTotalCents);
    if (overage > 0) {
      minorNotes.push(
        `Including earlier invoices, total billing on ${poLabel} is ${formatCurrencyAmount(overage, currency)} above the ${formatCurrencyAmount(poTotalCents, currency)} order amount, which stays within your allowed tolerance.`,
      );
    }
  } else if (amtRule?.status === 'warn' && amtRule.evidence) {
    const ev = amtRule.evidence;
    const poTotalCents = typeof ev.po_total_cents === 'number' ? ev.po_total_cents : 0;
    const overage = typeof ev.overage_cents === 'number' ? ev.overage_cents : 0;
    if (overage > 0) {
      minorNotes.push(
        `The invoice total is ${formatCurrencyAmount(overage, currency)} higher than ${poLabel} (${formatCurrencyAmount(poTotalCents, currency)}), which falls within your allowed tolerance.`,
      );
    }
  }

  // 4. Line items, invoice math, consistency, dates, currency, suspected duplicates
  pushLineItemFindings(ctx, poRef, currency, findings);

  const lineSumRule = ctx.rules.find((r) => r.id === 'line_items_sum');
  if (lineSumRule?.status === 'fail' && lineSumRule.evidence) {
    const sumCents =
      typeof lineSumRule.evidence.line_sum_cents === 'number'
        ? lineSumRule.evidence.line_sum_cents
        : 0;
    const subCents =
      typeof lineSumRule.evidence.subtotal_cents === 'number'
        ? lineSumRule.evidence.subtotal_cents
        : 0;
    const diffCents =
      typeof lineSumRule.evidence.difference_cents === 'number'
        ? lineSumRule.evidence.difference_cents
        : Math.abs(sumCents - subCents);
    findings.push({
      what_was_found: `The itemized lines add up to ${formatCurrencyAmount(sumCents, currency)}, whereas the invoice states a subtotal of ${formatCurrencyAmount(subCents, currency)} (a difference of ${formatCurrencyAmount(diffCents, currency)}).`,
      why_it_matters: 'An arithmetic mismatch means the business could be overcharged if the invoice totals are inaccurate.',
    });
  }

  const taxArithRule = ctx.rules.find((r) => r.id === 'tax_arithmetic');
  if (taxArithRule?.status === 'fail' && taxArithRule.evidence) {
    const subCents =
      typeof taxArithRule.evidence.subtotal_cents === 'number'
        ? taxArithRule.evidence.subtotal_cents
        : 0;
    const taxCents =
      typeof taxArithRule.evidence.tax_cents === 'number' ? taxArithRule.evidence.tax_cents : 0;
    const totalCents =
      typeof taxArithRule.evidence.total_cents === 'number'
        ? taxArithRule.evidence.total_cents
        : 0;
    findings.push({
      what_was_found: `The subtotal (${formatCurrencyAmount(subCents, currency)}) plus tax (${formatCurrencyAmount(taxCents, currency)}) does not match the invoice total (${formatCurrencyAmount(totalCents, currency)}).`,
      why_it_matters: 'Tax and total calculations should reconcile cleanly before recording the expense or sending payment.',
    });
  }

  const consistencyRule = ctx.rules.find((r) => r.id === 'invoice_consistency');
  if (consistencyRule?.status === 'fail') {
    const contradictions = Array.isArray(consistencyRule.evidence?.verified_contradictions)
      ? (consistencyRule.evidence.verified_contradictions as Array<{
          type?: unknown;
          printed_values?: unknown;
        }>)
      : [];
    const first = contradictions[0];
    const printed = Array.isArray(first?.printed_values)
      ? first.printed_values.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
    if (first?.type === 'written_vs_numeric_total') {
      findings.push({
        what_was_found: `The total written out in words${printed.length > 0 ? ` (${printed.join(' vs. ')})` : ''} does not match the numeric invoice total.`,
        why_it_matters: 'Conflicting payment amounts on the document leave ambiguity over how much is owed.',
      });
    } else if (printed.length >= 2) {
      findings.push({
        what_was_found: `The document lists conflicting invoice dates (${printed.join(' vs. ')}).`,
        why_it_matters: 'Conflicting dates make it unclear when the bill was issued and which order window applies.',
      });
    } else {
      findings.push({
        what_was_found: 'Two parts of the invoice show conflicting amounts or figures.',
        why_it_matters: 'Internal inconsistencies need clarification with the vendor before paying.',
      });
    }
  }

  const dateRule = ctx.rules.find((r) => r.id === 'date_validity');
  if (dateRule?.status === 'fail') {
    const validFrom = asNonEmptyString(dateRule.evidence?.valid_from);
    const validUntil = asNonEmptyString(dateRule.evidence?.valid_until);
    if (validFrom && validUntil) {
      findings.push({
        what_was_found: `The invoice date (${invoiceDate ?? 'listed'}) falls outside ${poLabel}'s authorized dates (${validFrom} to ${validUntil}).`,
        why_it_matters: 'Billing outside the order’s active dates may indicate an unauthorized post-term charge or wrong PO reference.',
      });
    } else {
      findings.push({
        what_was_found: `The invoice carries a future date (${invoiceDate ?? 'listed'}).`,
        why_it_matters: 'Post-dated invoices should be verified before entering accounting records or scheduling payment.',
      });
    }
  }

  const currencyRule = ctx.rules.find((r) => r.id === 'currency_match');
  if (currencyRule?.status === 'fail') {
    const invCurr = asNonEmptyString(currencyRule.evidence?.currency_iso) ?? currency;
    const poCurr = asNonEmptyString(currencyRule.evidence?.po_currency);
    if (poCurr && invCurr !== poCurr) {
      findings.push({
        what_was_found: `The invoice is billed in ${invCurr}, while ${poLabel} is in ${poCurr}.`,
        why_it_matters: 'Currency mismatches can lead to unexpected exchange-rate differences or incorrect payments.',
      });
    } else {
      findings.push({
        what_was_found: `The invoice is billed in ${invCurr}, while only USD invoices are currently processed here.`,
        why_it_matters: 'Non-USD invoices need manual currency review outside standard USD processing.',
      });
    }
  }

  if (dupRule?.status === 'warn') {
    const rawReason = asNonEmptyString(dupRule.evidence?.reason) ?? '';
    if (rawReason.toLowerCase().includes('different total')) {
      findings.push({
        what_was_found: `We found an earlier invoice from ${vendorName ?? 'this vendor'} with the same invoice number (${invoiceNumber ?? 'on file'}), but for a different dollar amount.`,
        why_it_matters: 'This could mean the vendor revised the bill or mistakenly reused an old invoice number, creating risk of double payment.',
      });
    } else {
      findings.push({
        what_was_found: `We found a recent invoice from ${vendorName ?? 'this vendor'} for the same amount (${invoiceTotal ?? 'listed'}) around the same date.`,
        why_it_matters: 'Paying a duplicate submission with a slightly different invoice number could cause the same expense to be paid twice.',
      });
    }
  }

  const hasVendorVerificationIssue =
    ctx.vendor_match.outcome === 'lookalike' ||
    ctx.vendor_match.outcome === 'ambiguous' ||
    ctx.vendor_match.outcome === 'unknown';

  const hasTaxIdIssue = taxIdRule?.status === 'fail' || taxIdRule?.status === 'warn';

  const hasPoOrAmountIssue =
    cumRule?.status === 'fail' ||
    amtRule?.status === 'fail' ||
    ctx.rules.some((r) => r.id === 'line_items_vs_po' && r.status === 'fail');

  const hasMathIssue =
    lineSumRule?.status === 'fail' ||
    taxArithRule?.status === 'fail' ||
    consistencyRule?.status === 'fail';

  return {
    decision: ctx.decision,
    outcome_label: OUTCOME_LABELS[ctx.decision],
    vendor_name: vendorName,
    invoice_number: invoiceNumber,
    invoice_date: invoiceDate,
    invoice_total: invoiceTotal,
    po_number: poRef,
    po_total: poTotal,
    positive_findings: positiveFindings,
    missing_details: missingDetails,
    findings,
    minor_notes: minorNotes,
    next_step: deriveNextStep({
      ctx,
      missingDetails,
      hasVendorVerificationIssue,
      hasPoOrAmountIssue,
      hasTaxIdIssue,
      hasMathIssue,
    }),
  };
}

export const EXPLANATION_SYSTEM_INSTRUCTION = `You are an experienced Accounts Payable specialist helping a small or medium-sized business owner or AP clerk understand an invoice review.
Write in clear, warm, professional business English that anyone on the team can understand immediately.
Explain ONLY the decision already made using ONLY the structured facts provided—never invent missing amounts, dates, or reasons, never override or contradict the decision, never claim a payment has already been sent, and never recommend an unsupported software override.
NEVER mention internal system mechanics: no rule numbers, rule names or IDs, pass/fail rule statuses, pipeline stages, signal IDs, risk scores, confidence scores, similarity decimals, edit distances, or technical implementation details.`;

/**
 * Build a plain-text prompt containing strictly sanitized business facts
 * (never PDF bytes, file paths, environment secrets, or internal rule IDs).
 */
export function buildExplanationPrompt(
  ctx: StructuredExplanationContext,
): string {
  const facts = buildBusinessExplanationFacts(ctx);

  return `Write a helpful, plain-English explanation for an Accounts Payable clerk or business owner based strictly on the facts below.

Organize your answer naturally into three logical parts separated by blank lines (no Markdown headings, asterisks, or bullet lists):
1. What happened: Clearly state the invoice's final status and give a brief overview using actual invoice number, vendor, PO number, and total wherever available.
2. Why this decision was made: Explain each material finding with actual values and explain what it means for the business (rather than saying a check failed). For clean approvals, highlight the positive alignment briefly without listing internal checks, and make clear that approval for processing does not mean payment has already been made.
3. What you should do next: Give specific, actionable steps grounded strictly in the findings. Never suggest an "override" button for a rejection, and never suggest a payment has already occurred.

Length & tone guidelines:
- Simple cases (clean approval): about 2–3 sentences.
- Single significant issue: about 3–5 sentences.
- Multiple concerns: about 5–7 sentences covering each material concern prioritized by importance without overwhelming or repeating yourself.
- Conversational, clear, and direct—like an experienced AP colleague speaking to a teammate, with zero internal technical terms.

Invoice review facts:
${JSON.stringify(facts, null, 2)}`;
}
