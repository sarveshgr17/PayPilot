import type { ExtractedInvoice } from '@paypilot/shared';
import type { AppEnv } from '../../config/env.js';
import type { SqliteDb } from '../../db/connection.js';
import type { GeminiRetryDelayOptions, GeminiTextClient } from '../../services/gemini-client.js';
import { extractInvoiceWithGemini } from '../../services/gemini-extraction.js';

export interface ExtractionStageResult {
  extracted: ExtractedInvoice;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 2 (extraction): run cached or Gemini PDF extraction matching ExtractedInvoiceSchema.
 */
export async function runExtractionStage(
  db: SqliteDb,
  params: {
    pdfBuffer: Buffer;
    fileHash: string;
    env: Pick<AppEnv, 'geminiApiKey' | 'geminiModel' | 'geminiFallbackModel'>;
    bypassCache?: boolean;
    geminiClient?: GeminiTextClient;
    timeoutMs?: number;
    geminiRetry?: GeminiRetryDelayOptions;
  },
): Promise<ExtractionStageResult> {
  const result = await extractInvoiceWithGemini(
    db,
    params.pdfBuffer,
    params.fileHash,
    params.env,
    {
      bypassCache: params.bypassCache,
      geminiClient: params.geminiClient,
      timeoutMs: params.timeoutMs,
      retry: params.geminiRetry,
    },
  );

  return {
    extracted: result.extracted,
    outputSnapshot: {
      invoice: result.extracted,
      cache_hit: result.cacheHit,
      model: result.model,
      extraction_version: result.extractionVersion,
      attempts: result.attempts,
      retry_mode: result.retryMode,
    },
  };
}
