import { z } from 'zod';
import {
  PurchaseOrderStatusSchema,
  PurchaseOrderWithBalanceSchema,
  VendorSchema,
  VendorStatusSchema,
} from './entities.js';

export const PO_REFERENCE_MAX_LENGTH = 64;

export const CreateVendorRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Vendor name must be between 2 and 200 characters')
    .max(200, 'Vendor name must be between 2 and 200 characters'),
  aliases: z
    .array(
      z
        .string()
        .trim()
        .min(2, 'Each alias must be between 2 and 200 characters')
        .max(200, 'Each alias must be between 2 and 200 characters'),
    )
    .max(10, 'At most 10 aliases are allowed')
    .optional()
    .default([]),
  tax_id: z.string().trim().nullable().optional(),
  status: VendorStatusSchema,
  confirm_similar: z.boolean().optional().default(false),
});

export const VendorConflictDetailsSchema = z.object({
  field: z.enum(['name', 'aliases', 'tax_id']),
  conflicting_vendor_id: z.string(),
  conflicting_vendor_name: z.string(),
});

export const SimilarVendorConflictDetailsSchema = z.object({
  closest_vendor: z.object({
    id: z.string(),
    name: z.string(),
    status: VendorStatusSchema,
  }),
  score: z.number().min(0).max(1),
  matched_via: z.enum(['name', 'alias']),
});

export const CreateVendorResponseSchema = z.object({
  vendor: VendorSchema,
});

export const CreatePurchaseOrderLineItemInputSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, 'Line item description is required')
    .max(500, 'Line item description must be at most 500 characters'),
  quantity: z.string().trim().min(1, 'Line item quantity is required'),
  unit_price: z.string().trim().min(1, 'Line item unit price is required'),
  printed_amount: z.string().trim().min(1).nullable().optional(),
});

export const PoDiscrepancyFieldSchema = z.enum([
  'line_amount',
  'subtotal',
  'tax_amount',
  'total',
]);

export const PoPrintedDiscrepancySchema = z.object({
  field: PoDiscrepancyFieldSchema,
  line_index: z.number().int().nonnegative().nullable(),
  label: z.string(),
  printed_cents: z.number().int(),
  calculated_cents: z.number().int(),
  difference_cents: z.number().int(),
  tolerance_cents: z.number().int().nonnegative(),
});

export const PoDiscrepancyErrorDetailsSchema = z.object({
  discrepancies: z.array(PoPrintedDiscrepancySchema),
});

export const CreatePurchaseOrderRequestSchema = z.object({
  po_reference: z.string().trim().min(1, 'Purchase order reference is required'),
  vendor_id: z.string().trim().min(1, 'A registered vendor must be selected'),
  currency: z.string().trim().min(1, 'Currency is required'),
  valid_from: z.string().trim().min(1, 'Valid from date is required'),
  valid_until: z.string().trim().min(1, 'Valid until date is required'),
  status: PurchaseOrderStatusSchema.default('open'),
  tax_amount: z.string().trim().min(1, 'Tax amount is required'),
  confirm_tax: z.boolean(),
  line_items: z
    .array(CreatePurchaseOrderLineItemInputSchema)
    .min(1, 'At least 1 line item is required')
    .max(100, 'At most 100 line items are allowed'),
  printed_subtotal: z.string().trim().min(1).nullable().optional(),
  printed_tax: z.string().trim().min(1).nullable().optional(),
  printed_total: z.string().trim().min(1).nullable().optional(),
});

export const CreatePurchaseOrderResponseSchema = z.object({
  purchase_order: PurchaseOrderWithBalanceSchema,
});

export type CreateVendorRequest = z.infer<typeof CreateVendorRequestSchema>;
export type VendorConflictDetails = z.infer<typeof VendorConflictDetailsSchema>;
export type SimilarVendorConflictDetails = z.infer<typeof SimilarVendorConflictDetailsSchema>;
export type CreateVendorResponse = z.infer<typeof CreateVendorResponseSchema>;
export type CreatePurchaseOrderLineItemInput = z.infer<
  typeof CreatePurchaseOrderLineItemInputSchema
>;
export type PoDiscrepancyField = z.infer<typeof PoDiscrepancyFieldSchema>;
export type PoPrintedDiscrepancy = z.infer<typeof PoPrintedDiscrepancySchema>;
export type PoDiscrepancyErrorDetails = z.infer<typeof PoDiscrepancyErrorDetailsSchema>;
export type CreatePurchaseOrderRequest = z.infer<typeof CreatePurchaseOrderRequestSchema>;
export type CreatePurchaseOrderResponse = z.infer<typeof CreatePurchaseOrderResponseSchema>;
