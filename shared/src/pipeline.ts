import { z } from 'zod';

export const DecisionSchema = z.enum([
  'Approve',
  'Flag for review',
  'Reject',
  'Request info',
]);

export const RunStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
]);

export const RunOriginSchema = z.enum(['upload', 'sample', 'seed']);

export const PIPELINE_STAGES = [
  'intake',
  'extraction',
  'normalisation',
  'vendor_check',
  'po_match',
  'rules',
  'decision',
  'explanation',
] as const;

export const StageNameSchema = z.enum(PIPELINE_STAGES);

export const StageStatusSchema = z.enum([
  'running',
  'success',
  'failed',
  'skipped',
]);

export const RuleStatusSchema = z.enum(['pass', 'warn', 'fail']);

export const RuleSeveritySchema = z.enum(['low', 'medium', 'high', 'critical']);

export const RuleResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: RuleStatusSchema,
  severity: RuleSeveritySchema,
  detail: z.string(),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

export const DecisionTierSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);

export const DecisionReasonSchema = z.object({
  signal_id: z.string(),
  tier: DecisionTierSchema,
  severity: RuleSeveritySchema,
  summary: z.string(),
});

export const BilledLineSchema = z.object({
  po_line_number: z.number().int(),
  quantity: z.number().nullable(),
  amount_cents: z.number().int(),
});

export const StageOutputSchema = z.object({
  stage: StageNameSchema,
  status: StageStatusSchema,
  input: z.record(z.string(), z.unknown()).nullable(),
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  duration_ms: z.number().int().nonnegative().nullable(),
});

export const SseRunEventTypeSchema = z.enum([
  'stage_started',
  'stage_completed',
  'run_completed',
  'run_failed',
]);

export const SseRunEventSchema = z.object({
  event_id: z.string(),
  run_id: z.string(),
  type: SseRunEventTypeSchema,
  stage: StageNameSchema.optional(),
  status: StageStatusSchema.optional(),
  decision: DecisionSchema.optional(),
  error: z.string().optional(),
  timestamp: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export type Decision = z.infer<typeof DecisionSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type RunOrigin = z.infer<typeof RunOriginSchema>;
export type StageName = (typeof PIPELINE_STAGES)[number];
export type StageStatus = z.infer<typeof StageStatusSchema>;
export type RuleStatus = z.infer<typeof RuleStatusSchema>;
export type RuleSeverity = z.infer<typeof RuleSeveritySchema>;
export type RuleResult = z.infer<typeof RuleResultSchema>;
export type DecisionTier = z.infer<typeof DecisionTierSchema>;
export type DecisionReason = z.infer<typeof DecisionReasonSchema>;
export type BilledLine = z.infer<typeof BilledLineSchema>;
export type StageOutput = z.infer<typeof StageOutputSchema>;
export type SseRunEventType = z.infer<typeof SseRunEventTypeSchema>;
export type SseRunEvent = z.infer<typeof SseRunEventSchema>;

/**
 * Determine whether a deterministic rule result was skipped due to an upstream missing/failed prerequisite.
 */
export function isRuleSkipped(rule: Pick<RuleResult, 'evidence'>): boolean {
  return rule.evidence?.skipped === true;
}
