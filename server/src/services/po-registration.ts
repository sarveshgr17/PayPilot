import {
  CreatePurchaseOrderRequestSchema,
  PO_REFERENCE_MAX_LENGTH,
  UpdatePurchaseOrderRequestSchema,
  type PurchaseOrderWithBalance,
} from '@volt/shared';
import type { SqliteDb } from '../db/connection.js';
import {
  createPurchaseOrderTransactionally,
  updatePurchaseOrderTransactionally,
} from '../db/purchase-orders.repo.js';
import { getAllSettings } from '../db/settings.repo.js';
import { getVendorById } from '../db/vendors.repo.js';
import { canonicalAlnum, normalizePoReference } from '../rules/normalisation.js';
import {
  calculatePurchaseOrderAmounts,
  findPoPrintedDiscrepancies,
  PoMoneyValidationError,
} from './po-money.js';

export class PoRegistrationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'PoRegistrationError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isStrictIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Validate a reviewed PO request, compute authoritative money values via BigInt, check
 * printed-value discrepancies, normalize the PO reference, and persist inside a transaction.
 */
export function registerPurchaseOrder(
  db: SqliteDb,
  rawPayload: unknown,
  options: { now?: () => string } = {},
): PurchaseOrderWithBalance {
  const parsed = CreatePurchaseOrderRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new PoRegistrationError(
      400,
      'INVALID_PO_INPUT',
      parsed.error.issues[0]?.message ?? 'Invalid purchase order details',
      parsed.error.issues,
    );
  }

  const input = parsed.data;
  const normalizedRef = normalizePoReference(input.po_reference);
  const canonicalRef = canonicalAlnum(normalizedRef);

  if (normalizedRef.length === 0 || canonicalRef.length === 0) {
    throw new PoRegistrationError(
      400,
      'INVALID_PO_REFERENCE',
      'Purchase order reference must contain alphanumeric characters',
    );
  }
  if (normalizedRef.length > PO_REFERENCE_MAX_LENGTH) {
    throw new PoRegistrationError(
      400,
      'INVALID_PO_REFERENCE',
      `Normalized purchase order reference must be at most ${String(PO_REFERENCE_MAX_LENGTH)} characters`,
    );
  }
  if (/[\\/?#%&\s]/.test(normalizedRef)) {
    throw new PoRegistrationError(
      400,
      'INVALID_PO_REFERENCE',
      'Purchase order reference contains unsupported URL or separator characters',
    );
  }

  const currency = input.currency.trim().toUpperCase();
  if (currency !== 'USD') {
    throw new PoRegistrationError(
      400,
      'UNSUPPORTED_CURRENCY',
      'Only USD purchase orders are supported',
    );
  }

  if (!isStrictIsoCalendarDate(input.valid_from)) {
    throw new PoRegistrationError(
      400,
      'INVALID_DATES',
      'valid_from must be a valid YYYY-MM-DD calendar date',
    );
  }
  if (!isStrictIsoCalendarDate(input.valid_until)) {
    throw new PoRegistrationError(
      400,
      'INVALID_DATES',
      'valid_until must be a valid YYYY-MM-DD calendar date',
    );
  }
  if (input.valid_from > input.valid_until) {
    throw new PoRegistrationError(
      400,
      'INVALID_DATES',
      'Valid from date cannot be later than Valid until date',
    );
  }

  if (!input.confirm_tax) {
    throw new PoRegistrationError(
      400,
      'TAX_CONFIRMATION_REQUIRED',
      'Explicit confirmation of the tax amount (including $0.00) is required',
    );
  }

  let calculated;
  let discrepancies;
  try {
    calculated = calculatePurchaseOrderAmounts(input);
    const toleranceCents = getAllSettings(db).tax_rounding_tolerance_cents;
    discrepancies = findPoPrintedDiscrepancies(input, calculated, toleranceCents);
  } catch (err) {
    if (err instanceof PoMoneyValidationError) {
      throw new PoRegistrationError(400, err.code, err.message, err.details);
    }
    throw err;
  }

  if (discrepancies.length > 0) {
    const summary = discrepancies
      .map(
        (d) =>
          `${d.label}: printed ${(d.printed_cents / 100).toFixed(2)} vs calculated ${(d.calculated_cents / 100).toFixed(2)}`,
      )
      .join('; ');
    throw new PoRegistrationError(
      400,
      'PRINTED_DISCREPANCY',
      `Printed values differ from calculated line items or totals (${summary}). Correct the line items or tax before saving.`,
      { discrepancies },
    );
  }

  const nowFn = options.now ?? (() => new Date().toISOString());

  return createPurchaseOrderTransactionally(db, (existingPos) => {
    const vendor = getVendorById(db, input.vendor_id);
    if (!vendor) {
      throw new PoRegistrationError(
        404,
        'VENDOR_NOT_FOUND',
        `Selected vendor "${input.vendor_id}" does not exist`,
      );
    }

    const duplicate = existingPos.find(
      (po) => canonicalAlnum(po.id) === canonicalRef,
    );
    if (duplicate) {
      throw new PoRegistrationError(
        409,
        'PO_CONFLICT',
        `Purchase order reference "${normalizedRef}" conflicts with existing purchase order ${duplicate.id}`,
        { conflicting_po_id: duplicate.id },
      );
    }

    return {
      id: normalizedRef,
      vendor_id: vendor.id,
      currency: 'USD',
      line_items: calculated.lineItems,
      subtotal_cents: calculated.subtotalCents,
      tax_cents: calculated.taxCents,
      total_cents: calculated.totalCents,
      valid_from: input.valid_from,
      valid_until: input.valid_until,
      status: input.status,
      created_at: nowFn(),
    };
  });
}

/**
 * Validate partial updates (status / valid_until calendar & range invariants) and persist PO changes.
 */
export function updatePurchaseOrder(
  db: SqliteDb,
  poId: string,
  rawPayload: unknown,
): PurchaseOrderWithBalance {
  const parsed = UpdatePurchaseOrderRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new PoRegistrationError(
      400,
      'INVALID_REQUEST',
      parsed.error.issues[0]?.message ?? 'Invalid purchase order update payload',
      parsed.error.issues,
    );
  }

  const input = parsed.data;
  const updated = updatePurchaseOrderTransactionally(db, poId, (existing) => {
    const nextValidUntil = input.valid_until ?? existing.valid_until;
    if (input.valid_until !== undefined) {
      if (!isStrictIsoCalendarDate(nextValidUntil)) {
        throw new PoRegistrationError(
          400,
          'INVALID_REQUEST',
          'valid_until must be a valid YYYY-MM-DD calendar date',
        );
      }
      if (existing.valid_from > nextValidUntil) {
        throw new PoRegistrationError(
          400,
          'INVALID_REQUEST',
          `valid_until (${nextValidUntil}) cannot be earlier than valid_from (${existing.valid_from})`,
        );
      }
    }

    return {
      status: input.status ?? existing.status,
      valid_until: nextValidUntil,
    };
  });

  if (!updated) {
    throw new PoRegistrationError(
      404,
      'PO_NOT_FOUND',
      `Purchase order "${poId}" was not found`,
    );
  }

  return updated;
}
