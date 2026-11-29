import { z } from 'zod';
import {
  ExtractedInvoiceSchema,
  NormalisedInvoiceSchema,
} from './invoice.js';
import {
  BilledLineSchema,
  DecisionReasonSchema,
  DecisionSchema,
  RuleResultSchema,
  RunOriginSchema,
  RunStatusSchema,
  StageNameSchema,
  StageOutputSchema,
  StageStatusSchema,
} from './pipeline.js';

export const VendorStatusSchema = z.enum(['approved', 'blocked']);

export const VendorSchema = z.object({
  id: z.string(),
  name: z.string(),
  normalized_name: z.string(),
  aliases: z.array(z.string()),
  tax_id: z.string().nullable(),
  status: VendorStatusSchema,
  created_at: z.string(),
});

export const PurchaseOrderStatusSchema = z.enum(['open', 'closed']);

export const PurchaseOrderLineItemSchema = z.object({
  line_number: z.number().int().positive(),
  description: z.string(),
  quantity: z.number().nonnegative(),
  unit_price_e4: z.number().int().nonnegative(),
  amount_cents: z.number().int().nonnegative(),
});

export const PurchaseOrderSchema = z.object({
  id: z.string(),
  vendor_id: z.string(),
  currency: z.string().default('USD'),
  line_items: z.array(PurchaseOrderLineItemSchema),
  subtotal_cents: z.number().int().nonnegative(),
  tax_cents: z.number().int().nonnegative(),
  total_cents: z.number().int().nonnegative(),
  valid_from: z.string(),
  valid_until: z.string(),
  status: PurchaseOrderStatusSchema,
  created_at: z.string(),
});

export const PurchaseOrderLineBalanceSchema = PurchaseOrderLineItemSchema.extend({
  billed_quantity: z.number(),
  remaining_quantity: z.number(),
});

export const PurchaseOrderWithBalanceSchema = PurchaseOrderSchema.extend({
  vendor_name: z.string(),
  billed_cents: z.number().int().nonnegative(),
  remaining_balance_cents: z.number().int(),
  line_balances: z.array(PurchaseOrderLineBalanceSchema),
});

export const PoLedgerEntrySchema = z.object({
  run_id: z.string(),
  invoice_number_norm: z.string().nullable(),
  amount_cents: z.number().int(),
  decision: DecisionSchema,
  reviewer_decision: z.enum(['approved', 'rejected']).nullable(),
  created_at: z.string(),
});

export const SettingKeySchema = z.enum([
  'tolerance_bps',
  'tax_rounding_tolerance_cents',
  'duplicate_window_days',
  'low_confidence_threshold',
  'vendor_match_probable_threshold',
  'vendor_match_lookalike_threshold',
  'vendor_match_ambiguity_margin',
  'tax_id_warn_distance',
  'max_upload_size_mb',
  'max_pages',
]);

export const SettingsMapSchema = z.object({
  tolerance_bps: z.number().int().nonnegative(),
  tax_rounding_tolerance_cents: z.number().int().nonnegative(),
  duplicate_window_days: z.number().int().nonnegative(),
  low_confidence_threshold: z.number().min(0).max(1),
  vendor_match_probable_threshold: z.number().min(0).max(1),
  vendor_match_lookalike_threshold: z.number().min(0).max(1),
  vendor_match_ambiguity_margin: z.number().min(0).max(1),
  tax_id_warn_distance: z.number().int().nonnegative(),
  max_upload_size_mb: z.number().int().positive(),
  max_pages: z.number().int().positive(),
});

export const ReviewerDecisionSchema = z.enum(['approved', 'rejected']);

export const RunRecordSchema = z.object({
  id: z.string(),
  status: RunStatusSchema,
  origin: RunOriginSchema,
  file_name: z.string(),
  file_path: z.string(),
  file_hash: z.string().nullable(),
  vendor_id: z.string().nullable(),
  vendor_name_norm: z.string().nullable(),
  po_id: z.string().nullable(),
  invoice_number_norm: z.string().nullable(),
  invoice_date: z.string().nullable(),
  invoice_total_cents: z.number().int().nullable(),
  decision: DecisionSchema.nullable(),
  risk_score: z.number().int().min(0).max(100).nullable(),
  decision_reasons: z.array(DecisionReasonSchema).nullable(),
  billed_lines: z.array(BilledLineSchema).nullable(),
  explanation: z.string().nullable(),
  vendor_email_draft: z.string().nullable(),
  reviewer_decision: ReviewerDecisionSchema.nullable(),
  reviewer_note: z.string().nullable(),
  reviewed_at: z.string().nullable(),
  settings_snapshot: SettingsMapSchema,
  error_message: z.string().nullable(),
  created_at: z.string(),
  completed_at: z.string().nullable(),
});

export const StageLogRecordSchema = StageOutputSchema.extend({
  id: z.number().int().positive(),
  run_id: z.string(),
});

export const ExtractionCacheEntrySchema = z.object({
  file_hash: z.string(),
  extraction_version: z.string(),
  model: z.string(),
  extracted_json: ExtractedInvoiceSchema,
  created_at: z.string(),
});

export const RunDetailSchema = z.object({
  run: RunRecordSchema,
  stage_logs: z.array(StageLogRecordSchema),
  extracted: ExtractedInvoiceSchema.nullable(),
  normalised: NormalisedInvoiceSchema.nullable(),
  vendor_match: z.record(z.string(), z.unknown()).nullable(),
  po_match: z.record(z.string(), z.unknown()).nullable(),
  rules: z.array(RuleResultSchema).nullable(),
});

export const RunStatsSchema = z.object({
  total_runs: z.number().int().nonnegative(),
  completed_runs: z.number().int().nonnegative(),
  failed_runs: z.number().int().nonnegative(),
  active_runs: z.number().int().nonnegative(),
  by_decision: z.object({
    Approve: z.number().int().nonnegative(),
    'Flag for review': z.number().int().nonnegative(),
    Reject: z.number().int().nonnegative(),
    'Request info': z.number().int().nonnegative(),
  }),
});

export const SeedStageLogSchema = z.object({
  stage: StageNameSchema,
  status: StageStatusSchema,
  input: z.record(z.string(), z.unknown()).nullable().default(null),
  output: z.record(z.string(), z.unknown()).nullable().default(null),
  error: z.string().nullable().default(null),
  started_at: z.string(),
  ended_at: z.string().nullable().default(null),
  duration_ms: z.number().int().nonnegative().nullable().default(null),
});

export const SeedRunEntrySchema = RunRecordSchema.extend({
  origin: z.literal('seed'),
  stage_logs: z.array(SeedStageLogSchema).default([]),
});

export type VendorStatus = z.infer<typeof VendorStatusSchema>;
export type Vendor = z.infer<typeof VendorSchema>;
export type PurchaseOrderStatus = z.infer<typeof PurchaseOrderStatusSchema>;
export type PurchaseOrderLineItem = z.infer<typeof PurchaseOrderLineItemSchema>;
export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;
export type PurchaseOrderLineBalance = z.infer<typeof PurchaseOrderLineBalanceSchema>;
export type PurchaseOrderWithBalance = z.infer<typeof PurchaseOrderWithBalanceSchema>;
export type PoLedgerEntry = z.infer<typeof PoLedgerEntrySchema>;
export type SettingKey = z.infer<typeof SettingKeySchema>;
export type SettingsMap = z.infer<typeof SettingsMapSchema>;
export type ReviewerDecision = z.infer<typeof ReviewerDecisionSchema>;
export type RunRecord = z.infer<typeof RunRecordSchema>;
export type StageLogRecord = z.infer<typeof StageLogRecordSchema>;
export type ExtractionCacheEntry = z.infer<typeof ExtractionCacheEntrySchema>;
export type RunDetail = z.infer<typeof RunDetailSchema>;
export type RunStats = z.infer<typeof RunStatsSchema>;
export type SeedStageLog = z.infer<typeof SeedStageLogSchema>;
export type SeedRunEntry = z.infer<typeof SeedRunEntrySchema>;
