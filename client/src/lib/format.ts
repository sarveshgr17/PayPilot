import {
  isRuleSkipped,
  type Decision,
  type DecisionReason,
  type ExtractedInvoice,
  type NormalisedInvoice,
  type PoMatchResult,
  type PurchaseOrderWithBalance,
  type RuleResult,
  type RunRecord,
  type RunStatus,
  type StageLogRecord,
  type StageName,
  type Vendor,
  type VendorMatchResult,
} from '@volt/shared';

export const STAGE_LABELS: Readonly<Record<StageName, string>> = {
  intake: 'Receive file',
  extraction: 'Read invoice',
  normalisation: 'Clean up data',
  vendor_check: 'Check vendor',
  po_match: 'Match PO',
  rules: 'Run checks',
  decision: 'Decide',
  explanation: 'Explain',
};

export const STAGE_DESCRIPTIONS: Readonly<Record<StageName, string>> = {
  intake: 'Check that the PDF is valid and within size and page limits',
  extraction: 'Use Gemini to read the printed details from the invoice',
  normalisation: 'Standardize amounts, dates, and IDs',
  vendor_check: 'Match the supplier against registered vendors',
  po_match: 'Find the purchase order and confirm it belongs to the vendor and is open',
  rules: 'Run all 12 invoice validation checks',
  decision: 'Decide the invoice outcome and calculate the risk score',
  explanation: 'Write a plain-English summary of the result',
};

export function formatCents(
  cents: number | null | undefined,
  currency = 'USD',
): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) {
    return '—';
  }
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

export function formatDollarsNumber(
  amount: number | null | undefined,
  currency = 'USD',
): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return '—';
  }
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

export function formatUnitPriceE4(unitPriceE4: number | null | undefined): string {
  if (unitPriceE4 === null || unitPriceE4 === undefined || !Number.isFinite(unitPriceE4)) {
    return '—';
  }
  const dollars = unitPriceE4 / 10_000;
  const hasSubCentPrecision = unitPriceE4 % 100 !== 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: hasSubCentPrecision ? 4 : 2,
  }).format(dollars);
}

export function formatQuantity(quantity: number | null | undefined): string {
  if (quantity === null || quantity === undefined || !Number.isFinite(quantity)) {
    return '—';
  }
  const rounded = Math.round(quantity * 10_000) / 10_000;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  }).format(normalized);
}

export function formatDateShort(isoOrTimestamp: string | null | undefined): string {
  if (!isoOrTimestamp) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrTimestamp)) {
    return isoOrTimestamp;
  }
  const parsed = Date.parse(isoOrTimestamp);
  if (!Number.isFinite(parsed)) {
    return isoOrTimestamp;
  }
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(parsed));
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(parsed));
}

export function formatDurationMs(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) {
    return '—';
  }
  if (durationMs < 1000) {
    return `${String(Math.round(durationMs))} ms`;
  }
  return `${(durationMs / 1000).toFixed(2)} s`;
}

export function formatConfidence(confidence: number | null | undefined): string {
  if (confidence === null || confidence === undefined || !Number.isFinite(confidence)) {
    return '—';
  }
  return `${String(Math.round(confidence * 100))}%`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return '—';
  }
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildVendorLookup(vendors: ReadonlyArray<Vendor>): Map<string, Vendor> {
  return new Map(vendors.map((v) => [v.id, v]));
}

export function resolveRunVendorDisplay(
  run: Pick<RunRecord, 'vendor_id' | 'vendor_name_norm'>,
  vendorsById: ReadonlyMap<string, Vendor>,
): string {
  if (run.vendor_id) {
    const matched = vendorsById.get(run.vendor_id);
    if (matched) return matched.name;
    return run.vendor_id;
  }
  if (run.vendor_name_norm && run.vendor_name_norm.trim().length > 0) {
    return run.vendor_name_norm;
  }
  return 'Unmatched';
}

export interface OpenPoCurrencyExposure {
  currency: string;
  count: number;
  poTotalCents: number;
  billedCents: number;
  remainingCents: number;
}

export interface OpenPoExposureSummary {
  openActivePos: PurchaseOrderWithBalance[];
  expiredOpenCount: number;
  closedCount: number;
  byCurrency: OpenPoCurrencyExposure[];
}

/**
 * Filter to open, non-expired POs using valid_until >= asOfIsoDate and aggregate real exposure
 * per currency without clamping negative/overrun remaining balances to zero.
 */
export function summarizeOpenPoExposure(
  purchaseOrders: ReadonlyArray<PurchaseOrderWithBalance>,
  asOfIsoDate: string = new Date().toISOString().slice(0, 10),
): OpenPoExposureSummary {
  const openActivePos: PurchaseOrderWithBalance[] = [];
  let expiredOpenCount = 0;
  let closedCount = 0;
  const currencyMap = new Map<string, OpenPoCurrencyExposure>();

  for (const po of purchaseOrders) {
    if (po.status !== 'open') {
      closedCount += 1;
      continue;
    }
    if (po.valid_until < asOfIsoDate) {
      expiredOpenCount += 1;
      continue;
    }
    openActivePos.push(po);

    const existing = currencyMap.get(po.currency);
    if (existing) {
      existing.count += 1;
      existing.poTotalCents += po.total_cents;
      existing.billedCents += po.billed_cents;
      existing.remainingCents += po.remaining_balance_cents;
    } else {
      currencyMap.set(po.currency, {
        currency: po.currency,
        count: 1,
        poTotalCents: po.total_cents,
        billedCents: po.billed_cents,
        remainingCents: po.remaining_balance_cents,
      });
    }
  }

  return {
    openActivePos,
    expiredOpenCount,
    closedCount,
    byCurrency: Array.from(currencyMap.values()),
  };
}

/**
 * Guard inline PDF rendering when Stage 1 (intake) failed magic-byte, empty, corrupt, or encrypted checks.
 */
export function canPreviewRunPdf(
  run: Pick<RunRecord, 'status'>,
  stageLogs: ReadonlyArray<Pick<StageLogRecord, 'stage' | 'status'>>,
): boolean {
  const intakeLog = stageLogs.find((log) => log.stage === 'intake');
  if (intakeLog?.status === 'failed') {
    return false;
  }
  if (run.status === 'failed' && !intakeLog) {
    return false;
  }
  return true;
}

/**
 * Identify high/critical secondary Tier 3 alerts co-occurring under a Tier 2 Request info hold.
 */
export function getSecondaryRequestInfoSignals(
  decision: Decision | null,
  reasons: ReadonlyArray<DecisionReason>,
): DecisionReason[] {
  if (decision !== 'Request info') {
    return [];
  }
  return reasons.filter((reason) => reason.tier === 3);
}

const SEVERITY_RANK: Readonly<Record<DecisionReason['severity'], number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * Sort decision reasons from highest severity to lowest, breaking ties by decision tier.
 */
export function sortDecisionReasonsBySeverity(
  reasons: ReadonlyArray<DecisionReason>,
): DecisionReason[] {
  return [...reasons].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.tier - b.tier;
  });
}

/**
 * Format a duration in milliseconds as seconds (e.g. "0.42 s", "2.4 s", "12 s").
 */
export function formatDurationSeconds(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) {
    return '—';
  }
  const seconds = Math.max(0, durationMs) / 1000;
  if (seconds < 1) {
    return `${seconds.toFixed(2)} s`;
  }
  if (seconds < 10) {
    return `${seconds.toFixed(1)} s`;
  }
  return `${Math.round(seconds)} s`;
}

/**
 * Compute run duration in milliseconds using stage timings or created/completed timestamps.
 */
export function computeRunDurationMs(
  run: Pick<RunRecord, 'created_at' | 'completed_at'>,
  stages?: Partial<Record<StageName, { duration_ms: number | null }>>,
): number | null {
  if (stages) {
    let stageTotal = 0;
    let hasStageDuration = false;
    for (const stage of Object.values(stages)) {
      if (stage && typeof stage.duration_ms === 'number' && Number.isFinite(stage.duration_ms)) {
        stageTotal += stage.duration_ms;
        hasStageDuration = true;
      }
    }
    if (hasStageDuration && stageTotal > 0) {
      return stageTotal;
    }
  }

  if (run.created_at && run.completed_at) {
    const startMs = Date.parse(run.created_at);
    const endMs = Date.parse(run.completed_at);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      return endMs - startMs;
    }
  }

  return null;
}

/**
 * Derive a plain-English recommended next step for an invoice run from existing UI outputs.
 */
export function getRecommendedNextStep(args: {
  status: RunStatus;
  decision: Decision | null;
  reasons: ReadonlyArray<DecisionReason>;
  rules: ReadonlyArray<RuleResult> | null;
  vendorMatch: VendorMatchResult | null;
  poMatch: PoMatchResult | null;
}): string {
  const { status, decision, reasons, rules, vendorMatch, poMatch } = args;
  if (status === 'failed') {
    return 'Check that the PDF is unlocked and readable, then upload it again.';
  }
  if (decision === null) {
    return 'Wait for the checks to finish before taking action.';
  }

  const signalIds = new Set(reasons.map((r) => r.signal_id));

  switch (decision) {
    case 'Approve': {
      const hasToleranceWarning =
        signalIds.has('within_tolerance') ||
        Boolean(
          rules?.some(
            (r) =>
              (r.id === 'amount_vs_po' || r.id === 'cumulative_billing') &&
              r.status === 'warn' &&
              !isRuleSkipped(r),
          ),
        );
      return hasToleranceWarning
        ? 'Approve for payment and note the minor purchase order variance.'
        : 'Ready to pay — schedule payment against the purchase order.';
    }
    case 'Request info': {
      const secondaryAlerts = getSecondaryRequestInfoSignals(decision, reasons);
      if (secondaryAlerts.length > 0) {
        return 'Hold payment, ask the vendor for the missing details, and verify the flagged risk alerts before paying.';
      }
      if (poMatch?.outcome === 'missing') {
        return 'Hold payment and ask the vendor to resend the invoice with a valid purchase order number.';
      }
      return 'Hold payment and ask the vendor to resend the invoice with the missing or unclear details.';
    }
    case 'Flag for review': {
      if (
        vendorMatch?.outcome === 'lookalike' ||
        vendorMatch?.outcome === 'ambiguous' ||
        signalIds.has('vendor_lookalike') ||
        signalIds.has('vendor_ambiguous') ||
        signalIds.has('tax_id_mismatch') ||
        signalIds.has('vendor_tax_id_unverified')
      ) {
        return 'Hold payment and verify the vendor name, tax ID, and bank details directly with your supplier on file.';
      }
      if (
        signalIds.has('cumulative_billing_exceeded') ||
        signalIds.has('amount_outside_po_tolerance') ||
        signalIds.has('line_items_vs_po') ||
        signalIds.has('line_items_vs_po_failed')
      ) {
        return 'Hold payment and confirm the billed amounts and line quantities with the buyer before approving.';
      }
      if (
        poMatch &&
        poMatch.outcome !== 'found'
      ) {
        return 'Hold payment and confirm the purchase order number and status with the buyer.';
      }
      if (signalIds.has('suspected_duplicate')) {
        return 'Hold payment and check whether a matching invoice was already paid or submitted.';
      }
      return 'Hold payment for manual review and check the flagged issues before approving.';
    }
    case 'Reject': {
      if (vendorMatch?.outcome === 'blocked' || signalIds.has('blocked_vendor')) {
        return 'Do not pay — this vendor is blocked. Escalate to procurement if this is unexpected.';
      }
      if (signalIds.has('exact_duplicate')) {
        return 'Do not pay — this invoice matches a previously submitted invoice.';
      }
      if (signalIds.has('non_positive_total')) {
        return 'Do not pay — the invoice total is zero or negative. Request a corrected invoice or credit note.';
      }
      return 'Do not pay — reject this invoice and notify the sender if needed.';
    }
  }
}

export function formatChecksSummary(
  rules: ReadonlyArray<RuleResult> | null,
  status: RunStatus,
): string {
  if (rules === null) {
    return status === 'failed' ? 'Checks did not run' : 'Waiting for check results';
  }
  const passed = rules.filter((r) => r.status === 'pass').length;
  const warned = rules.filter((r) => r.status === 'warn' && !isRuleSkipped(r)).length;
  const failed = rules.filter((r) => r.status === 'fail').length;
  const skipped = rules.filter((r) => isRuleSkipped(r)).length;

  const parts = [`${String(passed)} passed`];
  if (warned > 0) parts.push(`${String(warned)} ${warned === 1 ? 'warning' : 'warnings'}`);
  if (failed > 0) parts.push(`${String(failed)} failed`);
  if (skipped > 0) parts.push(`${String(skipped)} skipped`);
  return `${String(rules.length)} checks: ${parts.join(', ')}`;
}

export function formatVendorPoSummary(args: {
  run: Pick<RunRecord, 'status' | 'vendor_name_norm' | 'po_id'>;
  extracted: ExtractedInvoice | null;
  vendorMatch: VendorMatchResult | null;
  poMatch: PoMatchResult | null;
}): string {
  const { run, extracted, vendorMatch, poMatch } = args;
  const vendorPart =
    vendorMatch?.matched_vendor?.name ??
    (vendorMatch?.outcome === 'lookalike'
      ? 'Vendor flagged (possible lookalike)'
      : vendorMatch?.outcome
        ? 'Vendor unmatched'
        : (extracted?.vendor_name.value ??
          run.vendor_name_norm ??
          (run.status === 'failed' ? 'Vendor not checked' : 'Pending vendor check')));

  const poPart =
    poMatch?.po?.id ??
    run.po_id ??
    (poMatch && poMatch.references.length > 0
      ? `${poMatch.references.join(', ')} (unmatched)`
      : poMatch
        ? 'No PO found'
        : run.status === 'failed'
          ? 'PO not matched'
          : 'Pending PO match');

  return `${vendorPart} · ${poPart}`;
}

export function formatInvoiceDetailsSummary(args: {
  status: RunStatus;
  extracted: ExtractedInvoice | null;
  normalised: NormalisedInvoice | null;
  currency?: string;
}): string {
  const { status, extracted, normalised, currency = 'USD' } = args;
  if (!extracted) {
    return status === 'failed' ? 'No invoice details extracted' : 'Waiting for extracted details';
  }
  const lineCount = extracted.line_items.length;
  const parts = [`${String(lineCount)} line ${lineCount === 1 ? 'item' : 'items'}`];
  const resolvedCurrency = normalised?.currency_iso ?? currency;
  if (normalised?.total_cents !== null && normalised?.total_cents !== undefined) {
    parts.push(`Total ${formatCents(normalised.total_cents, resolvedCurrency)}`);
  } else if (extracted.total.value !== null) {
    parts.push(`Total ${formatDollarsNumber(extracted.total.value, resolvedCurrency)}`);
  }
  const findingCount = normalised?.consistency_findings.length ?? 0;
  if (findingCount > 0) {
    parts.push(`${String(findingCount)} ${findingCount === 1 ? 'warning' : 'warnings'}`);
  }
  return parts.join(' · ');
}

export function formatAuditTrailSummary(args: {
  run: Pick<RunRecord, 'status' | 'created_at' | 'completed_at'>;
  stages: Readonly<Record<StageName, { status: string; duration_ms: number | null }>>;
}): string {
  const entries = Object.entries(args.stages) as Array<
    [StageName, { status: string; duration_ms: number | null }]
  >;
  const total = entries.length;
  if (args.run.status === 'completed') {
    const ms = computeRunDurationMs(args.run, args.stages);
    return ms !== null
      ? `${String(total)} steps · Completed in ${formatDurationSeconds(ms)}`
      : `${String(total)} steps · Completed`;
  }
  if (args.run.status === 'failed') {
    const failedEntry = entries.find(([, s]) => s.status === 'failed');
    return failedEntry
      ? `${String(total)} steps · Failed at ${STAGE_LABELS[failedEntry[0]]}`
      : `${String(total)} steps · Failed`;
  }
  const finishedCount = entries.filter(
    ([, s]) => s.status === 'success' || s.status === 'skipped' || s.status === 'failed',
  ).length;
  return `${String(finishedCount)} of ${String(total)} steps completed`;
}

const VENDOR_MATCH_LABELS: Readonly<Record<VendorMatchResult['outcome'], string>> = {
  exact_or_alias_match: 'Exact match',
  probable_match: 'Probable match',
  blocked: 'Blocked vendor',
  ambiguous: 'Ambiguous match',
  lookalike: 'Possible lookalike',
  unknown: 'Unregistered vendor',
  missing: 'Missing on invoice',
};

export function formatVendorMatchOutcome(outcome: VendorMatchResult['outcome']): string {
  return VENDOR_MATCH_LABELS[outcome];
}

const PO_MATCH_LABELS: Readonly<Record<PoMatchResult['outcome'], string>> = {
  found: 'Matched',
  missing: 'No PO reference',
  multiple_references: 'Multiple PO references',
  not_found: 'Not found',
  closed: 'Closed',
  expired: 'Expired',
  belongs_to_other_vendor: 'Wrong vendor',
};

export function formatPoMatchOutcome(outcome: PoMatchResult['outcome']): string {
  return PO_MATCH_LABELS[outcome];
}

export function formatSeverityLabel(severity: DecisionReason['severity']): string {
  switch (severity) {
    case 'critical':
      return 'Critical';
    case 'high':
      return 'High';
    case 'medium':
      return 'Medium';
    case 'low':
      return 'Low';
  }
}

export type PoQueueTab = 'all' | 'open' | 'needs_action' | 'closed';
export type PoBillingFilter = 'all' | 'unbilled' | 'partial' | 'settled';
export type PoBillingBucket = Exclude<PoBillingFilter, 'all'>;

export type PoOperationalStatusKind =
  | 'closed'
  | 'overbilled'
  | 'ready_to_close'
  | 'expired'
  | 'partially_billed'
  | 'unbilled';

export interface PoOperationalStatusMeta {
  kind: PoOperationalStatusKind;
  label: string;
  isClosed: boolean;
  isExpired: boolean;
  isOverbilled: boolean;
  isSettledOpen: boolean;
  needsAction: boolean;
  billingBucket: PoBillingBucket;
  percentBilled: number;
  badgeClassName: string;
  dotClassName: string;
  barClassName: string;
}

function getLocalIsoToday(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * Derive unified PO operational flags, billing bucket, and display styling from control & balance state.
 */
export function getPoOperationalStatus(
  po: PurchaseOrderWithBalance,
  asOfIsoDate: string = getLocalIsoToday(),
): PoOperationalStatusMeta {
  const isClosed = po.status === 'closed';
  const isExpired = po.status === 'open' && po.valid_until < asOfIsoDate;
  const isOverbilled = po.status === 'open' && po.remaining_balance_cents < 0;
  const isSettledOpen = po.status === 'open' && po.remaining_balance_cents === 0;
  const needsAction = isExpired || isOverbilled || isSettledOpen;
  const billingBucket: PoBillingBucket =
    po.billed_cents === 0
      ? 'unbilled'
      : po.remaining_balance_cents <= 0
        ? 'settled'
        : 'partial';
  const percentBilled =
    po.total_cents > 0 ? Math.round((po.billed_cents / po.total_cents) * 100) : 0;
  const barClassName = isOverbilled
    ? 'bg-rose-600'
    : isSettledOpen
      ? 'bg-amber-500'
      : 'bg-blue-600';

  const base = {
    isClosed,
    isExpired,
    isOverbilled,
    isSettledOpen,
    needsAction,
    billingBucket,
    percentBilled,
    barClassName,
  };

  if (isClosed) {
    return {
      ...base,
      kind: 'closed',
      label: 'Closed',
      badgeClassName: 'border-slate-200 bg-slate-100 text-slate-600',
      dotClassName: 'bg-slate-400',
    };
  }
  if (isOverbilled) {
    return {
      ...base,
      kind: 'overbilled',
      label: 'Overbilled',
      badgeClassName: 'border-rose-200 bg-rose-50 text-rose-700',
      dotClassName: 'bg-rose-500',
    };
  }
  if (isSettledOpen) {
    return {
      ...base,
      kind: 'ready_to_close',
      label: 'Ready to close',
      badgeClassName: 'border-amber-200 bg-amber-50 text-amber-800',
      dotClassName: 'bg-amber-500',
    };
  }
  if (isExpired) {
    return {
      ...base,
      kind: 'expired',
      label: 'Expired',
      badgeClassName: 'border-orange-200 bg-orange-50 text-orange-800',
      dotClassName: 'bg-orange-500',
    };
  }
  if (po.billed_cents > 0) {
    return {
      ...base,
      kind: 'partially_billed',
      label: 'Partially billed',
      badgeClassName: 'border-blue-200 bg-blue-50 text-blue-700',
      dotClassName: 'bg-blue-500',
    };
  }
  return {
    ...base,
    kind: 'unbilled',
    label: 'Unbilled',
    badgeClassName: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    dotClassName: 'bg-emerald-500',
  };
}

function getOpenPoTriagePriority(po: PurchaseOrderWithBalance): number {
  if (po.remaining_balance_cents <= 0) return 0;
  if (po.billed_cents > 0) return 1;
  return 2;
}

/**
 * Prioritize settled/ready-to-close open POs first, then partially billed, then unbilled,
 * ordering within each tier by soonest valid_until ascending.
 */
export function sortOpenPosForDashboard(
  openPos: ReadonlyArray<PurchaseOrderWithBalance>,
): PurchaseOrderWithBalance[] {
  return [...openPos].sort((a, b) => {
    const priorityDiff = getOpenPoTriagePriority(a) - getOpenPoTriagePriority(b);
    if (priorityDiff !== 0) return priorityDiff;
    const expiryDiff = a.valid_until.localeCompare(b.valid_until);
    if (expiryDiff !== 0) return expiryDiff;
    return a.id.localeCompare(b.id);
  });
}
