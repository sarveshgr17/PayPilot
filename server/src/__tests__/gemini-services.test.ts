import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiError } from '@google/genai';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractedInvoice } from '@paypilot/shared';
import { loadEnv } from '../config/env.js';
import {
  buildExplanationPrompt,
  EXPLANATION_SYSTEM_INSTRUCTION,
} from '../config/explanation-prompt.js';
import {
  buildExtractionJsonSchema,
  EXTRACTION_VERSION,
} from '../config/extraction-prompt.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { getCachedExtraction, putCachedExtraction } from '../db/extraction-cache.repo.js';
import { runMigrations } from '../db/migrations.js';
import { SEED_PURCHASE_ORDERS, SEED_VENDORS } from '../db/seed-data.js';
import { seedReferenceData } from '../db/seed.js';
import { normaliseInvoice } from '../rules/normalisation.js';
import {
  classifyGeminiError,
  computeGeminiRetryDelayMs,
  type GeminiGenerateContentRequest,
  type GeminiTextClient,
} from '../services/gemini-client.js';
import {
  buildFallbackExplanation,
  generateRunExplanation,
} from '../services/gemini-explanation.js';
import {
  ExtractionError,
  extractInvoiceWithGemini,
} from '../services/gemini-extraction.js';

function makeValidExtracted(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendor_name: { value: 'Northstar Industrial Supply Inc', found: true, confidence: 0.99 },
    vendor_address: { value: '420 Industrial Pkwy, Chicago, IL', found: true, confidence: 0.95 },
    vendor_tax_id: { value: '94-3827104', found: true, confidence: 0.99 },
    invoice_number: { value: 'NS-2026-1001', found: true, confidence: 0.99 },
    invoice_date: { value: '2026-10-15', found: true, confidence: 0.99 },
    due_date: { value: '2026-11-14', found: true, confidence: 0.99 },
    currency: { value: 'USD', found: true, confidence: 0.99 },
    subtotal: { value: 2000, found: true, confidence: 0.99 },
    tax_amount: { value: 160, found: true, confidence: 0.99 },
    tax_rate: { value: 8, found: true, confidence: 0.99 },
    total: { value: 2160, found: true, confidence: 0.99 },
    po_references: ['PO-2026-1001'],
    line_items: [
      {
        description: 'Heavy-Duty Torque Wrench Set',
        quantity: 10,
        unit_price: 120,
        amount: 1200,
      },
    ],
    consistency_evidence: [],
    ...overrides,
  };
}

describe('Gemini extraction, retry, and explanation services', () => {
  const tempDirs: string[] = [];
  const dbs: SqliteDb[] = [];

  function createSeededDb(): SqliteDb {
    const dir = mkdtempSync(path.join(tmpdir(), 'paypilot-p4-gemini-'));
    tempDirs.push(dir);
    const db = openDatabase(path.join(dir, 'app.db'));
    dbs.push(db);
    runMigrations(db);
    seedReferenceData(db);
    return db;
  }

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses extraction_cache when hit and populates cache on primary model success', async () => {
    const db = createSeededDb();
    const env = loadEnv({
      GEMINI_API_KEY: 'test-secret-api-key',
      GEMINI_MODEL: 'gemini-primary-test',
      GEMINI_FALLBACK_MODEL: 'gemini-fallback-test',
    });

    const samplePdf = Buffer.from('%PDF-1.4 sample payload', 'utf8');
    const hash = 'abc123hash';
    const expected = makeValidExtracted();

    const calls: GeminiGenerateContentRequest[] = [];
    const mockClient: GeminiTextClient = {
      generateContent: (req) => {
        calls.push(req);
        return Promise.resolve(JSON.stringify(expected));
      },
    };

    const first = await extractInvoiceWithGemini(db, samplePdf, hash, env, {
      geminiClient: mockClient,
    });
    expect(first.cacheHit).toBe(false);
    expect(first.model).toBe('gemini-primary-test');
    expect(first.attempts).toBe(1);
    expect(first.extracted).toEqual(expected);
    expect(calls).toHaveLength(1);

    // Strip $schema from responseJsonSchema for @google/genai compatibility
    expect(calls[0]?.responseJsonSchema).toBeDefined();
    expect(
      (calls[0]?.responseJsonSchema as Record<string, unknown>).$schema,
    ).toBeUndefined();

    // Cached entry should bypass Gemini completely on second call
    const cached = getCachedExtraction(db, hash, EXTRACTION_VERSION);
    expect(cached?.extracted_json).toEqual(expected);

    const second = await extractInvoiceWithGemini(db, samplePdf, hash, env, {
      geminiClient: {
        generateContent: () => Promise.reject(new Error('Should not call Gemini on cache hit')),
      },
    });
    expect(second.cacheHit).toBe(true);
    expect(second.attempts).toBe(0);
    expect(second.extracted).toEqual(expected);
  });

  it('retries once with validation error feedback on malformed output and throws ExtractionError after retry exhaustion', async () => {
    const db = createSeededDb();
    const env = loadEnv({
      GEMINI_API_KEY: 'test-secret-api-key',
      GEMINI_MODEL: 'gemini-primary-test',
      GEMINI_FALLBACK_MODEL: 'gemini-fallback-test',
    });

    const valid = makeValidExtracted();
    const retryPrompts: string[] = [];
    let attemptCount = 0;

    const recoveringClient: GeminiTextClient = {
      generateContent: (req) => {
        attemptCount += 1;
        const parts = req.contents as Array<{ text?: string }>;
        retryPrompts.push(parts[1]?.text ?? '');
        if (attemptCount === 1) {
          return Promise.resolve(JSON.stringify({ invalid: true }));
        }
        return Promise.resolve(JSON.stringify(valid));
      },
    };

    const recovered = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 retry'),
      'hash-retry-ok',
      env,
      { geminiClient: recoveringClient },
    );
    expect(recovered.attempts).toBe(2);
    expect(retryPrompts[1]).toContain('PREVIOUS OUTPUT FAILED VALIDATION');
    expect(recovered.extracted).toEqual(valid);

    // Malformed JSON on both attempts must fail with ExtractionError without fallback switch
    const failingModels: string[] = [];
    const alwaysMalformedClient: GeminiTextClient = {
      generateContent: (req) => {
        failingModels.push(req.model);
        return Promise.resolve('{ not-json');
      },
    };

    await expect(
      extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 bad'), 'hash-bad-json', env, {
        geminiClient: alwaysMalformedClient,
      }),
    ).rejects.toThrowError(ExtractionError);
    expect(failingModels).toEqual(['gemini-primary-test', 'gemini-primary-test']);
  });

  it('falls back on 429, 5xx, and timeouts; fails fast on non-retryable 4xx without leaking secrets', async () => {
    const db = createSeededDb();
    const env = loadEnv({
      GEMINI_API_KEY: 'secret-value-never-leak',
      GEMINI_MODEL: 'gemini-primary-test',
      GEMINI_FALLBACK_MODEL: 'gemini-fallback-test',
    });
    const valid = makeValidExtracted();

    // 429 rate limit -> fallback succeeds
    const rateLimitModels: string[] = [];
    const rateLimitClient: GeminiTextClient = {
      generateContent: (req) => {
        rateLimitModels.push(req.model);
        if (req.model === 'gemini-primary-test') {
          return Promise.reject(new ApiError({ status: 429, message: 'Quota exceeded' }));
        }
        return Promise.resolve(JSON.stringify(valid));
      },
    };

    const after429 = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 429'),
      'hash-429',
      env,
      { geminiClient: rateLimitClient },
    );
    expect(after429.model).toBe('gemini-fallback-test');
    expect(rateLimitModels).toEqual(['gemini-primary-test', 'gemini-fallback-test']);

    // 503 server error -> fallback also retries once on schema error then succeeds
    const serverErrCalls: string[] = [];
    const serverErrClient: GeminiTextClient = {
      generateContent: (req) => {
        serverErrCalls.push(req.model);
        if (req.model === 'gemini-primary-test') {
          return Promise.reject(new ApiError({ status: 503, message: 'Service unavailable' }));
        }
        if (serverErrCalls.length === 2) {
          return Promise.resolve('{"bad":1}');
        }
        return Promise.resolve(JSON.stringify(valid));
      },
    };
    const after503 = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 503'),
      'hash-503',
      env,
      { geminiClient: serverErrClient },
    );
    expect(after503.model).toBe('gemini-fallback-test');
    expect(after503.attempts).toBe(3);

    // Timeout on primary AND fallback -> ExtractionError
    const timeoutErr = new Error('Request timed out');
    timeoutErr.name = 'AbortError';
    const timeoutCalls: string[] = [];
    const timeoutClient: GeminiTextClient = {
      generateContent: (req) => {
        timeoutCalls.push(req.model);
        return Promise.reject(timeoutErr);
      },
    };
    await expect(
      extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 to'), 'hash-timeout', env, {
        geminiClient: timeoutClient,
      }),
    ).rejects.toThrowError(ExtractionError);
    expect(timeoutCalls).toEqual(['gemini-primary-test', 'gemini-fallback-test']);

    // Non-retryable 401/400 fails fast without calling fallback and redacts secrets
    const nonRetryCalls: string[] = [];
    const badKeyClient: GeminiTextClient = {
      generateContent: (req) => {
        nonRetryCalls.push(req.model);
        return Promise.reject(
          new ApiError({ status: 400, message: 'Invalid request key=AIzaSecretToken123' }),
        );
      },
    };
    try {
      await extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 400'), 'hash-400', env, {
        geminiClient: badKeyClient,
      });
      expect.unreachable('Expected ExtractionError');
    } catch (err) {
      expect(err).toBeInstanceOf(ExtractionError);
      expect((err as Error).message).not.toContain('AIzaSecretToken123');
    }
    expect(nonRetryCalls).toEqual(['gemini-primary-test']);

    // Pre-existing cache entry still untouched on other hash
    putCachedExtraction(db, {
      file_hash: 'pre-existing',
      extraction_version: EXTRACTION_VERSION,
      model: 'cached-model',
      extracted_json: valid,
      created_at: '2026-11-28T00:00:00.000Z',
    });
    expect(getCachedExtraction(db, 'pre-existing', EXTRACTION_VERSION)?.model).toBe('cached-model');
  });

  it('generates structured-only explanations and falls back deterministically with all required context', async () => {
    const env = loadEnv({
      GEMINI_API_KEY: 'super-secret-gemini-key',
      GEMINI_MODEL: 'gemini-primary-test',
      GEMINI_FALLBACK_MODEL: 'gemini-fallback-test',
    });

    const normalised = normaliseInvoice(
      makeValidExtracted({
        invoice_number: { value: null, found: false, confidence: 0 },
        currency: { value: null, found: false, confidence: 0 },
      }),
    );

    const lookalikeCtx = {
      decision: 'Request info' as const,
      risk_score: 100,
      decision_reasons: [
        { signal_id: 'required_fields_missing', tier: 2 as const, severity: 'high' as const, summary: 'Missing fields' },
        { signal_id: 'vendor_lookalike', tier: 3 as const, severity: 'high' as const, summary: 'Lookalike vendor' },
        { signal_id: 'cumulative_billing_exceeded', tier: 3 as const, severity: 'high' as const, summary: 'Overrun' },
      ],
      vendor_match: {
        outcome: 'lookalike' as const,
        matched_vendor: null,
        score: 0.75,
        candidates: [
          {
            vendor_id: 'VND-007',
            vendor_name: 'Horizon Semiconductor Supply Inc',
            status: 'approved' as const,
            score: 0.75,
            matched_via: 'name' as const,
          },
        ],
        notes: ['Potential lookalike of Horizon Semiconductor Supply Inc'],
      },
      po_match: {
        outcome: 'found' as const,
        po: null,
        references: ['PO-2026-1004'],
        notes: [],
      },
      normalised,
      rules: [
        {
          id: 'required_fields',
          name: 'Required Fields',
          status: 'fail' as const,
          severity: 'high' as const,
          detail: 'Missing required fields',
          evidence: { missing_fields: ['invoice_number', 'currency'] },
        },
        {
          id: 'cumulative_billing',
          name: 'Cumulative PO Billing',
          status: 'fail' as const,
          severity: 'high' as const,
          detail: 'Cumulative overrun',
          evidence: {
            po_total_cents: 1_000_000,
            po_cap_cents: 1_020_000,
            prior_billed_cents: 750_000,
            projected_billed_cents: 1_050_000,
            prior_ledger: [
              { run_id: 'run-4a', invoice_number_norm: 'SCI401', amount_cents: 400_000 },
              { run_id: 'run-4b', invoice_number_norm: 'SCI402', amount_cents: 350_000 },
            ],
          },
        },
      ],
      billed_lines: [],
    };

    // Inspect serialized Gemini prompt: must contain clean business facts and NO secrets, PDF data, or internal rule IDs
    const capturedRequests: GeminiGenerateContentRequest[] = [];
    const okClient: GeminiTextClient = {
      generateContent: (req) => {
        capturedRequests.push(req);
        return Promise.resolve(
          'More information is needed because the invoice number and currency are missing. Please confirm vendor details directly with Horizon Semiconductor Supply Inc and review the purchase order overrun.',
        );
      },
    };
    const resOk = await generateRunExplanation(lookalikeCtx, env, { geminiClient: okClient });
    expect(resOk.source).toBe('gemini');
    expect(resOk.explanation).toContain('invoice number and currency');
    const serialized = JSON.stringify(capturedRequests[0]);
    expect(serialized).not.toContain('super-secret-gemini-key');
    expect(serialized).not.toContain('inlineData');
    expect(serialized).not.toContain('%PDF-');
    expect(serialized).not.toContain('required_fields_missing');
    expect(serialized).not.toContain('cumulative_billing_exceeded');
    expect(serialized).not.toContain('"risk_score"');

    // Gemini outage -> deterministic fallback uses natural AP language with missing fields, lookalike check, and PO overrun
    const outageClient: GeminiTextClient = {
      generateContent: () => Promise.reject(new ApiError({ status: 503, message: 'Down' })),
    };
    const resFallback = await generateRunExplanation(lookalikeCtx, env, {
      geminiClient: outageClient,
    });
    expect(resFallback.source).toBe('fallback');
    expect(resFallback.explanation).toContain('Request info');
    expect(resFallback.explanation).toContain('invoice number and currency');
    expect(resFallback.explanation).toContain('Horizon Semiconductor Supply Inc');
    expect(resFallback.explanation).toContain('SCI401 for $4,000.00');
    expect(resFallback.explanation).toContain('$10,500.00');
    expect(resFallback.explanation).toContain('$500.00');
    expect(resFallback.explanation).not.toContain('cumulative_billing');
    expect(resFallback.explanation).not.toContain('required_fields');
    expect(resFallback.explanation).not.toContain('VND-007');
    expect(resFallback.explanation).not.toMatch(/risk score/i);

    const directText = buildFallbackExplanation(lookalikeCtx);
    expect(directText).toBe(resFallback.explanation);
  });

  function makeRetryBaseExtracted(): ExtractedInvoice {
    return makeValidExtracted({
      invoice_number: { value: 'NS-2026-990', found: true, confidence: 0.99 },
      invoice_date: { value: '2026-11-10', found: true, confidence: 0.99 },
      due_date: { value: '2026-12-10', found: true, confidence: 0.99 },
      line_items: [
        {
          description: 'Heavy-Duty Torque Wrench Set',
          quantity: 10,
          unit_price: 120,
          amount: 1200,
        },
        {
          description: 'Stainless Fastener Assortment Kit',
          quantity: 20,
          unit_price: 40,
          amount: 800,
        },
      ],
    });
  }

  function setupServerDb(envOverrides: Record<string, string> = {}) {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'paypilot-gemini-retry-'));
    tempDirs.push(tempDir);
    const uploadDir = path.join(tempDir, 'uploads');
    mkdirSync(uploadDir, { recursive: true });
    const dbPath = path.join(tempDir, 'app.db');
    const db = openDatabase(dbPath);
    dbs.push(db);
    runMigrations(db);
    seedReferenceData(db);
    const env = loadEnv({
      DATABASE_PATH: dbPath,
      UPLOAD_DIR: uploadDir,
      DEMO_MODE: 'true',
      GEMINI_API_KEY: 'test-key-never-leak',
      ...envOverrides,
    });
    return { tempDir, uploadDir, db, env };
  }

  it('strips nested schema defaults recursively and parses markdown-fenced JSON extraction responses', async () => {
    const schemaJson = buildExtractionJsonSchema();
    const serializedSchema = JSON.stringify(schemaJson);
    expect(schemaJson.$schema).toBeUndefined();
    expect(serializedSchema).not.toContain('"$schema"');
    expect(serializedSchema).not.toContain('"default"');

    const { db, env } = setupServerDb();
    const expected = makeRetryBaseExtracted();
    const client: GeminiTextClient = {
      generateContent: () =>
        Promise.resolve(`\`\`\`json\n${JSON.stringify(expected)}\n\`\`\``),
    };

    const res = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 fenced'),
      'hash-fenced',
      env,
      { geminiClient: client },
    );
    expect(res.attempts).toBe(1);
    expect(res.extracted).toEqual(expected);
  });

  it('classifies SDK ApiError and Node/Undici cause errors cleanly, uses bounded exponential backoff with jitter, distinguishes identical-model retries, and skips retries on non-retryable errors', async () => {
    // SDK ApiError HTTP status classification
    expect(classifyGeminiError(new ApiError({ status: 429, message: 'Rate limited' }))).toMatchObject({
      retryableFallback: true,
      statusCode: 429,
      isTimeout: false,
    });
    expect(classifyGeminiError(new ApiError({ status: 503, message: 'Service unavailable' }))).toMatchObject({
      retryableFallback: true,
      statusCode: 503,
      isTimeout: false,
    });
    expect(classifyGeminiError(new ApiError({ status: 400, message: 'Bad request key=SecretKey99' }))).toEqual({
      retryableFallback: false,
      statusCode: 400,
      isTimeout: false,
      safeMessage: 'Bad request key=[REDACTED]',
    });

    // Timeout / Abort / Node-Undici error codes propagated via err.cause
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    expect(classifyGeminiError(abortErr)).toMatchObject({
      retryableFallback: true,
      isTimeout: true,
      statusCode: null,
    });

    const causeTimeoutErr = new TypeError('request interrupted', {
      cause: Object.assign(new Error('connect timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
    expect(classifyGeminiError(causeTimeoutErr)).toMatchObject({
      retryableFallback: true,
      isTimeout: true,
      statusCode: null,
    });

    const causeNetworkErr = new TypeError('upstream socket closed', {
      cause: { code: 'ECONNRESET' },
    });
    expect(classifyGeminiError(causeNetworkErr)).toMatchObject({
      retryableFallback: true,
      isTimeout: false,
      statusCode: null,
    });

    // Bounded exponential backoff with jitter & cap
    const d0Min = computeGeminiRetryDelayMs(0, {
      baseDelayMs: 500,
      maxDelayMs: 2_000,
      random: () => 0,
    });
    const d0Max = computeGeminiRetryDelayMs(0, {
      baseDelayMs: 500,
      maxDelayMs: 2_000,
      random: () => 1,
    });
    const d4Bounded = computeGeminiRetryDelayMs(4, {
      baseDelayMs: 500,
      maxDelayMs: 2_000,
      random: () => 1,
    });
    expect(d0Min).toBe(250);
    expect(d0Max).toBe(500);
    expect(d4Bounded).toBe(2_000);
    expect(computeGeminiRetryDelayMs(0, { baseDelayMs: 0, maxDelayMs: 2_000 })).toBe(0);

    // Identical primary and fallback models -> delayed retry using bounded backoff
    const { db, env } = setupServerDb({
      GEMINI_MODEL: 'gemini-shared-model',
      GEMINI_FALLBACK_MODEL: 'gemini-shared-model',
    });
    const recordedDelays: number[] = [];
    const expected = makeRetryBaseExtracted();
    let callNum = 0;

    const sameModelRecoverClient: GeminiTextClient = {
      generateContent: () => {
        callNum += 1;
        if (callNum === 1) {
          return Promise.reject(new ApiError({ status: 429, message: 'Slow down' }));
        }
        return Promise.resolve(JSON.stringify(expected));
      },
    };
    const delayedRes = await extractInvoiceWithGemini(
      db,
      Buffer.from('%PDF-1.4 delayed-retry'),
      'hash-delayed-retry',
      env,
      {
        geminiClient: sameModelRecoverClient,
        retry: {
          baseDelayMs: 250,
          maxDelayMs: 5_000,
          random: () => 1,
          sleep: (ms) => {
            recordedDelays.push(ms);
            return Promise.resolve();
          },
        },
      },
    );
    expect(recordedDelays).toEqual([250]);
    expect(delayedRes.retryMode).toBe('delayed_retry');
    expect(delayedRes.model).toBe('gemini-shared-model');

    // When identical-model delayed retry also fails, error message reports delayed retry (not fallback)
    const always503Client: GeminiTextClient = {
      generateContent: () => Promise.reject(new ApiError({ status: 503, message: 'Overloaded' })),
    };
    await expect(
      extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 fail-both'), 'hash-fail-both', env, {
        geminiClient: always503Client,
        retry: {
          baseDelayMs: 400,
          maxDelayMs: 2_000,
          random: () => 1,
          sleep: (ms) => {
            recordedDelays.push(ms);
            return Promise.resolve();
          },
        },
      }),
    ).rejects.toThrowError(/after delayed retry/i);
    expect(recordedDelays).toEqual([250, 400]);

    // Non-retryable 400 produces zero sleeps and zero second attempt in both extraction and explanation
    const nonRetrySleeps: number[] = [];
    const nonRetryCalls: string[] = [];
    const nonRetryClient: GeminiTextClient = {
      generateContent: (req) => {
        nonRetryCalls.push(req.model);
        return Promise.reject(new ApiError({ status: 400, message: 'Bad schema request' }));
      },
    };
    await expect(
      extractInvoiceWithGemini(db, Buffer.from('%PDF-1.4 400'), 'hash-non-retry', env, {
        geminiClient: nonRetryClient,
        retry: {
          baseDelayMs: 500,
          sleep: (ms) => {
            nonRetrySleeps.push(ms);
            return Promise.resolve();
          },
        },
      }),
    ).rejects.toThrowError(ExtractionError);
    expect(nonRetryCalls).toHaveLength(1);
    expect(nonRetrySleeps).toEqual([]);

    const expNonRetry = await generateRunExplanation(
      {
        decision: 'Approve',
        risk_score: 0,
        decision_reasons: [],
        vendor_match: { outcome: 'exact_or_alias_match', matched_vendor: SEED_VENDORS[0] ?? null, score: 1, candidates: [], notes: [] },
        po_match: { outcome: 'found', po: SEED_PURCHASE_ORDERS[0] ?? null, references: ['PO-2026-1001'], notes: [] },
        normalised: normaliseInvoice(expected),
        rules: [],
        billed_lines: [],
      },
      env,
      {
        geminiClient: nonRetryClient,
        retry: {
          baseDelayMs: 500,
          sleep: (ms) => {
            nonRetrySleeps.push(ms);
            return Promise.resolve();
          },
        },
      },
    );
    expect(expNonRetry.source).toBe('fallback');
    expect(nonRetryCalls).toHaveLength(2); // 1 from extraction + 1 from explanation, zero retries
    expect(nonRetrySleeps).toEqual([]);
  });

  it('produces plain-English AP explanations and jargon-free prompts across Approve, Flag for review, Reject, and Request info', () => {
    const forbiddenTerms = [
      'required_fields',
      'positive_amount',
      'invoice_consistency',
      'line_items_sum',
      'tax_arithmetic',
      'tax_id_match',
      'amount_vs_po',
      'line_items_vs_po',
      'cumulative_billing',
      'date_validity',
      'duplicate_detection',
      'currency_match',
      'vendor_lookalike',
      'required_fields_missing',
      'cumulative_billing_exceeded',
      'risk score',
      'risk_score',
      'edit distance',
      'signal_id',
      ' e4',
      ' bps',
      'pipeline stage',
      'matching algorithm',
    ];

    const extractPromptFactsSection = (prompt: string): string => {
      const marker = 'Invoice review facts:\n';
      const idx = prompt.indexOf(marker);
      expect(idx).toBeGreaterThan(-1);
      return prompt.slice(idx + marker.length);
    };

    const assertNoTechnicalJargon = (text: string): void => {
      const lower = text.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower, `Unexpected technical term "${term}" in: ${text}`).not.toContain(term);
      }
    };

    const vendor = SEED_VENDORS[0];
    const po = SEED_PURCHASE_ORDERS[0];
    const baseNormalised = normaliseInvoice(makeValidExtracted());

    // 1. Approve (clean) — short, reassuring, mentions invoice/vendor/PO/amount without passing-check noise
    const approveCtx = {
      decision: 'Approve' as const,
      risk_score: 0,
      decision_reasons: [],
      vendor_match: {
        outcome: 'exact_or_alias_match' as const,
        matched_vendor: vendor,
        score: 1,
        candidates: [],
        notes: [],
      },
      po_match: {
        outcome: 'found' as const,
        po,
        references: [po.id],
        notes: [],
      },
      normalised: baseNormalised,
      rules: [
        {
          id: 'duplicate_detection' as const,
          name: 'Duplicate Detection',
          status: 'pass' as const,
          severity: 'low' as const,
          detail: 'No duplicate runs found',
        },
      ],
      billed_lines: [],
    };
    const approveFallback = buildFallbackExplanation(approveCtx);
    const approvePrompt = buildExplanationPrompt(approveCtx);
    expect(approveFallback).toContain('approved for processing');
    expect(approveFallback).toContain('approved vendor');
    expect(approveFallback).toContain('NS-2026-1001');
    expect(approveFallback).toContain(vendor.name);
    expect(approveFallback).toContain(po.id);
    expect(approveFallback).toContain('within the $2,160.00');
    expect(approveFallback).toContain('does not mean payment has already been sent');
    expect(approveFallback.split('\n\n').length).toBeGreaterThanOrEqual(2);
    expect(approveFallback).not.toMatch(/duplicate/i);
    assertNoTechnicalJargon(approveFallback);
    assertNoTechnicalJargon(extractPromptFactsSection(approvePrompt));
    expect(EXPLANATION_SYSTEM_INSTRUCTION).toContain('Accounts Payable');

    // 2. Flag for review — over PO cap ($550 higher) + tax ID mismatch + unit price overrun (without e4/edit distance)
    const overTotalExtracted = makeValidExtracted({
      total: { value: 2710, found: true, confidence: 0.99 },
      subtotal: { value: 2550, found: true, confidence: 0.99 },
    });
    const flagCtx = {
      decision: 'Flag for review' as const,
      risk_score: 90,
      decision_reasons: [
        {
          signal_id: 'amount_vs_po_exceeded',
          tier: 3 as const,
          severity: 'high' as const,
          summary: 'Invoice total exceeds PO tolerance',
        },
        {
          signal_id: 'tax_id_mismatch',
          tier: 3 as const,
          severity: 'critical' as const,
          summary: 'Tax ID mismatch',
        },
      ],
      vendor_match: {
        outcome: 'exact_or_alias_match' as const,
        matched_vendor: vendor,
        score: 1,
        candidates: [],
        notes: [],
      },
      po_match: {
        outcome: 'found' as const,
        po,
        references: [po.id],
        notes: [],
      },
      normalised: normaliseInvoice(overTotalExtracted),
      rules: [
        {
          id: 'amount_vs_po' as const,
          name: 'Invoice Amount vs PO',
          status: 'fail' as const,
          severity: 'high' as const,
          detail: 'Invoice total (271000 cents) exceeds PO cap (220320 cents)',
          evidence: {
            invoice_total_cents: 271_000,
            po_total_cents: 216_000,
            po_cap_cents: 220_320,
            overage_cents: 55_000,
          },
        },
        {
          id: 'tax_id_match' as const,
          name: 'Vendor Tax ID Match',
          status: 'fail' as const,
          severity: 'critical' as const,
          detail: 'Tax ID mismatch against Northstar (edit distance 2)',
          evidence: {
            invoice_tax_id_norm: '943829999',
            vendor_tax_id: vendor.tax_id,
            edit_distance: 2,
          },
        },
        {
          id: 'line_items_vs_po' as const,
          name: 'Line Items vs PO',
          status: 'fail' as const,
          severity: 'high' as const,
          detail: 'Heavy-Duty Torque Wrench Set: unit price (1500000 e4) exceeds cap (1224000 e4)',
          evidence: {
            line_matches: [
              {
                description: 'Heavy-Duty Torque Wrench Set',
                matched_po_line: 1,
                unit_price_e4: 1_500_000,
                po_unit_price_e4: 1_200_000,
                unit_price_cap_e4: 1_224_000,
              },
            ],
            quantity_checks: [],
          },
        },
      ],
      billed_lines: [],
    };
    const flagFallback = buildFallbackExplanation(flagCtx);
    const flagPrompt = buildExplanationPrompt(flagCtx);
    expect(flagFallback).toContain('flagged for review');
    expect(flagFallback).toContain('placed on hold');
    expect(flagFallback).toContain('is not rejected');
    expect(flagFallback).toContain('$550.00');
    expect(flagFallback).toContain('does not match the tax ID registered for');
    expect(flagFallback).toContain('$150.00, compared with $120.00');
    expect(flagFallback.split('\n\n')).toHaveLength(3);
    assertNoTechnicalJargon(flagFallback);
    assertNoTechnicalJargon(extractPromptFactsSection(flagPrompt));

    // 3. Reject — blocked vendor, exact duplicate, and zero total (no override suggested)
    const blockedVendor = SEED_VENDORS.find((v) => v.status === 'blocked')!;
    const rejectCtx = {
      decision: 'Reject' as const,
      risk_score: 90,
      decision_reasons: [
        {
          signal_id: 'vendor_blocked',
          tier: 1 as const,
          severity: 'critical' as const,
          summary: 'Vendor is blocked',
        },
      ],
      vendor_match: {
        outcome: 'blocked' as const,
        matched_vendor: blockedVendor,
        score: 1,
        candidates: [],
        notes: ['Vendor is blocked'],
      },
      po_match: {
        outcome: 'not_found' as const,
        po: null,
        references: ['PO-2026-9999'],
        notes: [],
      },
      normalised: normaliseInvoice(
        makeValidExtracted({ vendor_name: { value: blockedVendor.name, found: true, confidence: 0.99 } }),
      ),
      rules: [],
      billed_lines: [],
    };
    const rejectFallback = buildFallbackExplanation(rejectCtx);
    const rejectPrompt = buildExplanationPrompt(rejectCtx);
    expect(rejectFallback).toContain('has been rejected');
    expect(rejectFallback).toContain(blockedVendor.name);
    expect(rejectFallback).toContain('Do not pay');
    expect(rejectFallback).not.toMatch(/\boverride\b/i);
    expect(rejectFallback.split('\n\n')).toHaveLength(3);
    assertNoTechnicalJargon(rejectFallback);
    assertNoTechnicalJargon(extractPromptFactsSection(rejectPrompt));

    const duplicateRejectCtx = {
      decision: 'Reject' as const,
      risk_score: 95,
      decision_reasons: [],
      vendor_match: {
        outcome: 'exact_or_alias_match' as const,
        matched_vendor: vendor,
        score: 1,
        candidates: [],
        notes: [],
      },
      po_match: {
        outcome: 'found' as const,
        po,
        references: [po.id],
        notes: [],
      },
      normalised: baseNormalised,
      rules: [
        {
          id: 'duplicate_detection' as const,
          name: 'Duplicate Detection',
          status: 'fail' as const,
          severity: 'critical' as const,
          detail: 'Exact duplicate of run run-001',
          evidence: {
            duplicate_of_run_id: 'run-001',
            match_type: 'exact',
          },
        },
      ],
      billed_lines: [],
    };
    const dupRejectFallback = buildFallbackExplanation(duplicateRejectCtx);
    expect(dupRejectFallback).toContain('has been rejected');
    expect(dupRejectFallback.toLowerCase()).toContain('duplicate');
    expect(dupRejectFallback).not.toMatch(/\boverride\b/i);
    assertNoTechnicalJargon(dupRejectFallback);
    assertNoTechnicalJargon(extractPromptFactsSection(buildExplanationPrompt(duplicateRejectCtx)));

    const zeroAmountRejectCtx = {
      decision: 'Reject' as const,
      risk_score: 80,
      decision_reasons: [],
      vendor_match: {
        outcome: 'exact_or_alias_match' as const,
        matched_vendor: vendor,
        score: 1,
        candidates: [],
        notes: [],
      },
      po_match: {
        outcome: 'found' as const,
        po,
        references: [po.id],
        notes: [],
      },
      normalised: normaliseInvoice(
        makeValidExtracted({
          total: { value: 0, found: true, confidence: 0.99 },
          subtotal: { value: 0, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
        }),
      ),
      rules: [
        {
          id: 'positive_amount' as const,
          name: 'Positive Amount',
          status: 'fail' as const,
          severity: 'critical' as const,
          detail: 'Invoice total is $0.00',
          evidence: { total_cents: 0 },
        },
      ],
      billed_lines: [],
    };
    const zeroRejectFallback = buildFallbackExplanation(zeroAmountRejectCtx);
    expect(zeroRejectFallback).toContain('has been rejected');
    expect(zeroRejectFallback).toContain('$0.00');
    expect(zeroRejectFallback).not.toMatch(/\boverride\b/i);
    assertNoTechnicalJargon(zeroRejectFallback);

    // 4. Request info — single missing field (invoice number) and multiple missing fields
    const missingInvNumNormalised = normaliseInvoice(
      makeValidExtracted({ invoice_number: { value: null, found: false, confidence: 0 } }),
    );
    const reqInfoCtx = {
      decision: 'Request info' as const,
      risk_score: 35,
      decision_reasons: [
        {
          signal_id: 'required_fields_missing',
          tier: 2 as const,
          severity: 'high' as const,
          summary: 'Missing invoice_number',
        },
      ],
      vendor_match: {
        outcome: 'exact_or_alias_match' as const,
        matched_vendor: vendor,
        score: 1,
        candidates: [],
        notes: [],
      },
      po_match: {
        outcome: 'found' as const,
        po,
        references: [po.id],
        notes: [],
      },
      normalised: missingInvNumNormalised,
      rules: [
        {
          id: 'required_fields' as const,
          name: 'Required Fields',
          status: 'fail' as const,
          severity: 'high' as const,
          detail: 'Missing required fields: invoice_number',
          evidence: { missing_fields: ['invoice_number'] },
        },
      ],
      billed_lines: [],
    };
    const reqInfoFallback = buildFallbackExplanation(reqInfoCtx);
    const reqInfoPrompt = buildExplanationPrompt(reqInfoCtx);
    expect(reqInfoFallback).toContain('Request info');
    expect(reqInfoFallback).toContain('an invoice number');
    expect(reqInfoFallback).toContain('accurate payment records');
    expect(reqInfoFallback).toContain(vendor.name);
    expect(reqInfoFallback.split('\n\n')).toHaveLength(3);
    assertNoTechnicalJargon(reqInfoFallback);
    assertNoTechnicalJargon(extractPromptFactsSection(reqInfoPrompt));

    const multiMissingReqInfoCtx = {
      ...reqInfoCtx,
      normalised: normaliseInvoice(
        makeValidExtracted({
          invoice_number: { value: null, found: false, confidence: 0 },
          invoice_date: { value: null, found: false, confidence: 0 },
          total: { value: null, found: false, confidence: 0 },
        }),
      ),
      rules: [
        {
          id: 'required_fields' as const,
          name: 'Required Fields',
          status: 'fail' as const,
          severity: 'high' as const,
          detail: 'Missing required fields: invoice_number, invoice_date, total',
          evidence: { missing_fields: ['invoice_number', 'invoice_date', 'total'] },
        },
        {
          id: 'tax_id_match' as const,
          name: 'Vendor Tax ID Match',
          status: 'fail' as const,
          severity: 'critical' as const,
          detail: 'Tax ID mismatch against Northstar (edit distance 2)',
          evidence: {
            invoice_tax_id_norm: '943829999',
            vendor_tax_id: vendor.tax_id,
            edit_distance: 2,
          },
        },
      ],
    };
    const multiReqInfoFallback = buildFallbackExplanation(multiMissingReqInfoCtx);
    expect(multiReqInfoFallback).toContain('Request info');
    expect(multiReqInfoFallback).toContain('invoice number');
    expect(multiReqInfoFallback).toContain('invoice date');
    expect(multiReqInfoFallback).toContain('invoice total');
    expect(multiReqInfoFallback).toContain('tax ID');
    expect(multiReqInfoFallback.split('\n\n')).toHaveLength(3);
    assertNoTechnicalJargon(multiReqInfoFallback);
    assertNoTechnicalJargon(extractPromptFactsSection(buildExplanationPrompt(multiMissingReqInfoCtx)));
  });
});
