import { z } from 'zod';
import {
  PurchaseOrderWithBalanceSchema,
  RunRecordSchema,
  VendorSchema,
} from './entities.js';
import { DecisionSchema, RunStatusSchema } from './pipeline.js';
import { ScenarioManifestEntrySchema } from './test-pack.js';

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  db: z.enum(['ok', 'error']),
  wal: z.boolean(),
  models: z.object({
    primary: z.string(),
    fallback: z.string(),
  }),
  timestamp: z.string(),
});

export const SmokeSseEventTypeSchema = z.enum([
  'smoke_started',
  'smoke_progress',
  'smoke_completed',
]);

export const SmokeSseEventSchema = z.object({
  id: z.string(),
  step: z.number().int().positive(),
  type: SmokeSseEventTypeSchema,
  message: z.string(),
  timestamp: z.string(),
});

export const CreateSampleRunRequestSchema = z.object({
  sample: z.string().trim().min(1),
});

export const CreateRunResponseSchema = z.object({
  run: RunRecordSchema,
});

export const ListRunsQuerySchema = z.object({
  decision: DecisionSchema.optional(),
  status: RunStatusSchema.optional(),
  vendor: z.string().trim().min(1).optional(),
  dateFrom: z.string().trim().min(1).optional(),
  dateTo: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const ListRunsResponseSchema = z.object({
  items: z.array(RunRecordSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});

export const VendorsListResponseSchema = z.object({
  items: z.array(VendorSchema),
});

export const PurchaseOrdersListResponseSchema = z.object({
  items: z.array(PurchaseOrderWithBalanceSchema),
});

export const SamplesListResponseSchema = z.object({
  items: z.array(ScenarioManifestEntrySchema),
});

export const DemoResetResponseSchema = z.object({
  ok: z.literal(true),
  runs_cleared: z.boolean(),
  history_inserted: z.number().int().nonnegative(),
  skipped_reason: z
    .enum(['runs_not_empty', 'seed_file_missing', 'missing_pdf_files'])
    .nullable(),
  uploaded_files_deleted: z.number().int().nonnegative(),
});

export const AuthSessionResponseSchema = z.object({
  locked: z.boolean(),
  authenticated: z.boolean(),
  requires_secret: z.boolean(),
  secret_configured: z.boolean(),
  csrf_token: z.string().nullable(),
  session_expires_at: z.string().nullable(),
});

export const AuthLoginRequestSchema = z.object({
  secret: z.string().min(1, 'Access secret is required').max(512),
});

export const AuthLogoutResponseSchema = z.object({
  ok: z.literal(true),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type SmokeSseEventType = z.infer<typeof SmokeSseEventTypeSchema>;
export type SmokeSseEvent = z.infer<typeof SmokeSseEventSchema>;
export type CreateSampleRunRequest = z.infer<typeof CreateSampleRunRequestSchema>;
export type CreateRunResponse = z.infer<typeof CreateRunResponseSchema>;
export type ListRunsQuery = z.infer<typeof ListRunsQuerySchema>;
export type ListRunsResponse = z.infer<typeof ListRunsResponseSchema>;
export type VendorsListResponse = z.infer<typeof VendorsListResponseSchema>;
export type PurchaseOrdersListResponse = z.infer<typeof PurchaseOrdersListResponseSchema>;
export type SamplesListResponse = z.infer<typeof SamplesListResponseSchema>;
export type DemoResetResponse = z.infer<typeof DemoResetResponseSchema>;
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;
export type AuthLoginRequest = z.infer<typeof AuthLoginRequestSchema>;
export type AuthLogoutResponse = z.infer<typeof AuthLogoutResponseSchema>;
