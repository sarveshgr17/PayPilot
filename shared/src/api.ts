import { z } from 'zod';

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

export type ApiError = z.infer<typeof ApiErrorSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type SmokeSseEventType = z.infer<typeof SmokeSseEventTypeSchema>;
export type SmokeSseEvent = z.infer<typeof SmokeSseEventSchema>;
