import { ExtractedPurchaseOrderSchema } from '@paypilot/shared';
import { z } from 'zod';

export const PO_EXTRACTION_VERSION = 'po-v1';

export const PO_EXTRACTION_SYSTEM_INSTRUCTION = `You are a high-precision Accounts Payable purchase order field extractor.
Extract only fields explicitly printed on the uploaded PDF document and return strict JSON conforming to the provided schema.
Never infer, calculate, or fabricate missing values, and never substitute an unrelated order date or issue date for validity dates.`;

export const PO_EXTRACTION_PROMPT = `Extract all purchase order fields from this PDF into the required JSON schema.

Strict rules:
1. Extract only information explicitly printed on the document. Never guess, infer, or compute missing fields. If a scalar field is missing or illegible, return { value: null, found: false, confidence: 0 }.
2. For all scalar header fields (po_reference, supplier_name, currency, valid_from, valid_until, subtotal, tax_amount, total), return exact printed text as string or null. Confidence is an advisory score from 0 to 1.
3. Preserve exact printed date strings (such as "2026-11-10", "Nov 10, 2026", or "04/05/2026"). Never reformat dates or guess MM/DD vs DD/MM order.
4. Populate valid_from and valid_until ONLY when explicit validity / effective / expiration dates are printed. Never infer validity dates from an issue date, order date, delivery date, or payment terms.
5. Preserve exact printed monetary strings and currency indicators (such as "$1,200.00", "USD", "$"). Never assume USD when currency is missing, and never calculate missing subtotal, tax_amount, total, quantity, unit_price, or line amount.
6. For each row in line_items, extract exact printed strings (or null if missing/illegible) for description, quantity, unit_price, and amount.
7. Set document_type to "purchase_order" if this is a purchase order, "invoice" if it is an invoice or bill, "other" for another document kind, or "unclear" if unreadable or uncertain.`;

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
 * Derive a Gemini-compatible JSON Schema from ExtractedPurchaseOrderSchema.
 */
export function buildPoExtractionJsonSchema(): Record<string, unknown> {
  const raw = z.toJSONSchema(ExtractedPurchaseOrderSchema) as Record<string, unknown>;
  return stripDisallowedSchemaKeys(raw) as Record<string, unknown>;
}

/**
 * Retry prompt appending Zod/JSON schema issues for a second Gemini extraction attempt.
 */
export function buildPoExtractionRetryPrompt(validationError: string): string {
  return `${PO_EXTRACTION_PROMPT}

PREVIOUS OUTPUT FAILED VALIDATION:
${validationError}

Fix every structural/type issue above and return strictly valid JSON matching the schema. Do not invent or calculate values for missing fields.`;
}
