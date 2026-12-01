import { z } from 'zod';
import { VendorStatusSchema } from './entities.js';

export const PoDocumentTypeSchema = z.enum([
  'purchase_order',
  'invoice',
  'other',
  'unclear',
]);

export const PoExtractedFieldSchema = z.object({
  value: z.string().nullable(),
  found: z.boolean(),
  confidence: z.number().min(0).max(1),
});

export const ExtractedPurchaseOrderLineItemSchema = z.object({
  description: z.string().nullable(),
  quantity: z.string().nullable(),
  unit_price: z.string().nullable(),
  amount: z.string().nullable(),
});

export const ExtractedPurchaseOrderSchema = z.object({
  document_type: PoDocumentTypeSchema,
  po_reference: PoExtractedFieldSchema,
  supplier_name: PoExtractedFieldSchema,
  currency: PoExtractedFieldSchema,
  valid_from: PoExtractedFieldSchema,
  valid_until: PoExtractedFieldSchema,
  subtotal: PoExtractedFieldSchema,
  tax_amount: PoExtractedFieldSchema,
  total: PoExtractedFieldSchema,
  line_items: z.array(ExtractedPurchaseOrderLineItemSchema),
});

export const PoDraftVendorSuggestionSchema = z.object({
  vendor_id: z.string(),
  vendor_name: z.string(),
  status: VendorStatusSchema,
  score: z.number().min(0).max(1),
  matched_via: z.enum(['name', 'alias']),
});

export const PoDraftLineItemSuggestionSchema = z.object({
  description: z.string(),
  quantity: z.string().nullable(),
  unit_price: z.string().nullable(),
  printed_amount: z.string().nullable(),
});

export const PurchaseOrderExtractionDraftSchema = z.object({
  file_name: z.string(),
  sha256: z.string(),
  page_count: z.number().int().positive(),
  model: z.string(),
  cache_hit: z.boolean(),
  extraction_version: z.string(),
  document_type: PoDocumentTypeSchema,
  warnings: z.array(z.string()),
  extracted: ExtractedPurchaseOrderSchema,
  suggestions: z.object({
    po_reference: z.string().nullable(),
    currency: z.literal('USD').nullable(),
    valid_from_iso: z.string().nullable(),
    valid_from_ambiguous: z.boolean(),
    valid_until_iso: z.string().nullable(),
    valid_until_ambiguous: z.boolean(),
    subtotal: z.string().nullable(),
    tax_amount: z.string().nullable(),
    total: z.string().nullable(),
    line_items: z.array(PoDraftLineItemSuggestionSchema),
    suggested_vendors: z.array(PoDraftVendorSuggestionSchema),
  }),
});

export const ExtractPurchaseOrderResponseSchema = z.object({
  draft: PurchaseOrderExtractionDraftSchema,
});

export type PoDocumentType = z.infer<typeof PoDocumentTypeSchema>;
export type PoExtractedField = z.infer<typeof PoExtractedFieldSchema>;
export type ExtractedPurchaseOrderLineItem = z.infer<
  typeof ExtractedPurchaseOrderLineItemSchema
>;
export type ExtractedPurchaseOrder = z.infer<typeof ExtractedPurchaseOrderSchema>;
export type PoDraftVendorSuggestion = z.infer<typeof PoDraftVendorSuggestionSchema>;
export type PoDraftLineItemSuggestion = z.infer<typeof PoDraftLineItemSuggestionSchema>;
export type PurchaseOrderExtractionDraft = z.infer<typeof PurchaseOrderExtractionDraftSchema>;
export type ExtractPurchaseOrderResponse = z.infer<typeof ExtractPurchaseOrderResponseSchema>;
