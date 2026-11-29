import type { Response } from 'express';
import { ApiErrorSchema } from '@paypilot/shared';

/**
 * Send a structured JSON API error conforming to ApiErrorSchema.
 */
export function sendApiError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const payload = ApiErrorSchema.parse({
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  });
  res.status(status).json(payload);
}
