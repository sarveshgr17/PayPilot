import { ExtractedInvoiceSchema, type ExtractedInvoice } from '@paypilot/shared';
import type { AppEnv } from '../config/env.js';
import {
  buildExtractionJsonSchema,
  buildExtractionRetryPrompt,
  EXTRACTION_PROMPT,
  EXTRACTION_SYSTEM_INSTRUCTION,
  EXTRACTION_VERSION,
} from '../config/extraction-prompt.js';
import type { SqliteDb } from '../db/connection.js';
import {
  getCachedExtraction,
  putCachedExtraction,
} from '../db/extraction-cache.repo.js';
import {
  classifyGeminiError,
  computeGeminiRetryDelayMs,
  createGeminiClient,
  DEFAULT_GEMINI_TIMEOUT_MS,
  waitRetryDelay,
  type GeminiRetryDelayOptions,
  type GeminiTextClient,
} from './gemini-client.js';

export class ExtractionError extends Error {
  readonly code: string;

  constructor(message: string, code = 'EXTRACTION_FAILED') {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
  }
}

class SchemaValidationFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaValidationFailure';
  }
}

export interface ExtractInvoiceOptions {
  bypassCache?: boolean;
  geminiClient?: GeminiTextClient;
  timeoutMs?: number;
  retry?: GeminiRetryDelayOptions;
  now?: () => string;
}

export interface ExtractInvoiceResult {
  extracted: ExtractedInvoice;
  model: string;
  cacheHit: boolean;
  extractionVersion: string;
  attempts: number;
  retryMode: 'primary' | 'delayed_retry' | 'fallback_model';
}

function unwrapJsonMarkdownFence(rawText: string): string {
  const trimmed = rawText.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenceMatch?.[1]?.trim() ?? rawText;
}

function formatZodIssues(rawText: string, err: unknown): string {
  if (typeof err === 'object' && err !== null && 'issues' in err) {
    const issues = (err as { issues: Array<{ path: unknown[]; message: string }> }).issues;
    return issues
      .slice(0, 8)
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
  }
  const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
  const snippet = rawText.trim().slice(0, 120);
  return `${msg} (received: ${snippet})`;
}

function parseExtractedResponse(rawText: string): {
  ok: true;
  data: ExtractedInvoice;
} | {
  ok: false;
  errorSummary: string;
} {
  const normalizedText = unwrapJsonMarkdownFence(rawText);
  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(normalizedText);
  } catch (err) {
    return { ok: false, errorSummary: formatZodIssues(normalizedText, err) };
  }

  const parsed = ExtractedInvoiceSchema.safeParse(jsonValue);
  if (!parsed.success) {
    return { ok: false, errorSummary: formatZodIssues(rawText, parsed.error) };
  }
  return { ok: true, data: parsed.data };
}

async function runModelExtractionWithSingleRetry(
  client: GeminiTextClient,
  model: string,
  pdfBase64: string,
  responseJsonSchema: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ extracted: ExtractedInvoice; attempts: number }> {
  let promptText = EXTRACTION_PROMPT;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const rawText = await client.generateContent({
      model,
      contents: [
        {
          inlineData: {
            mimeType: 'application/pdf',
            data: pdfBase64,
          },
        },
        { text: promptText },
      ],
      systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseJsonSchema,
      temperature: 0,
      timeoutMs,
    });

    const parsed = parseExtractedResponse(rawText);
    if (parsed.ok) {
      return { extracted: parsed.data, attempts: attempt };
    }

    if (attempt === 1) {
      promptText = buildExtractionRetryPrompt(parsed.errorSummary);
      continue;
    }

    throw new SchemaValidationFailure(
      `Model ${model} returned invalid ExtractedInvoice JSON after retry: ${parsed.errorSummary}`,
    );
  }

  throw new SchemaValidationFailure(`Model ${model} extraction exhausted retries`);
}

/**
 * Stage 2 Gemini PDF extraction with (file_hash, extraction_version) caching,
 * single schema-validation retry, and automatic fallback on 429/5xx/timeouts.
 */
export async function extractInvoiceWithGemini(
  db: SqliteDb,
  pdfBuffer: Buffer,
  fileHash: string,
  env: Pick<AppEnv, 'geminiApiKey' | 'geminiModel' | 'geminiFallbackModel'>,
  options: ExtractInvoiceOptions = {},
): Promise<ExtractInvoiceResult> {
  if (!options.bypassCache) {
    const cached = getCachedExtraction(db, fileHash, EXTRACTION_VERSION);
    if (cached) {
      return {
        extracted: cached.extracted_json,
        model: cached.model,
        cacheHit: true,
        extractionVersion: cached.extraction_version,
        attempts: 0,
        retryMode: 'primary',
      };
    }
  }

  let client: GeminiTextClient;
  try {
    client = options.geminiClient ?? createGeminiClient(env.geminiApiKey);
  } catch (err) {
    throw new ExtractionError(
      err instanceof Error ? err.message : 'Gemini client initialization failed',
      'GEMINI_NOT_CONFIGURED',
    );
  }

  const pdfBase64 = pdfBuffer.toString('base64');
  const responseJsonSchema = buildExtractionJsonSchema();
  const timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const now = options.now ?? (() => new Date().toISOString());

  let totalAttempts: number;
  let usedModel = env.geminiModel;
  let retryMode: ExtractInvoiceResult['retryMode'] = 'primary';
  let extracted: ExtractedInvoice;

  try {
    const primaryRes = await runModelExtractionWithSingleRetry(
      client,
      env.geminiModel,
      pdfBase64,
      responseJsonSchema,
      timeoutMs,
    );
    totalAttempts = primaryRes.attempts;
    extracted = primaryRes.extracted;
  } catch (primaryErr) {
    if (primaryErr instanceof SchemaValidationFailure) {
      throw new ExtractionError(primaryErr.message, 'EXTRACTION_VALIDATION_FAILED');
    }

    const classified = classifyGeminiError(primaryErr, options.retry?.nowMs);
    if (!classified.retryableFallback) {
      throw new ExtractionError(
        `Gemini extraction failed (${env.geminiModel}): ${classified.safeMessage}`,
        'GEMINI_API_ERROR',
      );
    }

    const delayMs = computeGeminiRetryDelayMs(classified, 0, options.retry);
    await waitRetryDelay(delayMs, options.retry?.sleep);

    const sameModelRetry = env.geminiFallbackModel === env.geminiModel;
    usedModel = env.geminiFallbackModel;
    retryMode = sameModelRetry ? 'delayed_retry' : 'fallback_model';

    try {
      const secondRes = await runModelExtractionWithSingleRetry(
        client,
        usedModel,
        pdfBase64,
        responseJsonSchema,
        timeoutMs,
      );
      totalAttempts = 1 + secondRes.attempts;
      extracted = secondRes.extracted;
    } catch (secondErr) {
      if (secondErr instanceof SchemaValidationFailure) {
        throw new ExtractionError(secondErr.message, 'EXTRACTION_VALIDATION_FAILED');
      }
      const secondClassified = classifyGeminiError(secondErr, options.retry?.nowMs);
      if (sameModelRetry) {
        throw new ExtractionError(
          `Gemini extraction failed on ${env.geminiModel} after delayed retry (${classified.safeMessage}; retry: ${secondClassified.safeMessage})`,
          'GEMINI_RETRY_FAILED',
        );
      }
      throw new ExtractionError(
        `Gemini extraction failed on primary (${env.geminiModel}: ${classified.safeMessage}) and fallback (${env.geminiFallbackModel}: ${secondClassified.safeMessage})`,
        'GEMINI_FALLBACK_FAILED',
      );
    }
  }

  putCachedExtraction(db, {
    file_hash: fileHash,
    extraction_version: EXTRACTION_VERSION,
    model: usedModel,
    extracted_json: extracted,
    created_at: now(),
  });

  return {
    extracted,
    model: usedModel,
    cacheHit: false,
    extractionVersion: EXTRACTION_VERSION,
    attempts: totalAttempts,
    retryMode,
  };
}
