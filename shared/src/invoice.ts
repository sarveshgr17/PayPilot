import { z } from 'zod';

/**
 * Helper schema for wrapped top-level extracted invoice fields.
 */
export function extractedFieldSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.object({
    value: valueSchema.nullable(),
    found: z.boolean(),
    confidence: z.number().min(0).max(1),
  });
}

export const ConsistencyEvidenceTypeSchema = z.enum([
  'conflicting_totals',
  'conflicting_dates',
  'written_vs_numeric_total',
]);

export const ConsistencyEvidenceSchema = z.object({
  type: ConsistencyEvidenceTypeSchema,
  printed_values: z.array(z.string()),
  excerpts: z.array(z.string()),
});

export const ExtractedLineItemSchema = z.object({
  description: z.string(),
  quantity: z.number().nullable(),
  unit_price: z.number().nullable(),
  amount: z.number(),
});

export const ExtractedInvoiceSchema = z.object({
  vendor_name: extractedFieldSchema(z.string()),
  vendor_address: extractedFieldSchema(z.string()),
  vendor_tax_id: extractedFieldSchema(z.string()),
  invoice_number: extractedFieldSchema(z.string()),
  invoice_date: extractedFieldSchema(z.string()),
  due_date: extractedFieldSchema(z.string()),
  currency: extractedFieldSchema(z.string()),
  subtotal: extractedFieldSchema(z.number()),
  tax_amount: extractedFieldSchema(z.number()),
  tax_rate: extractedFieldSchema(z.number()),
  total: extractedFieldSchema(z.number()),
  po_references: z.array(z.string()),
  line_items: z.array(ExtractedLineItemSchema),
  consistency_evidence: z.array(ConsistencyEvidenceSchema).default([]),
});

export const NormalisedLineItemSchema = ExtractedLineItemSchema.extend({
  description_norm: z.string(),
  unit_price_e4: z.number().int().nullable(),
  amount_cents: z.number().int(),
});

export const ConsistencyFindingSchema = z.object({
  type: ConsistencyEvidenceTypeSchema,
  verified: z.boolean(),
  detail: z.string(),
  printed_values: z.array(z.string()),
  excerpts: z.array(z.string()),
});

export const NormalisedInvoiceSchema = ExtractedInvoiceSchema.extend({
  subtotal_cents: z.number().int().nullable(),
  tax_cents: z.number().int().nullable(),
  total_cents: z.number().int().nullable(),
  line_items: z.array(NormalisedLineItemSchema),
  vendor_name_norm: z.string().nullable(),
  vendor_tax_id_norm: z.string().nullable(),
  invoice_number_norm: z.string().nullable(),
  po_reference_norm: z.string().nullable(),
  po_references_norm: z.array(z.string()),
  currency_iso: z.string().nullable(),
  invoice_date_iso: z.string().nullable(),
  invoice_date_ambiguous: z.boolean(),
  due_date_iso: z.string().nullable(),
  due_date_ambiguous: z.boolean(),
  notes: z.array(z.string()),
  consistency_findings: z.array(ConsistencyFindingSchema),
});

export type ConsistencyEvidenceType = z.infer<typeof ConsistencyEvidenceTypeSchema>;
export type ConsistencyEvidence = z.infer<typeof ConsistencyEvidenceSchema>;
export type ExtractedLineItem = z.infer<typeof ExtractedLineItemSchema>;
export type ExtractedInvoice = z.infer<typeof ExtractedInvoiceSchema>;
export type NormalisedLineItem = z.infer<typeof NormalisedLineItemSchema>;
export type ConsistencyFinding = z.infer<typeof ConsistencyFindingSchema>;
export type NormalisedInvoice = z.infer<typeof NormalisedInvoiceSchema>;
