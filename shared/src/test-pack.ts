import { z } from 'zod';
import { ExtractedInvoiceSchema } from './invoice.js';
import { DecisionSchema } from './pipeline.js';

export const InvoiceLayoutIdSchema = z.enum([
  'itemised_tax_separated',
  'bundled_embedded_tax',
  'modern_two_column_footer_po',
  'scanned_image_only',
]);

export const GroundTruthEntrySchema = z.object({
  scenario_id: z.string(),
  file_name: z.string(),
  vendor_id: z.string().nullable(),
  po_id: z.string().nullable(),
  expected_extracted: ExtractedInvoiceSchema,
  expected_decision: DecisionSchema,
  expected_reasons: z.array(z.string()),
});

export const ScenarioManifestEntrySchema = z.object({
  scenario_id: z.string(),
  title: z.string(),
  file_name: z.string(),
  layout: InvoiceLayoutIdSchema,
  vendor_id: z.string().nullable(),
  vendor_name_printed: z.string(),
  po_id: z.string().nullable(),
  po_printed: z.string().nullable(),
  invoice_number_printed: z.string().nullable(),
  invoice_date_printed: z.string(),
  currency_printed: z.string(),
  total_dollars: z.number(),
  total_cents: z.number().int(),
  expected_decision: DecisionSchema,
  expected_reasons: z.array(z.string()),
  description: z.string(),
});

export type InvoiceLayoutId = z.infer<typeof InvoiceLayoutIdSchema>;
export type GroundTruthEntry = z.infer<typeof GroundTruthEntrySchema>;
export type ScenarioManifestEntry = z.infer<typeof ScenarioManifestEntrySchema>;
