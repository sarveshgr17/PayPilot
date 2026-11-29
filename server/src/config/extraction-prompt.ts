import { ExtractedInvoiceSchema } from '@paypilot/shared';
import { z } from 'zod';

export const EXTRACTION_VERSION = 'v1';

export const EXTRACTION_SYSTEM_INSTRUCTION = `You are a high-precision Accounts Payable invoice field extractor.
Extract only fields that are explicitly printed on the invoice PDF and return valid JSON conforming to the provided schema.
Never decide approval, rejection, or risk outcomes.`;

export const EXTRACTION_PROMPT = `Extract all invoice fields from this PDF into the required JSON schema.

Strict rules:
1. Extract only what is printed on the document. Never infer, calculate, or guess missing values. If a field is absent or illegible, return { value: null, found: false, confidence: 0 }.
2. For invoice_date and due_date, return the exact printed date string (e.g. "2026-11-10", "Nov 10, 2026", or "04/05/2026"). Do not reformat or guess MM/DD vs DD/MM ordering.
3. Return invoice_number only when explicitly labelled as an invoice number. Never substitute a purchase order number when an invoice number is missing.
4. Populate po_references with every distinct PO number explicitly printed anywhere on the document rather than silently picking one. Use [] if no PO number is printed.
5. For currency, return only the explicitly printed currency code or symbol (e.g. "USD", "$", "EUR", "€", "GBP", "£", "INR", "₹"). Never assume or infer USD when absent.
6. For each line item, copy description verbatim, keep quantity or unit_price as null if absent on the invoice, and extract printed line amount.
7. Populate consistency_evidence only when exact printed candidate values appear contradictory (conflicting_totals, conflicting_dates, written_vs_numeric_total), including short verbatim excerpts. Never invent contradictions from low scan quality or low confidence; return [] when no contradiction is printed.`;

function stripDisallowedSchemaKeys(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripDisallowedSchemaKeys);
  }
  if (typeof node === 'object' && node !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === '$schema' || key === 'default') {
        continue;
      }
      out[key] = stripDisallowedSchemaKeys(value);
    }
    return out;
  }
  return node;
}

/**
 * Derive a Gemini-compatible JSON Schema from ExtractedInvoiceSchema (stripping
 * unsupported metadata keys such as $schema and default that responseJsonSchema omits).
 */
export function buildExtractionJsonSchema(): Record<string, unknown> {
  const raw = z.toJSONSchema(ExtractedInvoiceSchema) as Record<string, unknown>;
  return stripDisallowedSchemaKeys(raw) as Record<string, unknown>;
}

/**
 * Append Zod/JSON parsing failure details when retrying extraction once.
 */
export function buildExtractionRetryPrompt(validationError: string): string {
  return `${EXTRACTION_PROMPT}

PREVIOUS OUTPUT FAILED VALIDATION:
${validationError}

Fix every structural/type issue above and return strictly valid JSON matching the schema. Do not invent values for missing fields.`;
}
