import { z } from 'zod';
import {
  PurchaseOrderStatusSchema,
  PurchaseOrderWithBalanceSchema,
  RunRecordSchema,
  SettingsMapSchema,
  VendorSchema,
  VendorStatusSchema,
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

export const MAX_BATCH_UPLOAD_FILES = 15;

export const CreateSampleRunRequestSchema = z.object({
  sample: z.string().trim().min(1),
});

export const CreateRunResponseSchema = z.object({
  run: RunRecordSchema,
});

export const BatchCreateRunsResponseSchema = z.object({
  runs: z.array(RunRecordSchema),
});

export const RunSortFieldSchema = z.enum([
  'created_at',
  'invoice_number',
  'vendor',
  'invoice_total_cents',
  'invoice_date',
  'decision',
  'risk_score',
]);
export type RunSortField = z.infer<typeof RunSortFieldSchema>;

export const SortDirectionSchema = z.enum(['asc', 'desc']);
export type SortDirection = z.infer<typeof SortDirectionSchema>;

export const RunDecisionFilterSchema = z.union([
  z.literal('all'),
  z.literal('needs_attention'),
  DecisionSchema,
]);
export type RunDecisionFilter = z.infer<typeof RunDecisionFilterSchema>;

export const ListRunsQuerySchema = z.object({
  decision: RunDecisionFilterSchema.optional(),
  status: RunStatusSchema.optional(),
  vendor: z.string().trim().min(1).optional(),
  vendorId: z.string().trim().min(1).optional(),
  poId: z.string().trim().min(1).optional(),
  dateFrom: z.string().trim().min(1).optional(),
  dateTo: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).optional(),
  sortBy: RunSortFieldSchema.default('created_at'),
  sortDir: SortDirectionSchema.default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const ExportRunsQuerySchema = z.object({
  decision: RunDecisionFilterSchema.default('Approve'),
  status: z.union([z.literal('all'), RunStatusSchema]).default('completed'),
  vendor: z.string().trim().min(1).optional(),
  vendorId: z.string().trim().min(1).optional(),
  poId: z.string().trim().min(1).optional(),
  dateFrom: z.string().trim().min(1).optional(),
  dateTo: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).optional(),
  sortBy: RunSortFieldSchema.default('created_at'),
  sortDir: SortDirectionSchema.default('desc'),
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

export const SettingsResponseSchema = z.object({
  settings: SettingsMapSchema,
});

export const DeleteVendorResponseSchema = z.object({
  ok: z.literal(true),
  id: z.string(),
});

export const UpdateVendorRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Vendor name must be between 2 and 200 characters')
      .max(200, 'Vendor name must be between 2 and 200 characters')
      .optional(),
    aliases: z
      .array(
        z
          .string()
          .trim()
          .min(2, 'Each alias must be between 2 and 200 characters')
          .max(200, 'Each alias must be between 2 and 200 characters'),
      )
      .max(10, 'At most 10 aliases are allowed')
      .optional(),
    tax_id: z.string().trim().nullable().optional(),
    status: VendorStatusSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.aliases !== undefined ||
      data.tax_id !== undefined ||
      data.status !== undefined,
    { message: 'At least one vendor field must be provided for update' },
  );

export const UpdatePurchaseOrderRequestSchema = z
  .object({
    status: PurchaseOrderStatusSchema.optional(),
    valid_until: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'valid_until must be a YYYY-MM-DD calendar date')
      .optional(),
  })
  .refine((data) => data.status !== undefined || data.valid_until !== undefined, {
    message: 'At least one purchase order field must be provided for update',
  });

export const UpdateSettingsRequestSchema = z
  .object({
    tolerance_bps: z.number().int().min(0).max(5000).optional(),
    vendor_match_probable_threshold: z.number().min(0.5).max(1.0).optional(),
    vendor_match_lookalike_threshold: z.number().min(0.3).max(0.99).optional(),
    vendor_match_ambiguity_margin: z.number().min(0.0).max(0.5).optional(),
    tax_id_warn_distance: z.number().int().min(0).max(5).optional(),
    max_upload_size_mb: z.number().int().min(1).max(100).optional(),
    max_pages: z.number().int().min(1).max(200).optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: 'At least one setting field must be provided for update',
  });

export type ApiError = z.infer<typeof ApiErrorSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type SmokeSseEventType = z.infer<typeof SmokeSseEventTypeSchema>;
export type SmokeSseEvent = z.infer<typeof SmokeSseEventSchema>;
export type CreateSampleRunRequest = z.infer<typeof CreateSampleRunRequestSchema>;
export type CreateRunResponse = z.infer<typeof CreateRunResponseSchema>;
export type BatchCreateRunsResponse = z.infer<typeof BatchCreateRunsResponseSchema>;
export type ListRunsQuery = z.infer<typeof ListRunsQuerySchema>;
export type ExportRunsQuery = z.infer<typeof ExportRunsQuerySchema>;
export type ListRunsResponse = z.infer<typeof ListRunsResponseSchema>;
export type VendorsListResponse = z.infer<typeof VendorsListResponseSchema>;
export type PurchaseOrdersListResponse = z.infer<typeof PurchaseOrdersListResponseSchema>;
export type SamplesListResponse = z.infer<typeof SamplesListResponseSchema>;
export type DemoResetResponse = z.infer<typeof DemoResetResponseSchema>;
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;
export type AuthLoginRequest = z.infer<typeof AuthLoginRequestSchema>;
export type AuthLogoutResponse = z.infer<typeof AuthLogoutResponseSchema>;
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;
export type UpdateVendorRequest = z.infer<typeof UpdateVendorRequestSchema>;
export type DeleteVendorResponse = z.infer<typeof DeleteVendorResponseSchema>;
export type UpdatePurchaseOrderRequest = z.infer<typeof UpdatePurchaseOrderRequestSchema>;
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;
