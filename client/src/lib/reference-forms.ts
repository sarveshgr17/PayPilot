import {
  CreatePurchaseOrderRequestSchema,
  CreateVendorRequestSchema,
  PO_REFERENCE_MAX_LENGTH,
  PoDiscrepancyErrorDetailsSchema,
  SimilarVendorConflictDetailsSchema,
  UpdateVendorRequestSchema,
  type CreatePurchaseOrderRequest,
  type CreateVendorRequest,
  type PoPrintedDiscrepancy,
  type PurchaseOrderExtractionDraft,
  type SimilarVendorConflictDetails,
  type UpdateVendorRequest,
  type Vendor,
  type VendorStatus,
} from '@volt/shared';
import { ApiClientError } from './api';

let fallbackRowKeySeq = 0;

/**
 * Generate a collision-free React list key so removing middle rows never desynchronizes inputs.
 */
export function generateStableRowKey(prefix = 'row'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  fallbackRowKeySeq += 1;
  return `${prefix}-${String(fallbackRowKeySeq)}`;
}

export interface VendorAliasRow {
  key: string;
  value: string;
}

export interface VendorFormState {
  name: string;
  aliases: ReadonlyArray<string | VendorAliasRow>;
  taxId: string;
  status: VendorStatus | '';
}

export interface PoRawPrintedLine {
  quantity: string | null;
  unitPrice: string | null;
  amount: string | null;
}

export interface PoLineFormRow {
  key: string;
  description: string;
  quantity: string;
  unitPrice: string;
  printedAmount: string | null;
  rawPrinted?: PoRawPrintedLine;
}

export interface PoReviewFormState {
  poReference: string;
  vendorId: string;
  currency: string;
  validFrom: string;
  validUntil: string;
  status: 'open' | 'closed';
  taxAmount: string;
  confirmTax: boolean;
  lineItems: PoLineFormRow[];
  printedSubtotal: string | null;
  printedTax: string | null;
  printedTotal: string | null;
}

export function createEmptyVendorFormState(): VendorFormState {
  return {
    name: '',
    aliases: [] as VendorAliasRow[],
    taxId: '',
    status: '',
  };
}

export function createVendorFormStateFromVendor(
  vendor: Vendor,
  statusOverride?: VendorStatus,
): VendorFormState {
  return {
    name: vendor.name,
    aliases: vendor.aliases.map((value) => ({
      key: generateStableRowKey('alias'),
      value,
    })),
    taxId: vendor.tax_id ?? '',
    status: statusOverride ?? vendor.status,
  };
}

function normalizeAliasesInput(
  aliases: ReadonlyArray<string | VendorAliasRow>,
): { ok: true; aliases: string[] } | { ok: false; error: string } {
  const trimmedAliases = aliases
    .map((entry) => (typeof entry === 'string' ? entry : entry.value).trim())
    .filter((value) => value.length > 0);

  if (trimmedAliases.length > 10) {
    return { ok: false, error: 'You can add at most 10 aliases.' };
  }
  for (const alias of trimmedAliases) {
    if (alias.length < 2 || alias.length > 200) {
      return { ok: false, error: 'Each alias must be between 2 and 200 characters.' };
    }
  }
  return { ok: true, aliases: trimmedAliases };
}

function validateOptionalTaxId(
  rawTaxId: string | null,
): { ok: true; taxId: string | null; taxAlnum: string } | { ok: false; error: string } {
  const taxTrimmed = (rawTaxId ?? '').trim();
  const taxAlnum = taxTrimmed.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (taxTrimmed.length > 0 && (taxAlnum.length < 5 || taxAlnum.length > 20)) {
    return {
      ok: false,
      error: 'Tax ID must have between 5 and 20 alphanumeric characters.',
    };
  }
  return {
    ok: true,
    taxId: taxTrimmed.length > 0 ? taxTrimmed : null,
    taxAlnum,
  };
}

/**
 * Validate and build a typed CreateVendorRequest without client-supplied server fields.
 */
export function buildCreateVendorPayload(
  state: VendorFormState,
  confirmSimilar: boolean,
): { ok: true; payload: CreateVendorRequest } | { ok: false; error: string } {
  const name = state.name.trim();
  if (name.length < 2 || name.length > 200) {
    return { ok: false, error: 'Vendor name must be between 2 and 200 characters.' };
  }

  if (state.status !== 'approved' && state.status !== 'blocked') {
    return { ok: false, error: 'Select whether this vendor is approved or blocked.' };
  }

  const normalizedAliases = normalizeAliasesInput(state.aliases);
  if (!normalizedAliases.ok) {
    return normalizedAliases;
  }

  let taxIdForCreate: string | null = null;
  if (state.status === 'approved') {
    const validatedTax = validateOptionalTaxId(state.taxId);
    if (!validatedTax.ok) {
      return validatedTax;
    }
    if (validatedTax.taxAlnum.length === 0) {
      return { ok: false, error: 'Tax ID is required when vendor status is approved.' };
    }
    taxIdForCreate = validatedTax.taxId;
  }

  const parsed = CreateVendorRequestSchema.safeParse({
    name,
    aliases: normalizedAliases.aliases,
    tax_id: taxIdForCreate,
    status: state.status,
    confirm_similar: confirmSimilar,
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid vendor details.' };
  }

  return { ok: true, payload: parsed.data };
}

export interface PartialVendorUpdateInput {
  name?: string;
  aliases?: ReadonlyArray<string | VendorAliasRow>;
  taxId?: string;
  tax_id?: string | null;
  status?: VendorStatus | '';
}

function aliasesEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

/**
 * Validate and build a partial UpdateVendorRequest against UpdateVendorRequestSchema.
 * When existingVendor is provided, emits only changed fields and rejects no-op submissions.
 */
export function buildUpdateVendorPayload(
  input: PartialVendorUpdateInput,
  existingVendor?: Vendor,
): { ok: true; payload: UpdateVendorRequest } | { ok: false; error: string } {
  const rawPatch: Record<string, unknown> = {};

  if (input.name !== undefined) {
    const trimmedName = input.name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 200) {
      return { ok: false, error: 'Vendor name must be between 2 and 200 characters.' };
    }
    if (!existingVendor || trimmedName !== existingVendor.name) {
      rawPatch.name = trimmedName;
    }
  }

  if (input.aliases !== undefined) {
    const normalizedAliases = normalizeAliasesInput(input.aliases);
    if (!normalizedAliases.ok) {
      return normalizedAliases;
    }
    if (!existingVendor || !aliasesEqual(normalizedAliases.aliases, existingVendor.aliases)) {
      rawPatch.aliases = normalizedAliases.aliases;
    }
  }

  let nextStatus: VendorStatus | undefined;
  if (input.status !== undefined) {
    if (input.status !== 'approved' && input.status !== 'blocked') {
      return { ok: false, error: 'Select whether this vendor is approved or blocked.' };
    }
    nextStatus = input.status;
    if (!existingVendor || input.status !== existingVendor.status) {
      rawPatch.status = input.status;
    }
  }

  const effectiveStatus = nextStatus ?? existingVendor?.status;

  let nextTaxId: string | null | undefined;
  const rawTaxInput = input.taxId !== undefined ? input.taxId : input.tax_id;
  if (input.status !== 'blocked' && rawTaxInput !== undefined) {
    const validatedTax = validateOptionalTaxId(rawTaxInput);
    if (!validatedTax.ok) {
      return validatedTax;
    }
    nextTaxId = validatedTax.taxId;
    if (!existingVendor || validatedTax.taxId !== (existingVendor.tax_id ?? null)) {
      rawPatch.tax_id = validatedTax.taxId;
    }
  }

  const effectiveTaxId =
    nextTaxId !== undefined ? nextTaxId : existingVendor ? existingVendor.tax_id : undefined;

  if (effectiveStatus === 'approved' && (effectiveTaxId === null || effectiveTaxId === '')) {
    return { ok: false, error: 'Tax ID is required when vendor status is approved.' };
  }

  if (existingVendor && Object.keys(rawPatch).length === 0) {
    return { ok: false, error: 'Make at least one change before saving.' };
  }

  const parsed = UpdateVendorRequestSchema.safeParse(rawPatch);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid vendor update.' };
  }
  return { ok: true, payload: parsed.data };
}

export function parseSimilarVendorConflict(
  err: unknown,
): SimilarVendorConflictDetails | null {
  if (!(err instanceof ApiClientError) || err.code !== 'SIMILAR_VENDOR') {
    return null;
  }
  const parsed = SimilarVendorConflictDetailsSchema.safeParse(err.details);
  return parsed.success ? parsed.data : null;
}

export function parseDiscrepancyDetails(err: unknown): PoPrintedDiscrepancy[] {
  if (!(err instanceof ApiClientError) || err.code !== 'PRINTED_DISCREPANCY') {
    return [];
  }
  const parsed = PoDiscrepancyErrorDetailsSchema.safeParse(err.details);
  return parsed.success ? parsed.data.discrepancies : [];
}

/**
 * Initialize an editable PO review form from a transient extraction draft, leaving vendor
 * unselected and missing or ambiguous values blank.
 */
export function createPoReviewFormState(
  draft: PurchaseOrderExtractionDraft,
): PoReviewFormState {
  const rows: PoLineFormRow[] =
    draft.suggestions.line_items.length > 0
      ? draft.suggestions.line_items.map((item, idx) => {
          const rawLine = draft.extracted.line_items[idx];
          return {
            key: generateStableRowKey('line'),
            description: item.description,
            quantity: item.quantity ?? '',
            unitPrice: item.unit_price ?? '',
            printedAmount: item.printed_amount,
            rawPrinted: rawLine
              ? {
                  quantity: rawLine.quantity,
                  unitPrice: rawLine.unit_price,
                  amount: rawLine.amount,
                }
              : undefined,
          };
        })
      : [
          {
            key: generateStableRowKey('line'),
            description: '',
            quantity: '',
            unitPrice: '',
            printedAmount: null,
          },
        ];

  return {
    poReference: draft.suggestions.po_reference ?? '',
    vendorId: '',
    currency: draft.suggestions.currency ?? '',
    validFrom: draft.suggestions.valid_from_iso ?? '',
    validUntil: draft.suggestions.valid_until_iso ?? '',
    status: 'open',
    taxAmount: draft.suggestions.tax_amount ?? '',
    confirmTax: false,
    lineItems: rows,
    printedSubtotal: draft.suggestions.subtotal,
    printedTax: draft.suggestions.tax_amount,
    printedTotal: draft.suggestions.total,
  };
}

function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function isValidDecimalString(
  raw: string,
  maxDecimals: number,
  options: { allowZero: boolean; maxWhole?: number },
): boolean {
  const trimmed = raw.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match?.[1]) return false;
  const frac = match[2] ?? '';
  if (frac.length > maxDecimals) return false;

  const isZero = /^0+$/.test(match[1]) && /^0*$/.test(frac);
  if (!options.allowZero && isZero) return false;

  if (options.maxWhole !== undefined) {
    const wholeNum = Number(match[1]);
    if (!Number.isFinite(wholeNum) || wholeNum > options.maxWhole) return false;
    if (wholeNum === options.maxWhole && /[1-9]/.test(frac)) return false;
  }
  return true;
}

export function isIsoDateInPast(
  isoDate: string,
  todayIso: string = new Date().toISOString().slice(0, 10),
): boolean {
  if (!isValidIsoCalendarDate(isoDate)) return false;
  return isoDate < todayIso;
}

export function normalizePoReferenceInput(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^PO\s*(?:#|:)\s*/i, 'PO-')
    .replace(/[\s/._*]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Validate review inputs on the client cleanly without duplicating server floating-point math.
 */
export function buildCreatePoPayload(
  state: PoReviewFormState,
): { ok: true; payload: CreatePurchaseOrderRequest } | { ok: false; error: string } {
  const poRefRaw = state.poReference.trim();
  const normalizedRef = normalizePoReferenceInput(poRefRaw);
  const canonicalRef = normalizedRef.replace(/[^A-Z0-9]/g, '');
  if (!poRefRaw || !normalizedRef || !canonicalRef) {
    return { ok: false, error: 'Purchase order reference is required.' };
  }
  if (normalizedRef.length > PO_REFERENCE_MAX_LENGTH) {
    return {
      ok: false,
      error: `Normalized purchase order reference must be at most ${String(PO_REFERENCE_MAX_LENGTH)} characters.`,
    };
  }
  if (/[\\/?#%&\s]/.test(normalizedRef)) {
    return {
      ok: false,
      error: 'Purchase order reference contains unsupported separator characters.',
    };
  }
  if (!state.vendorId.trim()) {
    return { ok: false, error: 'Select a registered vendor before saving.' };
  }
  if (state.currency.trim().toUpperCase() !== 'USD') {
    return { ok: false, error: 'Confirm currency as USD before saving.' };
  }
  if (!isValidIsoCalendarDate(state.validFrom)) {
    return { ok: false, error: 'Enter a valid Valid from date (YYYY-MM-DD).' };
  }
  if (!isValidIsoCalendarDate(state.validUntil)) {
    return { ok: false, error: 'Enter a valid Valid until date (YYYY-MM-DD).' };
  }
  if (state.validFrom > state.validUntil) {
    return { ok: false, error: 'Valid from date cannot be after Valid until date.' };
  }
  if (state.lineItems.length === 0 || state.lineItems.length > 100) {
    return { ok: false, error: 'Include between 1 and 100 line items.' };
  }

  for (let i = 0; i < state.lineItems.length; i += 1) {
    const row = state.lineItems[i];
    if (!row) continue;
    const desc = row.description.trim();
    if (!desc || desc.length > 500) {
      return {
        ok: false,
        error: `Line ${String(i + 1)} description must be between 1 and 500 characters.`,
      };
    }
    if (!isValidDecimalString(row.quantity, 4, { allowZero: false, maxWhole: 1_000_000 })) {
      return {
        ok: false,
        error: `Line ${String(i + 1)} quantity must be positive (up to 1,000,000 with at most 4 decimal places).`,
      };
    }
    if (!isValidDecimalString(row.unitPrice, 4, { allowZero: false, maxWhole: 1_000_000 })) {
      return {
        ok: false,
        error: `Line ${String(i + 1)} unit price must be positive (up to 1,000,000 with at most 4 decimal places).`,
      };
    }
    if (
      row.printedAmount !== null &&
      row.printedAmount.trim().length > 0 &&
      !isValidDecimalString(row.printedAmount, 2, { allowZero: true, maxWhole: 1_000_000_000 })
    ) {
      return {
        ok: false,
        error: `Line ${String(i + 1)} printed amount must be a valid dollar amount with at most 2 decimal places.`,
      };
    }
  }

  if (!isValidDecimalString(state.taxAmount, 2, { allowZero: true, maxWhole: 1_000_000_000 })) {
    return {
      ok: false,
      error: 'Enter a valid non-negative tax amount with at most 2 decimal places (enter 0.00 if zero).',
    };
  }
  if (!state.confirmTax) {
    return {
      ok: false,
      error: 'Confirm the tax amount (including when tax is $0.00) before saving.',
    };
  }

  for (const [label, val] of [
    ['Printed subtotal', state.printedSubtotal],
    ['Printed tax', state.printedTax],
    ['Printed total', state.printedTotal],
  ] as const) {
    if (
      val !== null &&
      val.trim().length > 0 &&
      !isValidDecimalString(val, 2, { allowZero: true, maxWhole: 1_000_000_000 })
    ) {
      return {
        ok: false,
        error: `${label} must be a valid dollar amount with at most 2 decimal places.`,
      };
    }
  }

  const normalizeOptionalPrinted = (raw: string | null): string | null => {
    if (raw === null) return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const parsed = CreatePurchaseOrderRequestSchema.safeParse({
    po_reference: poRefRaw,
    vendor_id: state.vendorId.trim(),
    currency: 'USD',
    valid_from: state.validFrom,
    valid_until: state.validUntil,
    status: state.status,
    tax_amount: state.taxAmount.trim(),
    confirm_tax: true,
    line_items: state.lineItems.map((row) => ({
      description: row.description.trim(),
      quantity: row.quantity.trim(),
      unit_price: row.unitPrice.trim(),
      printed_amount: normalizeOptionalPrinted(row.printedAmount),
    })),
    printed_subtotal: normalizeOptionalPrinted(state.printedSubtotal),
    printed_tax: normalizeOptionalPrinted(state.printedTax),
    printed_total: normalizeOptionalPrinted(state.printedTotal),
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid purchase order fields.' };
  }

  return { ok: true, payload: parsed.data };
}
