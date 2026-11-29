import type {
  Decision,
  DecisionReason,
  PurchaseOrderWithBalance,
  RunRecord,
  StageLogRecord,
  StageName,
  Vendor,
} from '@paypilot/shared';

export const STAGE_LABELS: Readonly<Record<StageName, string>> = {
  intake: 'Intake',
  extraction: 'Extraction',
  normalisation: 'Normalisation',
  vendor_check: 'Vendor Check',
  po_match: 'PO Match',
  rules: 'Rules',
  decision: 'Decision',
  explanation: 'Explanation',
};

export const STAGE_DESCRIPTIONS: Readonly<Record<StageName, string>> = {
  intake: 'Verify PDF structure, size, magic bytes, page limits, and SHA-256 hash',
  extraction: 'Extract printed invoice fields using Gemini structured schema',
  normalisation: 'Convert money to integer cents, dates to ISO, and normalize identifiers',
  vendor_check: 'Match supplier against registered approved and blocked vendors',
  po_match: 'Resolve explicit single PO reference and verify vendor ownership & validity',
  rules: 'Run all 12 independent deterministic validation rules',
  decision: 'Aggregate precedence-ordered decision, risk score, and billed lines',
  explanation: 'Generate plain-English AP clerk summary from structured outputs',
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
  return 'Unmatched / Missing';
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
