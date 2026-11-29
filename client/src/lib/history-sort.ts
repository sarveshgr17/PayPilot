import type { RunRecord, Vendor } from '@paypilot/shared';
import { resolveRunVendorDisplay } from './format';

export type HistorySortField =
  | 'created_at'
  | 'invoice_number'
  | 'vendor'
  | 'invoice_total_cents'
  | 'invoice_date'
  | 'decision'
  | 'risk_score';

export type SortDirection = 'asc' | 'desc';

function compareNonNullStrings(a: string | null, b: string | null): number | null {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return null;
}

function compareNonNullNumbers(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return null;
}

/**
 * Sort one already-fetched page of runs client-side (backend GET /api/runs does not expose sort params).
 * Null/missing values always sort to the end regardless of direction.
 */
export function sortRunsOnPage(
  items: ReadonlyArray<RunRecord>,
  field: HistorySortField,
  direction: SortDirection,
  vendorsById: ReadonlyMap<string, Vendor> = new Map(),
): RunRecord[] {
  const copy = [...items];
  const sign = direction === 'asc' ? 1 : -1;

  copy.sort((a, b) => {
    let cmp = 0;
    switch (field) {
      case 'created_at':
        cmp = a.created_at.localeCompare(b.created_at) * sign;
        break;
      case 'invoice_number': {
        const nullCmp = compareNonNullStrings(a.invoice_number_norm, b.invoice_number_norm);
        cmp =
          nullCmp !== null
            ? nullCmp
            : (a.invoice_number_norm ?? '').localeCompare(b.invoice_number_norm ?? '') * sign;
        break;
      }
      case 'vendor':
        cmp =
          resolveRunVendorDisplay(a, vendorsById).localeCompare(
            resolveRunVendorDisplay(b, vendorsById),
          ) * sign;
        break;
      case 'invoice_total_cents': {
        const nullCmp = compareNonNullNumbers(a.invoice_total_cents, b.invoice_total_cents);
        cmp =
          nullCmp !== null
            ? nullCmp
            : ((a.invoice_total_cents ?? 0) - (b.invoice_total_cents ?? 0)) * sign;
        break;
      }
      case 'invoice_date': {
        const nullCmp = compareNonNullStrings(a.invoice_date, b.invoice_date);
        cmp =
          nullCmp !== null
            ? nullCmp
            : (a.invoice_date ?? '').localeCompare(b.invoice_date ?? '') * sign;
        break;
      }
      case 'decision': {
        const nullCmp = compareNonNullStrings(a.decision, b.decision);
        cmp =
          nullCmp !== null
            ? nullCmp
            : (a.decision ?? '').localeCompare(b.decision ?? '') * sign;
        break;
      }
      case 'risk_score': {
        const nullCmp = compareNonNullNumbers(a.risk_score, b.risk_score);
        cmp =
          nullCmp !== null
            ? nullCmp
            : ((a.risk_score ?? 0) - (b.risk_score ?? 0)) * sign;
        break;
      }
    }

    if (cmp !== 0) {
      return cmp;
    }
    return b.created_at.localeCompare(a.created_at);
  });

  return copy;
}
