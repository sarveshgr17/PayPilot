import {
  NormalisedInvoiceSchema,
  type ConsistencyEvidence,
  type ConsistencyFinding,
  type ExtractedInvoice,
  type NormalisedInvoice,
} from '@paypilot/shared';
import { normalizeVendorName } from '../services/vendor-similarity.js';

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SCALE_NUMBERS: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  million: 1_000_000,
};

const VALID_ISO_4217_CURRENCIES: ReadonlySet<string> = new Set(
  Intl.supportedValuesOf('currency'),
);

const DIRECT_SYMBOL_CURRENCY_MAP: Readonly<Record<string, string>> = {
  $: 'USD',
  US$: 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '₹': 'INR',
  RS: 'INR',
  'RS.': 'INR',
  C$: 'CAD',
  CA$: 'CAD',
  A$: 'AUD',
  AU$: 'AUD',
};

const CODE_COMPATIBLE_SYMBOLS: Readonly<Record<string, ReadonlyArray<string>>> = {
  USD: ['$'],
  EUR: ['€'],
  GBP: ['£'],
  INR: ['₹', 'RS', 'RS.'],
  CAD: ['$', 'C$', 'CA$'],
  AUD: ['$', 'A$', 'AU$'],
};

export function normalizeDescription(description: string): string {
  return description
    .trim()
    .toLowerCase()
    .replace(/[.,'"/\\()&!?:;\-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalAlnum(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function trimField<T>(field: { value: T | null; found: boolean; confidence: number }): {
  value: T | null;
  found: boolean;
  confidence: number;
} {
  if (typeof field.value === 'string') {
    const trimmed = field.value.trim();
    if (trimmed.length === 0) {
      return { value: null, found: false, confidence: field.confidence };
    }
    return {
      value: trimmed as unknown as T,
      found: field.found,
      confidence: field.confidence,
    };
  }
  return { ...field };
}

/**
 * Deterministically scale a finite decimal number to a rounded integer (round half away from zero)
 * using its canonical base-10 decimal representation to avoid IEEE-754 half-cent drift (e.g. 1.005 -> 101).
 */
export function roundScaledDecimal(
  value: number | null,
  decimals: number,
): number | null {
  if (value === null || !Number.isFinite(value)) {
    return null;
  }
  if (value === 0) {
    return 0;
  }

  const sign = value < 0 ? -1 : 1;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(
    value.toString(),
  );
  if (!match) {
    return Math.round(value * 10 ** decimals);
  }

  const intPart = match[2] ?? '0';
  const fracPart = match[3] ?? '';
  const expPart = match[4] ? Number(match[4]) : 0;
  const digits = `${intPart}${fracPart}`;
  const shift = expPart - fracPart.length + decimals;

  let roundedMagnitude: number;
  if (shift >= 0) {
    roundedMagnitude = Number(`${digits}${'0'.repeat(shift)}`);
  } else {
    const fracDigitsCount = -shift;
    const padded = digits.padStart(fracDigitsCount + 1, '0');
    const splitIndex = padded.length - fracDigitsCount;
    const wholeDigits = padded.slice(0, splitIndex);
    const firstDroppedDigit = Number(padded[splitIndex] ?? '0');
    const increment = firstDroppedDigit >= 5 ? 1 : 0;
    roundedMagnitude = Number(wholeDigits) + increment;
  }

  if (roundedMagnitude === 0) {
    return 0;
  }
  return sign * roundedMagnitude;
}

/**
 * Deterministically convert an extracted numeric monetary amount to integer cents.
 */
export function toIntegerCents(value: number | null): number | null {
  return roundScaledDecimal(value, 2);
}

function moneyToCents(field: { value: number | null; found: boolean }): number | null {
  if (!field.found) {
    return null;
  }
  return toIntegerCents(field.value);
}

function formatValidIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${String(year)}-${mm}-${dd}`;
}

/**
 * Parse a printed date string deterministically per spec.md Section 5 (normalisation).
 * Any numeric date with both components <= 12 (including equal components like 05/05/2026)
 * is treated as ambiguous (iso = null, ambiguous = true).
 */
export function parseDeterministicDate(
  raw: string | null,
  found: boolean,
): { iso: string | null; ambiguous: boolean } {
  if (!found || raw === null) {
    return { iso: null, ambiguous: false };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { iso: null, ambiguous: false };
  }

  // 1. ISO YYYY-MM-DD or unambiguous YYYY/MM/DD
  const isoMatch = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    const iso = formatValidIsoDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3]),
    );
    return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
  }

  // 2. Named month formats: "Nov 10, 2026", "Nov 10th, 2026", "10th Nov 2026", "2026-Nov-10"
  const mdyNamed = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(trimmed);
  if (mdyNamed) {
    const month = MONTH_MAP[mdyNamed[1]?.toLowerCase() ?? ''];
    if (month !== undefined) {
      const iso = formatValidIsoDate(Number(mdyNamed[3]), month, Number(mdyNamed[2]));
      return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
    }
  }

  const dmyNamed =
    /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]+)\.?,?[\s-]+(\d{4})$/i.exec(trimmed);
  if (dmyNamed) {
    const month = MONTH_MAP[dmyNamed[2]?.toLowerCase() ?? ''];
    if (month !== undefined) {
      const iso = formatValidIsoDate(Number(dmyNamed[3]), month, Number(dmyNamed[1]));
      return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
    }
  }

  const ymdNamed =
    /^(\d{4})[\s-]+([A-Za-z]+)[\s-]+(\d{1,2})(?:st|nd|rd|th)?$/i.exec(trimmed);
  if (ymdNamed) {
    const month = MONTH_MAP[ymdNamed[2]?.toLowerCase() ?? ''];
    if (month !== undefined) {
      const iso = formatValidIsoDate(Number(ymdNamed[1]), month, Number(ymdNamed[3]));
      return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
    }
  }

  // 3. Numeric A/B/YYYY or A-B-YYYY (only unambiguous when one component > 12)
  const numericMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (numericMatch) {
    const a = Number(numericMatch[1]);
    const b = Number(numericMatch[2]);
    const year = Number(numericMatch[3]);

    if (a <= 12 && b <= 12) {
      return { iso: null, ambiguous: true };
    }
    if (a > 12 && b >= 1 && b <= 12) {
      const iso = formatValidIsoDate(year, b, a);
      return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
    }
    if (b > 12 && a >= 1 && a <= 12) {
      const iso = formatValidIsoDate(year, a, b);
      return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
    }
    return { iso: null, ambiguous: true };
  }

  return { iso: null, ambiguous: true };
}

/**
 * Normalize invoice number per spec.md: uppercase, strip whitespace & (-, /, ., *),
 * and strip leading zeros from the final run of digits only.
 */
export function normalizeInvoiceNumber(raw: string | null, found: boolean): string | null {
  if (!found || raw === null) {
    return null;
  }
  const compact = raw
    .trim()
    .toUpperCase()
    .replace(/[\s\-/.*]+/g, '');

  if (compact.length === 0) {
    return null;
  }

  return compact.replace(/(\d+)$/, (digits) => digits.replace(/^0+(?=\d)/, ''));
}

/**
 * Normalize a PO reference preserving meaningful digits and standard hyphenation.
 */
export function normalizePoReference(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^PO\s*(?:#|:)\s*/i, 'PO-')
    .replace(/[\s/._*]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Normalize valid ISO 4217 currency codes, recognized symbols, and unambiguous
 * code-plus-symbol pairs without inferring a missing or unknown currency.
 */
export function normalizeCurrency(raw: string | null, found: boolean): string | null {
  if (!found || raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const upper = trimmed.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper)) {
    return VALID_ISO_4217_CURRENCIES.has(upper) ? upper : null;
  }

  const directSymbolMatch = DIRECT_SYMBOL_CURRENCY_MAP[upper];
  if (directSymbolMatch) {
    return directSymbolMatch;
  }

  const suffixMatch = /^([A-Z]{3})\s*(?:\(\s*([^()]+?)\s*\)|([^()\s]+))$/.exec(upper);
  const prefixMatch = /^(?:\(\s*([^()]+?)\s*\)|([^()\s]+))\s*([A-Z]{3})$/.exec(upper);
  const code = suffixMatch?.[1] ?? prefixMatch?.[3] ?? null;
  const symbolToken = (
    suffixMatch?.[2] ??
    suffixMatch?.[3] ??
    prefixMatch?.[1] ??
    prefixMatch?.[2] ??
    ''
  ).trim();

  if (code !== null && VALID_ISO_4217_CURRENCIES.has(code)) {
    const allowedSymbols = CODE_COMPATIBLE_SYMBOLS[code];
    if (allowedSymbols?.includes(symbolToken)) {
      return code;
    }
  }

  return null;
}

function parseNumericMoneyStringToCents(raw: string): number | null {
  const withoutCurrencyTokens = raw
    .replace(/(?<![A-Za-z])([A-Za-z]{3})(?![A-Za-z])/g, (token) =>
      VALID_ISO_4217_CURRENCIES.has(token.toUpperCase()) ? '' : token,
    )
    .trim();
  const cleaned = withoutCurrencyTokens.replace(/[$€£₹,\s]/g, '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }
  return toIntegerCents(Number(cleaned));
}

function parseEnglishIntegerWords(tokens: string[]): number | null {
  if (tokens.length === 0) return null;
  let total = 0;
  let current = 0;
  let sawToken = false;

  for (const token of tokens) {
    if (token === 'and') {
      continue;
    }
    const base = WORD_NUMBERS[token];
    if (base !== undefined) {
      current += base;
      sawToken = true;
      continue;
    }
    if (token === 'hundred') {
      if (current === 0) return null;
      current *= 100;
      sawToken = true;
      continue;
    }
    const scale = SCALE_NUMBERS[token];
    if (scale !== undefined && scale >= 1000) {
      if (current === 0) return null;
      total += current * scale;
      current = 0;
      sawToken = true;
      continue;
    }
    return null;
  }

  return sawToken ? total + current : null;
}

/**
 * Deterministic parser for common English written currency strings (e.g.
 * "Four thousand dollars and zero cents" or "One hundred twenty-five and 50/100 dollars").
 * Returns null whenever any token is unrecognized so unparseable text warns instead of failing.
 */
export function parseEnglishCurrencyToCents(raw: string): number | null {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/-/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\bonly\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.length === 0) return null;

  // Handle "X and NN/100 dollars"
  const fractionMatch = /^(.+?)\s+and\s+(\d{1,2})\/100(?:\s+dollars?)?$/.exec(normalized);
  if (fractionMatch) {
    const wholeTokens = (fractionMatch[1] ?? '').split(' ').filter(Boolean);
    const whole = parseEnglishIntegerWords(wholeTokens);
    const cents = Number(fractionMatch[2]);
    if (whole === null || !Number.isInteger(cents) || cents < 0 || cents >= 100) {
      return null;
    }
    return whole * 100 + cents;
  }

  // Handle "<words> dollars [and <words> cents]"
  const centsSplit = normalized.split(/\bdollars?\b/);
  if (centsSplit.length > 2) return null;

  const dollarTokens = (centsSplit[0] ?? '').trim().split(' ').filter(Boolean);
  const whole = parseEnglishIntegerWords(dollarTokens);
  if (whole === null) return null;

  if (centsSplit.length === 1 || !(centsSplit[1] ?? '').trim()) {
    return whole * 100;
  }

  const tail = (centsSplit[1] ?? '').trim();
  const centsMatch = /^(?:and\s+)?(.+?)\s+cents?$/.exec(tail);
  if (!centsMatch) return null;

  const centsTokens = (centsMatch[1] ?? '').trim().split(' ').filter(Boolean);
  const cents = parseEnglishIntegerWords(centsTokens);
  if (cents === null || cents < 0 || cents >= 100) {
    return null;
  }
  return whole * 100 + cents;
}

function verifyConsistencyEvidence(
  evidenceList: ReadonlyArray<ConsistencyEvidence>,
  extractedTotalCents: number | null,
): ConsistencyFinding[] {
  return evidenceList.map((ev) => {
    if (ev.type === 'conflicting_totals') {
      const parsedCents = new Set<number>();
      for (const value of ev.printed_values) {
        const cents = parseNumericMoneyStringToCents(value);
        if (cents !== null) parsedCents.add(cents);
      }
      const verified = parsedCents.size >= 2;
      return {
        type: ev.type,
        verified,
        detail: verified
          ? `Verified conflicting printed total values: ${ev.printed_values.join(' vs ')}`
          : `Unverified total conflict evidence (${ev.printed_values.join(', ')})`,
        printed_values: [...ev.printed_values],
        excerpts: [...ev.excerpts],
      };
    }

    if (ev.type === 'conflicting_dates') {
      const parsedDates = new Set<string>();
      for (const value of ev.printed_values) {
        const parsed = parseDeterministicDate(value, true);
        if (parsed.iso !== null) parsedDates.add(parsed.iso);
      }
      const verified = parsedDates.size >= 2;
      return {
        type: ev.type,
        verified,
        detail: verified
          ? `Verified conflicting printed date values: ${ev.printed_values.join(' vs ')}`
          : `Unverified date conflict evidence (${ev.printed_values.join(', ')})`,
        printed_values: [...ev.printed_values],
        excerpts: [...ev.excerpts],
      };
    }

    // written_vs_numeric_total
    let numericCents: number | null = null;
    let writtenCents: number | null = null;

    for (const value of ev.printed_values) {
      const asNumeric = parseNumericMoneyStringToCents(value);
      if (asNumeric !== null) {
        numericCents = asNumeric;
        continue;
      }
      const asWords = parseEnglishCurrencyToCents(value);
      if (asWords !== null) {
        writtenCents = asWords;
      }
    }

    if (numericCents === null) {
      numericCents = extractedTotalCents;
    }

    const verified =
      writtenCents !== null && numericCents !== null && writtenCents !== numericCents;

    return {
      type: ev.type,
      verified,
      detail: verified
        ? `Written total (${String(writtenCents)} cents) differs from numeric total (${String(numericCents)} cents)`
        : 'Written vs numeric total could not be deterministically confirmed as a mismatch',
      printed_values: [...ev.printed_values],
      excerpts: [...ev.excerpts],
    };
  });
}

/**
 * Stage 3 deterministic normalisation: converts ExtractedInvoice into NormalisedInvoice
 * using integer cents, scaled e4 unit prices, unambiguous ISO dates, and canonical IDs.
 */
export function normaliseInvoice(extracted: ExtractedInvoice): NormalisedInvoice {
  const notes: string[] = [];

  const vendorName = trimField(extracted.vendor_name);
  const vendorAddress = trimField(extracted.vendor_address);
  const vendorTaxId = trimField(extracted.vendor_tax_id);
  let invoiceNumber = trimField(extracted.invoice_number);
  const invoiceDate = trimField(extracted.invoice_date);
  const dueDate = trimField(extracted.due_date);
  const currency = trimField(extracted.currency);
  const subtotal = trimField(extracted.subtotal);
  const taxAmount = trimField(extracted.tax_amount);
  const taxRate = trimField(extracted.tax_rate);
  const total = trimField(extracted.total);

  const subtotalCents = moneyToCents(subtotal);
  const taxCents = moneyToCents(taxAmount);
  const totalCents = moneyToCents(total);

  const normalisedLines = extracted.line_items.map((item) => {
    const trimmedDesc = item.description.trim();
    return {
      description: trimmedDesc,
      quantity: item.quantity,
      unit_price: item.unit_price,
      amount: item.amount,
      description_norm: normalizeDescription(trimmedDesc),
      unit_price_e4: roundScaledDecimal(item.unit_price, 4),
      amount_cents: toIntegerCents(item.amount) ?? Number.NaN,
    };
  });

  const vendorNameNorm =
    vendorName.found && vendorName.value !== null
      ? normalizeVendorName(vendorName.value) || null
      : null;

  const taxIdClean =
    vendorTaxId.found && vendorTaxId.value !== null
      ? vendorTaxId.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
      : '';
  const vendorTaxIdNorm = taxIdClean.length > 0 ? taxIdClean : null;

  // Deduplicate po_references preserving order via canonical alphanumeric key
  const seenPoCanonical = new Set<string>();
  const poReferencesNorm: string[] = [];
  for (const rawPo of extracted.po_references) {
    const normPo = normalizePoReference(rawPo);
    const key = canonicalAlnum(normPo);
    if (key.length === 0 || seenPoCanonical.has(key)) {
      continue;
    }
    seenPoCanonical.add(key);
    poReferencesNorm.push(normPo);
  }

  const poReferenceNorm =
    poReferencesNorm.length === 1 ? (poReferencesNorm[0] ?? null) : null;

  let invoiceNumberNorm = normalizeInvoiceNumber(
    invoiceNumber.value,
    invoiceNumber.found,
  );

  // PO-collision guard: never treat a matched PO reference as the invoice number
  if (invoiceNumberNorm !== null) {
    const invCanonical = canonicalAlnum(invoiceNumberNorm);
    const collided = poReferencesNorm.some(
      (poRef) =>
        canonicalAlnum(poRef) === invCanonical ||
        normalizeInvoiceNumber(poRef, true) === invoiceNumberNorm,
    );
    if (collided) {
      invoiceNumber = {
        ...invoiceNumber,
        found: false,
      };
      invoiceNumberNorm = null;
      notes.push('invoice_number matched PO reference');
    }
  }

  const invoiceDateParsed = parseDeterministicDate(
    invoiceDate.value,
    invoiceDate.found,
  );
  const dueDateParsed = parseDeterministicDate(dueDate.value, dueDate.found);
  const currencyIso = normalizeCurrency(currency.value, currency.found);

  const consistencyFindings = verifyConsistencyEvidence(
    extracted.consistency_evidence,
    totalCents,
  );

  return NormalisedInvoiceSchema.parse({
    vendor_name: vendorName,
    vendor_address: vendorAddress,
    vendor_tax_id: vendorTaxId,
    invoice_number: invoiceNumber,
    invoice_date: invoiceDate,
    due_date: dueDate,
    currency,
    subtotal,
    tax_amount: taxAmount,
    tax_rate: taxRate,
    total,
    po_references: extracted.po_references.map((p) => p.trim()).filter(Boolean),
    line_items: normalisedLines,
    consistency_evidence: extracted.consistency_evidence,
    subtotal_cents: subtotalCents,
    tax_cents: taxCents,
    total_cents: totalCents,
    vendor_name_norm: vendorNameNorm,
    vendor_tax_id_norm: vendorTaxIdNorm,
    invoice_number_norm: invoiceNumberNorm,
    po_reference_norm: poReferenceNorm,
    po_references_norm: poReferencesNorm,
    currency_iso: currencyIso,
    invoice_date_iso: invoiceDateParsed.iso,
    invoice_date_ambiguous: invoiceDateParsed.ambiguous,
    due_date_iso: dueDateParsed.iso,
    due_date_ambiguous: dueDateParsed.ambiguous,
    notes,
    consistency_findings: consistencyFindings,
  });
}
