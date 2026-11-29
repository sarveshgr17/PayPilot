import { ApiError, GoogleGenAI } from '@google/genai';

export const DEFAULT_GEMINI_TIMEOUT_MS = 45_000;
export const DEFAULT_GEMINI_RETRY_BASE_DELAY_MS = 250;
export const DEFAULT_GEMINI_RETRY_MAX_DELAY_MS = 15_000;

export interface GeminiGenerateContentRequest {
  model: string;
  contents: unknown;
  systemInstruction?: string;
  responseMimeType?: string;
  responseJsonSchema?: unknown;
  temperature?: number;
  timeoutMs?: number;
}

export interface GeminiTextClient {
  generateContent(request: GeminiGenerateContentRequest): Promise<string>;
}

export interface GeminiRetryDelayOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
  nowMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ClassifiedGeminiError {
  retryableFallback: boolean;
  statusCode: number | null;
  isTimeout: boolean;
  retryAfterMs: number | null;
  safeMessage: string;
}

function parseRetryAfterValue(raw: unknown, nowMs: number): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 1000) : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }
  return null;
}

function readHeaderRetryAfter(headers: unknown, nowMs: number): number | null {
  if (typeof headers !== 'object' || headers === null) {
    return null;
  }

  const candidate = headers as { get?: unknown } & Record<string, unknown>;
  if (typeof candidate.get === 'function') {
    const value = (candidate as { get: (name: string) => string | null }).get('retry-after');
    return parseRetryAfterValue(value, nowMs);
  }

  for (const [key, value] of Object.entries(candidate)) {
    if (key.toLowerCase() !== 'retry-after') {
      continue;
    }
    const first = Array.isArray(value) ? (value[0] as unknown) : value;
    const parsed = parseRetryAfterValue(first, nowMs);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

export function extractRetryAfterMs(err: unknown, nowMs: number = Date.now()): number | null {
  if (typeof err !== 'object' || err === null) {
    return null;
  }
  const record = err as Record<string, unknown>;

  if (typeof record.retryAfterMs === 'number' && Number.isFinite(record.retryAfterMs)) {
    return Math.max(0, Math.round(record.retryAfterMs));
  }
  if (record.retryAfter !== undefined) {
    const direct = parseRetryAfterValue(record.retryAfter, nowMs);
    if (direct !== null) {
      return direct;
    }
  }

  const headerSources: unknown[] = [
    record.headers,
    record.responseHeaders,
    typeof record.response === 'object' && record.response !== null
      ? (record.response as Record<string, unknown>).headers
      : undefined,
  ];
  for (const source of headerSources) {
    const parsed = readHeaderRetryAfter(source, nowMs);
    if (parsed !== null) {
      return parsed;
    }
  }

  if (record.cause !== undefined) {
    return extractRetryAfterMs(record.cause, nowMs);
  }
  return null;
}

function extractHttpStatus(err: unknown): number | null {
  if (err instanceof ApiError && Number.isFinite(err.status)) {
    return err.status;
  }
  if (typeof err === 'object' && err !== null) {
    const record = err as Record<string, unknown>;
    if (typeof record.status === 'number' && Number.isFinite(record.status)) {
      return record.status;
    }
    if (typeof record.statusCode === 'number' && Number.isFinite(record.statusCode)) {
      return record.statusCode;
    }
    if (record.cause !== undefined) {
      return extractHttpStatus(record.cause);
    }
  }
  return null;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  const code = (err as { code?: unknown }).code;
  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return true;
  }
  return /timed?\s*out|aborted/i.test(err.message);
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'EPIPE'
  ) {
    return true;
  }
  return /fetch failed|network error|econnreset/i.test(err.message);
}

export function redactSecrets(message: string): string {
  return message
    .replace(/key=[A-Za-z0-9_-]+/gi, 'key=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

/**
 * Classify errors from @google/genai without exposing API credentials.
 * Fallback runs on HTTP 429 (rate limit), 5xx errors, timeouts, and transient network errors.
 */
export function classifyGeminiError(
  err: unknown,
  nowMs: number = Date.now(),
): ClassifiedGeminiError {
  const statusCode = extractHttpStatus(err);
  const isTimeout = isAbortOrTimeoutError(err);
  const isTransient = isTransientNetworkError(err);
  const retryAfterMs = extractRetryAfterMs(err, nowMs);

  const rawMessage =
    err instanceof Error ? err.message : 'Unexpected Gemini API error';
  const safeMessage = redactSecrets(rawMessage);

  const retryableFallback =
    statusCode === 429 ||
    (statusCode !== null && statusCode >= 500 && statusCode < 600) ||
    isTimeout ||
    isTransient;

  return {
    retryableFallback,
    statusCode,
    isTimeout,
    retryAfterMs,
    safeMessage,
  };
}

/**
 * Honour Retry-After when available; otherwise compute bounded exponential backoff with jitter.
 */
export function computeGeminiRetryDelayMs(
  classified: Pick<ClassifiedGeminiError, 'retryAfterMs'>,
  attemptIndex: number,
  options: Omit<GeminiRetryDelayOptions, 'sleep' | 'nowMs'> = {},
): number {
  const maxDelayMs = Math.max(0, options.maxDelayMs ?? DEFAULT_GEMINI_RETRY_MAX_DELAY_MS);
  if (classified.retryAfterMs !== null) {
    return Math.min(Math.max(0, classified.retryAfterMs), maxDelayMs);
  }

  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_GEMINI_RETRY_BASE_DELAY_MS);
  if (baseDelayMs === 0 || maxDelayMs === 0) {
    return 0;
  }

  const exponentialMs = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attemptIndex));
  const randomFn = options.random ?? Math.random;
  const clampedRandom = Math.min(1, Math.max(0, randomFn()));
  return Math.min(maxDelayMs, Math.round(exponentialMs * (0.5 + 0.5 * clampedRandom)));
}

export function waitRetryDelay(
  delayMs: number,
  sleepFn?: (ms: number) => Promise<void>,
): Promise<void> {
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  if (sleepFn) {
    return sleepFn(delayMs);
  }
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

/**
 * Official @google/genai SDK client wrapper enforcing explicit per-request timeouts.
 */
export class SdkGeminiClient implements GeminiTextClient {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generateContent(request: GeminiGenerateContentRequest): Promise<string> {
    const timeoutMs = request.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Gemini request timed out after ${String(timeoutMs)} ms`));
    }, timeoutMs);

    try {
      const response = await this.ai.models.generateContent({
        model: request.model,
        contents: request.contents as Parameters<
          GoogleGenAI['models']['generateContent']
        >[0]['contents'],
        config: {
          systemInstruction: request.systemInstruction,
          responseMimeType: request.responseMimeType,
          responseJsonSchema: request.responseJsonSchema,
          temperature: request.temperature,
          httpOptions: { timeout: timeoutMs },
          abortSignal: controller.signal,
        },
      });
      return response.text ?? '';
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createGeminiClient(apiKey: string | undefined): GeminiTextClient {
  const trimmed = apiKey?.trim() ?? '';
  if (trimmed.length === 0) {
    throw new Error('GEMINI_API_KEY is missing');
  }
  return new SdkGeminiClient(trimmed);
}
