import type { RuleResult, RunRecord } from '@paypilot/shared';
import { buildRuleResult, type RuleEvaluationContext } from './types.js';

export interface VendorIdentity {
  vendor_id: string | null;
  vendor_name_norm: string | null;
}

/**
 * Shared vendor matching helper for duplicate detection per spec.md line 179:
 * - If both records have non-null vendor_id, match only when IDs equal.
 * - If either record has null vendor_id, compare vendor_name_norm only when both are non-empty.
 * - Never match null or empty values.
 */
export function isSameVendorForDuplicate(
  current: VendorIdentity,
  prior: VendorIdentity,
): boolean {
  if (current.vendor_id !== null && prior.vendor_id !== null) {
    return current.vendor_id === prior.vendor_id;
  }

  const currName = current.vendor_name_norm?.trim() ?? '';
  const priorName = prior.vendor_name_norm?.trim() ?? '';
  if (currName.length === 0 || priorName.length === 0) {
    return false;
  }

  return currName === priorName;
}

function parseIsoDayUtc(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function absDaysBetweenIso(isoA: string, isoB: string): number | null {
  const utcA = parseIsoDayUtc(isoA);
  const utcB = parseIsoDayUtc(isoB);
  if (utcA === null || utcB === null) return null;
  return Math.abs(utcA - utcB) / 86_400_000;
}

/**
 * Rule 11: duplicate_detection
 */
export function evalDuplicateDetection(ctx: RuleEvaluationContext): RuleResult {
  const { invoice, vendorMatch, duplicateCandidates, settings } = ctx;

  const currentVendor: VendorIdentity = {
    vendor_id: vendorMatch.matched_vendor?.id ?? null,
    vendor_name_norm: invoice.vendor_name_norm,
  };

  const currInvNum = invoice.invoice_number_norm;
  const currTotal = invoice.total_cents;
  const currDate = invoice.invoice_date_iso;

  const exactMatches: RunRecord[] = [];
  const suspectedMatches: Array<{ run: RunRecord; reason: string }> = [];

  for (const prior of duplicateCandidates) {
    if (
      !isSameVendorForDuplicate(currentVendor, {
        vendor_id: prior.vendor_id,
        vendor_name_norm: prior.vendor_name_norm,
      })
    ) {
      continue;
    }

    const sameInvoiceNum =
      currInvNum !== null &&
      currInvNum.length > 0 &&
      prior.invoice_number_norm !== null &&
      prior.invoice_number_norm.length > 0 &&
      currInvNum === prior.invoice_number_norm;

    const sameTotal =
      currTotal !== null &&
      prior.invoice_total_cents !== null &&
      currTotal === prior.invoice_total_cents;

    if (sameInvoiceNum && sameTotal) {
      exactMatches.push(prior);
      continue;
    }

    if (sameInvoiceNum) {
      suspectedMatches.push({
        run: prior,
        reason: 'Same vendor and invoice number with different total',
      });
      continue;
    }

    if (sameTotal && currDate !== null && prior.invoice_date !== null) {
      const daysDiff = absDaysBetweenIso(currDate, prior.invoice_date);
      if (daysDiff !== null && daysDiff <= settings.duplicate_window_days) {
        suspectedMatches.push({
          run: prior,
          reason: `Same vendor and identical total within ${String(settings.duplicate_window_days)} days (${String(daysDiff)} days apart)`,
        });
      }
    }
  }

  if (exactMatches.length > 0) {
    const primary = exactMatches[0];
    if (!primary) throw new Error('Expected exact duplicate match');
    return buildRuleResult(
      'duplicate_detection',
      'Duplicate Detection',
      'fail',
      'critical',
      `Exact duplicate of prior run ${primary.id} (invoice ${currInvNum ?? ''}, total ${String(currTotal ?? 0)} cents)`,
      {
        match_type: 'exact',
        matched_run_id: primary.id,
        matched_run_ids: exactMatches.map((r) => r.id),
      },
    );
  }

  if (suspectedMatches.length > 0) {
    const primary = suspectedMatches[0];
    if (!primary) throw new Error('Expected suspected duplicate match');
    return buildRuleResult(
      'duplicate_detection',
      'Duplicate Detection',
      'warn',
      'high',
      `Suspected duplicate of prior run ${primary.run.id}: ${primary.reason}`,
      {
        match_type: 'suspected',
        matched_run_id: primary.run.id,
        matched_run_ids: suspectedMatches.map((m) => m.run.id),
        reason: primary.reason,
      },
    );
  }

  return buildRuleResult(
    'duplicate_detection',
    'Duplicate Detection',
    'pass',
    'low',
    'No exact or suspected duplicate runs found',
    { candidates_checked: duplicateCandidates.length },
  );
}
