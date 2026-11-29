import { z } from 'zod';
import {
  PurchaseOrderSchema,
  VendorSchema,
} from './entities.js';
import { NormalisedInvoiceSchema } from './invoice.js';
import {
  BilledLineSchema,
  DecisionReasonSchema,
  DecisionSchema,
  RuleResultSchema,
} from './pipeline.js';

export const VendorMatchOutcomeSchema = z.enum([
  'missing',
  'exact_or_alias_match',
  'probable_match',
  'blocked',
  'ambiguous',
  'lookalike',
  'unknown',
]);

export const VendorCandidateScoreSchema = z.object({
  vendor_id: z.string(),
  vendor_name: z.string(),
  status: z.enum(['approved', 'blocked']),
  score: z.number().min(0).max(1),
  matched_via: z.enum(['name', 'alias']),
});

export const VendorMatchResultSchema = z.object({
  outcome: VendorMatchOutcomeSchema,
  matched_vendor: VendorSchema.nullable(),
  score: z.number().min(0).max(1).nullable(),
  candidates: z.array(VendorCandidateScoreSchema),
  notes: z.array(z.string()),
});

export const PoMatchOutcomeSchema = z.enum([
  'missing',
  'multiple_references',
  'not_found',
  'closed',
  'expired',
  'belongs_to_other_vendor',
  'found',
]);

export const PoMatchResultSchema = z.object({
  outcome: PoMatchOutcomeSchema,
  po: PurchaseOrderSchema.nullable(),
  references: z.array(z.string()),
  notes: z.array(z.string()),
});

export const DeterministicEvaluationSchema = z.object({
  normalised: NormalisedInvoiceSchema,
  vendor_match: VendorMatchResultSchema,
  po_match: PoMatchResultSchema,
  rules: z.array(RuleResultSchema),
  decision: DecisionSchema,
  risk_score: z.number().int().min(0).max(100),
  decision_reasons: z.array(DecisionReasonSchema),
  billed_lines: z.array(BilledLineSchema),
});

export type VendorMatchOutcome = z.infer<typeof VendorMatchOutcomeSchema>;
export type VendorCandidateScore = z.infer<typeof VendorCandidateScoreSchema>;
export type VendorMatchResult = z.infer<typeof VendorMatchResultSchema>;
export type PoMatchOutcome = z.infer<typeof PoMatchOutcomeSchema>;
export type PoMatchResult = z.infer<typeof PoMatchResultSchema>;
export type DeterministicEvaluation = z.infer<typeof DeterministicEvaluationSchema>;
