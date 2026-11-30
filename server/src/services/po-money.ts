import type {
  CreatePurchaseOrderRequest,
  PoPrintedDiscrepancy,
  PurchaseOrderLineItem,
} from '@paypilot/shared';

export const PO_MAX_QUANTITY_DECIMALS = 4;
export const PO_MAX_UNIT_PRICE_DECIMALS = 4;
export const PO_MAX_MONEY_DECIMALS = 2;

export const MAX_PO_QUANTITY_E4 = 10_000_000_000n; // 1,000,000 * 10,000
export const MAX_PO_UNIT_PRICE_E4 = 10_000_000_000n; // 1,000,000 * 10,000
const CENT_DIVISOR = 1_000_000n;
const HALF_CENT_OFFSET = 500_000n;

export class PoMoneyValidationError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'PoMoneyValidationError';
    this.code = code;
    this.details = details;
  }
}

export interface CalculatedPurchaseOrderAmounts {
  lineItems: PurchaseOrderLineItem[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

/**
 * Parse a strict non-negative base-10 decimal string (e.g. "1234.50" or "2.125") into
 * a scaled BigInt without using floating-point arithmetic.
 */
export function parseDecimalStringToScaledBigInt(
  raw: string,
  maxDecimals: number,
  fieldLabel: string,
): bigint {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new PoMoneyValidationError('INVALID_DECIMAL', `${fieldLabel} is required`);
  }
  if (trimmed.startsWith('-')) {
    throw new PoMoneyValidationError('INVALID_DECIMAL', `${fieldLabel} cannot be negative`);
  }

  const normalized = trimmed.startsWith('+') ? trimmed.slice(1) : trimmed;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match?.[1]) {
    throw new PoMoneyValidationError(
      'INVALID_DECIMAL',
      `${fieldLabel} must be a valid decimal number`,
    );
  }

  const intPart = match[1];
  const fracPart = match[2] ?? '';
  if (fracPart.length > maxDecimals) {
    throw new PoMoneyValidationError(
      'INVALID_DECIMAL',
      `${fieldLabel} may have at most ${String(maxDecimals)} decimal places`,
    );
  }

  const paddedFrac = fracPart.padEnd(maxDecimals, '0');
  return BigInt(intPart) * 10n ** BigInt(maxDecimals) + BigInt(paddedFrac || '0');
}

/**
 * Normalize a printed quantity/unit-price/money string from extracted document text into a clean
 * canonical decimal string (stripping commas and unambiguous USD prefixes), or null if unparseable.
 */
export function parsePrintedNumericToDecimalString(
  raw: string | null | undefined,
  maxDecimals: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  candidate = candidate
    .replace(/^(?:USD|US\$|\$)\s*/i, '')
    .replace(/\s*(?:USD)$/i, '')
    .trim();

  if (candidate.startsWith('-')) {
    return null;
  }

  const withValidCommas = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/.exec(candidate);
  if (!withValidCommas?.[1]) {
    return null;
  }

  const intPart = withValidCommas[1].replace(/,/g, '').replace(/^0+(?=\d)/, '') || '0';
  const fracPart = withValidCommas[2] ?? '';
  if (fracPart.length > maxDecimals) {
    return null;
  }

  return fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;
}

/**
 * Parse a printed monetary string (allowing optional commas and $ / USD prefix) to integer cents.
 */
export function parsePrintedMoneyStringToCents(
  raw: string,
  fieldLabel: string,
): number {
  const decimalStr = parsePrintedNumericToDecimalString(raw, PO_MAX_MONEY_DECIMALS);
  if (decimalStr === null) {
    throw new PoMoneyValidationError(
      'INVALID_PRINTED_AMOUNT',
      `${fieldLabel} is not a valid monetary amount with at most 2 decimal places`,
    );
  }
  const centsBig = parseDecimalStringToScaledBigInt(
    decimalStr,
    PO_MAX_MONEY_DECIMALS,
    fieldLabel,
  );
  if (centsBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new PoMoneyValidationError(
      'AMOUNT_OUT_OF_RANGE',
      `${fieldLabel} exceeds supported monetary range`,
    );
  }
  return Number(centsBig);
}

/**
 * Compute integer line amount in cents from quantity_e4 and unit_price_e4 using exact BigInt
 * arithmetic with HALF UP rounding at 0.5 cents.
 */
export function calculateLineAmountCentsBigInt(
  quantityE4: bigint,
  unitPriceE4: bigint,
): bigint {
  const scaledProduct = quantityE4 * unitPriceE4; // scaled by 10^8 dollars = 10^6 cents
  return (scaledProduct + HALF_CENT_OFFSET) / CENT_DIVISOR;
}

/**
 * Compute authoritative subtotal, tax, and total cents cleanly in BigInt across large line sets.
 */
export function calculatePoTotalsBigInt(
  lineAmountCentsList: ReadonlyArray<bigint>,
  taxCents: bigint,
): { subtotalCents: bigint; taxCents: bigint; totalCents: bigint } {
  let subtotalCents = 0n;
  for (const amount of lineAmountCentsList) {
    subtotalCents += amount;
  }
  return {
    subtotalCents,
    taxCents,
    totalCents: subtotalCents + taxCents,
  };
}

function toSafeJsInt(value: bigint, label: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new PoMoneyValidationError(
      'AMOUNT_OUT_OF_RANGE',
      `${label} exceeds supported JavaScript safe integer range`,
    );
  }
  return Number(value);
}

/**
 * Authoritatively calculate line amounts, subtotal, tax, and total from decimal string inputs.
 */
export function calculatePurchaseOrderAmounts(
  input: Pick<CreatePurchaseOrderRequest, 'line_items' | 'tax_amount'>,
): CalculatedPurchaseOrderAmounts {
  const taxCentsBig = parseDecimalStringToScaledBigInt(
    input.tax_amount,
    PO_MAX_MONEY_DECIMALS,
    'Tax amount',
  );
  const taxCents = toSafeJsInt(taxCentsBig, 'Tax amount');

  const lineAmountBigInts: bigint[] = [];
  const lineItems: PurchaseOrderLineItem[] = input.line_items.map((item, idx) => {
    const lineNum = idx + 1;
    const qtyE4 = parseDecimalStringToScaledBigInt(
      item.quantity,
      PO_MAX_QUANTITY_DECIMALS,
      `Line ${String(lineNum)} quantity`,
    );
    if (qtyE4 <= 0n || qtyE4 > MAX_PO_QUANTITY_E4) {
      throw new PoMoneyValidationError(
        'INVALID_LINE_ITEM',
        `Line ${String(lineNum)} quantity must be greater than 0 and at most 1,000,000`,
      );
    }

    const unitPriceE4Big = parseDecimalStringToScaledBigInt(
      item.unit_price,
      PO_MAX_UNIT_PRICE_DECIMALS,
      `Line ${String(lineNum)} unit price`,
    );
    if (unitPriceE4Big <= 0n || unitPriceE4Big > MAX_PO_UNIT_PRICE_E4) {
      throw new PoMoneyValidationError(
        'INVALID_LINE_ITEM',
        `Line ${String(lineNum)} unit price must be greater than 0 and at most 1,000,000`,
      );
    }

    const amountCentsBig = calculateLineAmountCentsBigInt(qtyE4, unitPriceE4Big);
    lineAmountBigInts.push(amountCentsBig);

    return {
      line_number: lineNum,
      description: item.description.trim(),
      quantity: Number(qtyE4) / 10_000,
      unit_price_e4: toSafeJsInt(unitPriceE4Big, `Line ${String(lineNum)} unit price`),
      amount_cents: toSafeJsInt(amountCentsBig, `Line ${String(lineNum)} amount`),
    };
  });

  const totals = calculatePoTotalsBigInt(lineAmountBigInts, taxCentsBig);

  return {
    lineItems,
    subtotalCents: toSafeJsInt(totals.subtotalCents, 'Subtotal'),
    taxCents,
    totalCents: toSafeJsInt(totals.totalCents, 'Total'),
  };
}

/**
 * Compare optional printed line amounts, subtotal, tax, and total against calculated values
 * using the configured tax_rounding_tolerance_cents threshold.
 */
export function findPoPrintedDiscrepancies(
  input: Pick<
    CreatePurchaseOrderRequest,
    'line_items' | 'printed_subtotal' | 'printed_tax' | 'printed_total'
  >,
  calculated: CalculatedPurchaseOrderAmounts,
  toleranceCents: number,
): PoPrintedDiscrepancy[] {
  const discrepancies: PoPrintedDiscrepancy[] = [];
  const safeTolerance = Math.max(0, Math.trunc(toleranceCents));

  const checkComparison = (
    field: PoPrintedDiscrepancy['field'],
    lineIndex: number | null,
    label: string,
    printedRaw: string | null | undefined,
    calculatedCents: number,
  ): void => {
    if (printedRaw === null || printedRaw === undefined || printedRaw.trim().length === 0) {
      return;
    }
    const printedCents = parsePrintedMoneyStringToCents(printedRaw, `Printed ${label}`);
    const differenceCents = Math.abs(printedCents - calculatedCents);
    if (differenceCents > safeTolerance) {
      discrepancies.push({
        field,
        line_index: lineIndex,
        label,
        printed_cents: printedCents,
        calculated_cents: calculatedCents,
        difference_cents: differenceCents,
        tolerance_cents: safeTolerance,
      });
    }
  };

  input.line_items.forEach((line, idx) => {
    const calcLine = calculated.lineItems[idx];
    if (!calcLine) return;
    checkComparison(
      'line_amount',
      idx,
      `Line ${String(idx + 1)} amount`,
      line.printed_amount,
      calcLine.amount_cents,
    );
  });

  checkComparison(
    'subtotal',
    null,
    'subtotal',
    input.printed_subtotal,
    calculated.subtotalCents,
  );
  checkComparison('tax_amount', null, 'tax', input.printed_tax, calculated.taxCents);
  checkComparison('total', null, 'total', input.printed_total, calculated.totalCents);

  return discrepancies;
}
