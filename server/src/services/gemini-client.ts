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
  signal?: AbortSignal;
}

export interface GeminiTextClient {
  generateContent(request: GeminiGenerateContentRequest): Promise<string>;
}

export interface GeminiRetryDelayOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ClassifiedGeminiError {
  retryableFallback: boolean;
  statusCode: number | null;
  isTimeout: boolean;
  safeMessage: string;
}

const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
]);

function collectErrorChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = err;
  const seen = new Set<unknown>();
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

function extractHttpStatus(err: unknown): number | null {
  if (err instanceof ApiError && Number.isFinite(err.status)) {
    return err.status;
  }
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) {
      return status;
    }
  }
  return null;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  for (const entry of collectErrorChain(err)) {
    if (entry instanceof Error) {
      if (entry.name === 'AbortError' || entry.name === 'TimeoutError') {
        return true;
      }
      if (/timed?\s*out|aborted/i.test(entry.message)) {
        return true;
      }
    }
    const code = (entry as { code?: unknown }).code;
    if (typeof code === 'string' && TIMEOUT_ERROR_CODES.has(code)) {
      return true;
    }
  }
  return false;
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  for (const entry of collectErrorChain(err)) {
    const code = (entry as { code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code)) {
      return true;
    }
    if (
      entry instanceof Error &&
      /fetch failed|network error|econnreset/i.test(entry.message)
    ) {
      return true;
    }
  }
  return false;
}

export function redactSecrets(
  message: string,
  knownSecrets: ReadonlyArray<string> = [],
): string {
  let scrubbed = message
    .replace(/AIza[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/(x-goog-api-key)(["']?\s*[:=]\s*["']?)[^\s,;'"&}]+/gi, '$1$2[REDACTED]')
    .replace(/\b(api_?key|token|secret)(["']?\s*[:=]\s*["']?)[^\s,;'"&}]+/gi, '$1$2[REDACTED]')
    .replace(/key=[A-Za-z0-9_-]+/gi, 'key=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');

  for (const rawSecret of knownSecrets) {
    const trimmed = rawSecret.trim();
    if (trimmed.length >= 4 && scrubbed.includes(trimmed)) {
      scrubbed = scrubbed.split(trimmed).join('[REDACTED]');
    }
  }

  return scrubbed;
}

/**
 * Classify errors from @google/genai without exposing API credentials.
 * Fallback/retry runs on HTTP 429 (rate limit), 5xx errors, timeouts, and transient network errors.
 */
export function classifyGeminiError(err: unknown): ClassifiedGeminiError {
  const statusCode = extractHttpStatus(err);
  const isTimeout = isAbortOrTimeoutError(err);
  const isTransient = isTransientNetworkError(err);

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
    safeMessage,
  };
}

/**
 * Compute bounded exponential backoff with jitter.
 */
export function computeGeminiRetryDelayMs(
  attemptIndex: number,
  options: Omit<GeminiRetryDelayOptions, 'sleep'> = {},
): number {
  const maxDelayMs = Math.max(0, options.maxDelayMs ?? DEFAULT_GEMINI_RETRY_MAX_DELAY_MS);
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
  private readonly apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generateContent(request: GeminiGenerateContentRequest): Promise<string> {
    const timeoutMs = request.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Gemini request timed out after ${String(timeoutMs)} ms`));
    }, timeoutMs);

    const combinedSignal = request.signal
      ? AbortSignal.any([controller.signal, request.signal])
      : controller.signal;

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
          abortSignal: combinedSignal,
        },
      });
      return response.text ?? '';
    } catch (err) {
      if (err instanceof Error) {
        const scrubbedMessage = redactSecrets(err.message, [this.apiKey]);
        if (scrubbedMessage !== err.message) {
          const safeError = new Error(scrubbedMessage);
          safeError.name = err.name;
          if ('status' in err && typeof err.status === 'number') {
            Object.assign(safeError, { status: err.status });
          }
          if ('code' in err && typeof err.code === 'string') {
            Object.assign(safeError, { code: err.code });
          }
          throw safeError;
        }
      }
      throw err;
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
