import {
  ExtractedPurchaseOrderSchema,
  PurchaseOrderExtractionDraftSchema,
  type ExtractedPurchaseOrder,
  type PoDraftLineItemSuggestion,
  type PoDraftVendorSuggestion,
  type PurchaseOrderExtractionDraft,
  type SettingsMap,
  type Vendor,
} from '@paypilot/shared';
import type { AppEnv } from '../config/env.js';
import {
  buildPoExtractionJsonSchema,
  buildPoExtractionRetryPrompt,
  PO_EXTRACTION_PROMPT,
  PO_EXTRACTION_SYSTEM_INSTRUCTION,
  PO_EXTRACTION_VERSION,
} from '../config/po-extraction-prompt.js';
import type { SqliteDb } from '../db/connection.js';
import { getAllSettings } from '../db/settings.repo.js';
import { listVendors } from '../db/vendors.repo.js';
import { normalizeCurrency, parseDeterministicDate } from '../rules/normalisation.js';
import {
  classifyGeminiError,
  computeGeminiRetryDelayMs,
  createGeminiClient,
  DEFAULT_GEMINI_TIMEOUT_MS,
  redactSecrets,
  waitRetryDelay,
  type GeminiRetryDelayOptions,
  type GeminiTextClient,
} from './gemini-client.js';
import { IntakeError, sanitizeDisplayFilename, validatePdfBuffer } from './intake-files.js';
import {
  parsePrintedNumericToDecimalString,
  PO_MAX_MONEY_DECIMALS,
  PO_MAX_QUANTITY_DECIMALS,
  PO_MAX_UNIT_PRICE_DECIMALS,
} from './po-money.js';
import { normalizeVendorName, tokenAwareLevenshteinSimilarity } from './vendor-similarity.js';

export const MAX_PO_MEMORY_CACHE_ENTRIES = 20;
export const DEFAULT_PO_EXTRACTION_DEADLINE_MS = 55_000;

export class PoExtractionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PoExtractionError';
    this.status = status;
    this.code = code;
  }
}

class PoSchemaValidationFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PoSchemaValidationFailure';
  }
}

interface CachedPoExtractionEntry {
  extracted: ExtractedPurchaseOrder;
  model: string;
  extractionVersion: string;
}

/**
 * Bounded FIFO in-memory cache keyed by `${sha256}:${extractionVersion}`.
 * Strictly separate from invoice SQLite `extraction_cache`.
 */
export class BoundedPoExtractionCache {
  private readonly maxEntries: number;
  private readonly store = new Map<string, CachedPoExtractionEntry>();

  constructor(maxEntries = MAX_PO_MEMORY_CACHE_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  private static makeKey(sha256: string, version: string): string {
    return `${sha256}:${version}`;
  }

  get(sha256: string, version: string): CachedPoExtractionEntry | null {
    return this.store.get(BoundedPoExtractionCache.makeKey(sha256, version)) ?? null;
  }

  set(sha256: string, entry: CachedPoExtractionEntry): void {
    const key = BoundedPoExtractionCache.makeKey(sha256, entry.extractionVersion);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, entry);
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
}

export const sharedPoExtractionCache = new BoundedPoExtractionCache(MAX_PO_MEMORY_CACHE_ENTRIES);

export interface ExtractPoOptions {
  geminiClient?: GeminiTextClient;
  cache?: BoundedPoExtractionCache;
  bypassCache?: boolean;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  retry?: GeminiRetryDelayOptions;
  signal?: AbortSignal;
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
  return `${msg} (received: ${rawText.trim().slice(0, 120)})`;
}

function parseExtractedPoResponse(
  rawText: string,
): { ok: true; data: ExtractedPurchaseOrder } | { ok: false; errorSummary: string } {
  const normalized = unwrapJsonMarkdownFence(rawText);
  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(normalized);
  } catch (err) {
    return { ok: false, errorSummary: formatZodIssues(normalized, err) };
  }

  const parsed = ExtractedPurchaseOrderSchema.safeParse(jsonValue);
  if (!parsed.success) {
    return { ok: false, errorSummary: formatZodIssues(rawText, parsed.error) };
  }
  return { ok: true, data: parsed.data };
}

function hasUsablePoContent(extracted: ExtractedPurchaseOrder): boolean {
  const headerFound =
    (extracted.po_reference.found && Boolean(extracted.po_reference.value?.trim())) ||
    (extracted.supplier_name.found && Boolean(extracted.supplier_name.value?.trim())) ||
    (extracted.currency.found && Boolean(extracted.currency.value?.trim())) ||
    (extracted.valid_from.found && Boolean(extracted.valid_from.value?.trim())) ||
    (extracted.valid_until.found && Boolean(extracted.valid_until.value?.trim())) ||
    (extracted.subtotal.found && Boolean(extracted.subtotal.value?.trim())) ||
    (extracted.tax_amount.found && Boolean(extracted.tax_amount.value?.trim())) ||
    (extracted.total.found && Boolean(extracted.total.value?.trim()));

  const hasLineContent = extracted.line_items.some(
    (item) =>
      Boolean(item.description?.trim()) ||
      Boolean(item.quantity?.trim()) ||
      Boolean(item.unit_price?.trim()) ||
      Boolean(item.amount?.trim()),
  );

  return headerFound || hasLineContent;
}

function computeRemainingAttemptTimeoutMs(deadlineAt: number, perAttemptTimeoutMs: number): number {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) {
    throw new PoExtractionError(
      504,
      'EXTRACTION_TIMEOUT',
      'Purchase order extraction timed out. Please try again.',
    );
  }
  return Math.min(perAttemptTimeoutMs, remaining);
}

async function runPoModelWithSingleRetry(
  client: GeminiTextClient,
  model: string,
  pdfBase64: string,
  responseJsonSchema: Record<string, unknown>,
  perAttemptTimeoutMs: number,
  deadlineAt: number,
  signal?: AbortSignal,
): Promise<ExtractedPurchaseOrder> {
  let promptText = PO_EXTRACTION_PROMPT;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (signal?.aborted) {
      throw new PoExtractionError(499, 'EXTRACTION_CANCELLED', 'Extraction request was cancelled');
    }

    const attemptTimeoutMs = computeRemainingAttemptTimeoutMs(deadlineAt, perAttemptTimeoutMs);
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
      systemInstruction: PO_EXTRACTION_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseJsonSchema,
      temperature: 0,
      timeoutMs: attemptTimeoutMs,
      signal,
    });

    const parsed = parseExtractedPoResponse(rawText);
    if (parsed.ok) {
      return parsed.data;
    }

    if (attempt === 1) {
      promptText = buildPoExtractionRetryPrompt(parsed.errorSummary);
      continue;
    }

    throw new PoSchemaValidationFailure(
      `Model ${model} returned invalid purchase order extraction JSON after retry: ${parsed.errorSummary}`,
    );
  }

  throw new PoSchemaValidationFailure(`Model ${model} exhausted validation retries`);
}

function buildSuggestedVendors(
  supplierNameRaw: string | null,
  vendors: ReadonlyArray<Vendor>,
  minScore: number,
): PoDraftVendorSuggestion[] {
  const supplierNorm = supplierNameRaw ? normalizeVendorName(supplierNameRaw) : '';
  if (!supplierNorm) return [];

  const matches: PoDraftVendorSuggestion[] = [];
  for (const vendor of vendors) {
    let bestScore = tokenAwareLevenshteinSimilarity(supplierNorm, vendor.normalized_name);
    let matchedVia: 'name' | 'alias' = 'name';
    for (const alias of vendor.aliases) {
      const aliasNorm = normalizeVendorName(alias);
      if (!aliasNorm) continue;
      const score = tokenAwareLevenshteinSimilarity(supplierNorm, aliasNorm);
      if (score > bestScore) {
        bestScore = score;
        matchedVia = 'alias';
      }
    }
    if (bestScore >= minScore) {
      matches.push({
        vendor_id: vendor.id,
        vendor_name: vendor.name,
        status: vendor.status,
        score: bestScore,
        matched_via: matchedVia,
      });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.vendor_id.localeCompare(b.vendor_id))
    .slice(0, 3);
}

function buildDocumentWarnings(extracted: ExtractedPurchaseOrder): string[] {
  const warnings: string[] = [];
  if (extracted.document_type === 'invoice') {
    warnings.push(
      'This document appears to be an invoice rather than a purchase order. Verify the fields carefully or process it under Process invoice instead.',
    );
  } else if (extracted.document_type === 'other') {
    warnings.push(
      'This PDF may not be a purchase order. Verify every extracted detail carefully before saving.',
    );
  } else if (extracted.document_type === 'unclear') {
    warnings.push(
      'Document type could not be verified automatically. Review every field carefully before saving.',
    );
  }
  return warnings;
}

/**
 * Build an editable PO draft with strictly deterministic, unambiguous server suggestions
 * (leaving missing/ambiguous dates, currency, and tax empty).
 */
export function buildPoExtractionDraft(params: {
  fileName: string;
  sha256: string;
  pageCount: number;
  model: string;
  cacheHit: boolean;
  extractionVersion: string;
  extracted: ExtractedPurchaseOrder;
  vendors: ReadonlyArray<Vendor>;
  settings: Pick<SettingsMap, 'vendor_match_lookalike_threshold'>;
}): PurchaseOrderExtractionDraft {
  const { extracted } = params;

  const validFromParsed = parseDeterministicDate(
    extracted.valid_from.value,
    extracted.valid_from.found,
  );
  const validUntilParsed = parseDeterministicDate(
    extracted.valid_until.value,
    extracted.valid_until.found,
  );

  const normalizedCurrency = normalizeCurrency(
    extracted.currency.value,
    extracted.currency.found,
  );
  const suggestedCurrency = normalizedCurrency === 'USD' ? 'USD' : null;

  const suggestedPoRef =
    extracted.po_reference.found && extracted.po_reference.value
      ? extracted.po_reference.value.trim() || null
      : null;

  const lineItems: PoDraftLineItemSuggestion[] = extracted.line_items.map((item) => ({
    description: item.description?.trim() ?? '',
    quantity: parsePrintedNumericToDecimalString(item.quantity, PO_MAX_QUANTITY_DECIMALS),
    unit_price: parsePrintedNumericToDecimalString(
      item.unit_price,
      PO_MAX_UNIT_PRICE_DECIMALS,
    ),
    printed_amount: parsePrintedNumericToDecimalString(item.amount, PO_MAX_MONEY_DECIMALS),
  }));

  const supplierValue =
    extracted.supplier_name.found && extracted.supplier_name.value
      ? extracted.supplier_name.value.trim()
      : null;

  return PurchaseOrderExtractionDraftSchema.parse({
    file_name: params.fileName,
    sha256: params.sha256,
    page_count: params.pageCount,
    model: params.model,
    cache_hit: params.cacheHit,
    extraction_version: params.extractionVersion,
    document_type: extracted.document_type,
    warnings: buildDocumentWarnings(extracted),
    extracted,
    suggestions: {
      po_reference: suggestedPoRef,
      currency: suggestedCurrency,
      valid_from_iso: validFromParsed.iso,
      valid_from_ambiguous: validFromParsed.ambiguous,
      valid_until_iso: validUntilParsed.iso,
      valid_until_ambiguous: validUntilParsed.ambiguous,
      subtotal: parsePrintedNumericToDecimalString(
        extracted.subtotal.found ? extracted.subtotal.value : null,
        PO_MAX_MONEY_DECIMALS,
      ),
      tax_amount: parsePrintedNumericToDecimalString(
        extracted.tax_amount.found ? extracted.tax_amount.value : null,
        PO_MAX_MONEY_DECIMALS,
      ),
      total: parsePrintedNumericToDecimalString(
        extracted.total.found ? extracted.total.value : null,
        PO_MAX_MONEY_DECIMALS,
      ),
      line_items: lineItems,
      suggested_vendors: buildSuggestedVendors(
        supplierValue,
        params.vendors,
        params.settings.vendor_match_lookalike_threshold,
      ),
    },
  });
}

/**
 * Validate an uploaded PO PDF buffer in memory, extract a transient draft via Gemini (or
 * bounded in-memory cache), and return server-parsed unambiguous suggestions without DB writes.
 */
export async function extractPurchaseOrderFromPdfBuffer(
  db: SqliteDb,
  params: {
    buffer: Buffer;
    originalFileName: string;
    env: Pick<AppEnv, 'geminiApiKey' | 'geminiModel' | 'geminiFallbackModel'>;
  },
  options: ExtractPoOptions = {},
): Promise<PurchaseOrderExtractionDraft> {
  const settings = getAllSettings(db);
  const displayFileName = sanitizeDisplayFilename(params.originalFileName, 'purchase-order.pdf');

  let validated;
  try {
    validated = await validatePdfBuffer(params.buffer, {
      maxUploadSizeMb: settings.max_upload_size_mb,
      maxPages: settings.max_pages,
    });
  } catch (err) {
    if (err instanceof IntakeError) {
      if (err.code === 'FILE_TOO_LARGE') {
        throw new PoExtractionError(413, err.code, err.message);
      }
      throw new PoExtractionError(422, err.code, err.message);
    }
    throw err;
  }

  const cache = options.cache ?? sharedPoExtractionCache;
  let extracted: ExtractedPurchaseOrder;
  let usedModel = params.env.geminiModel;
  let cacheHit = false;

  const cached = !options.bypassCache
    ? cache.get(validated.sha256, PO_EXTRACTION_VERSION)
    : null;

  if (cached) {
    extracted = cached.extracted;
    usedModel = cached.model;
    cacheHit = true;
  } else {
    let client: GeminiTextClient;
    try {
      client = options.geminiClient ?? createGeminiClient(params.env.geminiApiKey);
    } catch (err) {
      throw new PoExtractionError(
        503,
        'GEMINI_UNAVAILABLE',
        redactSecrets(
          err instanceof Error
            ? `Purchase order reader is unavailable (${err.message}). Try again shortly.`
            : 'Purchase order reader is unavailable. Try again shortly.',
        ),
      );
    }

    const pdfBase64 = validated.buffer.toString('base64');
    const responseJsonSchema = buildPoExtractionJsonSchema();
    const perAttemptTimeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
    const totalTimeoutMs =
      options.totalTimeoutMs ??
      (options.timeoutMs !== undefined
        ? Math.max(options.timeoutMs * 2, options.timeoutMs)
        : DEFAULT_PO_EXTRACTION_DEADLINE_MS);
    const deadlineAt = Date.now() + totalTimeoutMs;

    try {
      extracted = await runPoModelWithSingleRetry(
        client,
        params.env.geminiModel,
        pdfBase64,
        responseJsonSchema,
        perAttemptTimeoutMs,
        deadlineAt,
        options.signal,
      );
    } catch (primaryErr) {
      if (options.signal?.aborted) {
        throw new PoExtractionError(499, 'EXTRACTION_CANCELLED', 'Extraction request was cancelled');
      }
      if (primaryErr instanceof PoExtractionError) {
        throw primaryErr;
      }
      if (primaryErr instanceof PoSchemaValidationFailure) {
        throw new PoExtractionError(
          422,
          'EXTRACTION_VALIDATION_FAILED',
          'Could not read structured purchase order fields from this PDF',
        );
      }

      const remainingBeforeRetry = deadlineAt - Date.now();
      if (remainingBeforeRetry <= 0) {
        throw new PoExtractionError(
          504,
          'EXTRACTION_TIMEOUT',
          'Purchase order extraction timed out. Please try again.',
        );
      }

      const classified = classifyGeminiError(primaryErr);
      if (!classified.retryableFallback) {
        throw new PoExtractionError(
          503,
          'GEMINI_UNAVAILABLE',
          'Purchase order extraction is temporarily unavailable. Please try again shortly.',
        );
      }

      const delayMs = computeGeminiRetryDelayMs(0, options.retry);
      if (delayMs > 0 && remainingBeforeRetry <= delayMs) {
        throw new PoExtractionError(
          504,
          'EXTRACTION_TIMEOUT',
          'Purchase order extraction timed out. Please try again.',
        );
      }
      await waitRetryDelay(delayMs, options.retry?.sleep);

      if (options.signal?.aborted) {
        throw new PoExtractionError(499, 'EXTRACTION_CANCELLED', 'Extraction request was cancelled');
      }

      usedModel = params.env.geminiFallbackModel;
      try {
        extracted = await runPoModelWithSingleRetry(
          client,
          usedModel,
          pdfBase64,
          responseJsonSchema,
          perAttemptTimeoutMs,
          deadlineAt,
          options.signal,
        );
      } catch (secondErr) {
        if (options.signal?.aborted) {
          throw new PoExtractionError(499, 'EXTRACTION_CANCELLED', 'Extraction request was cancelled');
        }
        if (secondErr instanceof PoExtractionError) {
          throw secondErr;
        }
        if (secondErr instanceof PoSchemaValidationFailure) {
          throw new PoExtractionError(
            422,
            'EXTRACTION_VALIDATION_FAILED',
            'Could not read structured purchase order fields from this PDF',
          );
        }
        if (deadlineAt - Date.now() <= 0) {
          throw new PoExtractionError(
            504,
            'EXTRACTION_TIMEOUT',
            'Purchase order extraction timed out. Please try again.',
          );
        }
        throw new PoExtractionError(
          503,
          'GEMINI_UNAVAILABLE',
          'Purchase order extraction is temporarily unavailable after retries. Please try again shortly.',
        );
      }
    }

    if (!hasUsablePoContent(extracted)) {
      throw new PoExtractionError(
        422,
        'UNUSABLE_PO_DRAFT',
        'No readable purchase order fields were found in this PDF',
      );
    }

    cache.set(validated.sha256, {
      extracted,
      model: usedModel,
      extractionVersion: PO_EXTRACTION_VERSION,
    });
  }

  if (!hasUsablePoContent(extracted)) {
    throw new PoExtractionError(
      422,
      'UNUSABLE_PO_DRAFT',
      'No readable purchase order fields were found in this PDF',
    );
  }

  const vendors = listVendors(db);
  return buildPoExtractionDraft({
    fileName: displayFileName,
    sha256: validated.sha256,
    pageCount: validated.pageCount,
    model: usedModel,
    cacheHit,
    extractionVersion: PO_EXTRACTION_VERSION,
    extracted,
    vendors,
    settings,
  });
}
