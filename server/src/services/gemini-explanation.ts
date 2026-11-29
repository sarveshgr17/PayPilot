import type { AppEnv } from '../config/env.js';
import {
  buildExplanationPrompt,
  EXPLANATION_SYSTEM_INSTRUCTION,
  type StructuredExplanationContext,
} from '../config/explanation-prompt.js';
import {
  classifyGeminiError,
  computeGeminiRetryDelayMs,
  createGeminiClient,
  DEFAULT_GEMINI_TIMEOUT_MS,
  waitRetryDelay,
  type GeminiRetryDelayOptions,
  type GeminiTextClient,
} from './gemini-client.js';

export interface ExplanationGenerationOptions {
  geminiClient?: GeminiTextClient;
  timeoutMs?: number;
  retry?: GeminiRetryDelayOptions;
}

export interface ExplanationGenerationResult {
  explanation: string;
  source: 'gemini' | 'fallback';
  model: string | null;
  fallbackReason: string | null;
}

function formatCentsUsd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${(abs / 100).toFixed(2)}`;
}

/**
 * Deterministic template fallback explanation built purely from structured stage & rule evidence.
 * Guarantees plain-English clerk guidance whenever Gemini is unavailable.
 */
export function buildFallbackExplanation(
  ctx: StructuredExplanationContext,
): string {
  const sentences: string[] = [];
  const signalList = ctx.decision_reasons.map((r) => r.signal_id).join(', ') || 'none';

  sentences.push(
    `Deterministic outcome: ${ctx.decision} (risk score ${String(ctx.risk_score)}/100; signals: ${signalList}).`,
  );

  // Required-fields detail for Request info
  const reqFieldsRule = ctx.rules.find((r) => r.id === 'required_fields');
  if (reqFieldsRule?.status === 'fail') {
    const missingFields = Array.isArray(reqFieldsRule.evidence?.missing_fields)
      ? (reqFieldsRule.evidence.missing_fields as string[])
      : [];
    if (missingFields.length > 0) {
      sentences.push(
        `Missing or ambiguous required fields (required_fields): ${missingFields.join(', ')}.`,
      );
    } else {
      sentences.push(`Required-field check failed (required_fields): ${reqFieldsRule.detail}.`);
    }
  }

  // Vendor impersonation / ambiguity / tax ID verification guidance
  const taxIdRule = ctx.rules.find((r) => r.id === 'tax_id_match');
  const needsVendorVerification =
    ctx.vendor_match.outcome === 'lookalike' ||
    ctx.vendor_match.outcome === 'ambiguous' ||
    taxIdRule?.status === 'fail';

  if (ctx.vendor_match.outcome === 'lookalike') {
    const closest = ctx.vendor_match.candidates[0];
    sentences.push(
      `Vendor check flagged potential lookalike impersonation of registered vendor ${closest ? `${closest.vendor_name} (${closest.vendor_id}, similarity ${closest.score.toFixed(3)})` : 'record'}.`,
    );
  } else if (ctx.vendor_match.outcome === 'ambiguous') {
    sentences.push(`Vendor check found an ambiguous match: ${ctx.vendor_match.notes[0] ?? 'multiple candidates'}.`);
  } else if (ctx.vendor_match.outcome === 'unknown') {
    sentences.push(`Vendor is unrecognised in the approved directory (${ctx.vendor_match.notes[0] ?? 'vendor_unknown'}).`);
  } else if (ctx.vendor_match.outcome === 'blocked') {
    sentences.push(`Vendor matched a blocked supplier (${ctx.vendor_match.notes[0] ?? 'vendor_blocked'}).`);
  }

  if (taxIdRule && taxIdRule.status !== 'pass' && taxIdRule.evidence?.skipped !== true) {
    sentences.push(`Tax ID validation (${taxIdRule.id}: ${taxIdRule.status}): ${taxIdRule.detail}.`);
  }

  if (needsVendorVerification) {
    sentences.push(
      'Action: Verify remittance details, tax ID, and invoice authenticity directly with the registered vendor before payment.',
    );
  }

  // PO overrun details (cumulative_billing / amount_vs_po)
  const cumRule = ctx.rules.find((r) => r.id === 'cumulative_billing');
  const amtRule = ctx.rules.find((r) => r.id === 'amount_vs_po');
  if (cumRule?.status === 'fail' && cumRule.evidence) {
    const ev = cumRule.evidence;
    const poTotal = typeof ev.po_total_cents === 'number' ? ev.po_total_cents : 0;
    const priorBilled = typeof ev.prior_billed_cents === 'number' ? ev.prior_billed_cents : 0;
    const projected = typeof ev.projected_billed_cents === 'number' ? ev.projected_billed_cents : 0;
    const cap = typeof ev.po_cap_cents === 'number' ? ev.po_cap_cents : poTotal;
    const overrun = projected - poTotal;
    const ledger = Array.isArray(ev.prior_ledger)
      ? (ev.prior_ledger as Array<{ run_id?: string; invoice_number_norm?: string | null; amount_cents?: number }>)
      : [];
    const priorNames =
      ledger.length > 0
        ? ledger
            .map(
              (item) =>
                `${item.invoice_number_norm ?? item.run_id ?? 'prior'} (${formatCentsUsd(item.amount_cents ?? 0)})`,
            )
            .join(', ')
        : 'none';

    sentences.push(
      `PO overrun detected (cumulative_billing): prior invoices [${priorNames}] billed ${formatCentsUsd(priorBilled)} against PO total ${formatCentsUsd(poTotal)} (cap ${formatCentsUsd(cap)}); this invoice brings cumulative billing to ${formatCentsUsd(projected)}, exceeding the PO by ${formatCentsUsd(overrun)}.`,
    );
  } else if (amtRule?.status === 'fail' && amtRule.evidence) {
    const ev = amtRule.evidence;
    const invTotal = typeof ev.invoice_total_cents === 'number' ? ev.invoice_total_cents : 0;
    const poTotal = typeof ev.po_total_cents === 'number' ? ev.po_total_cents : 0;
    const overage = typeof ev.overage_cents === 'number' ? ev.overage_cents : invTotal - poTotal;
    sentences.push(
      `Invoice amount (${formatCentsUsd(invTotal)}) exceeds PO total (${formatCentsUsd(poTotal)}) by ${formatCentsUsd(overage)} (amount_vs_po).`,
    );
  } else if (amtRule?.status === 'warn' && amtRule.evidence?.skipped !== true) {
    sentences.push(`Variance notice (amount_vs_po): ${amtRule.detail}.`);
  }

  // Secondary non-Request-info failures / warnings not yet surfaced
  const alreadyCoveredIds = new Set([
    'required_fields',
    'tax_id_match',
    'cumulative_billing',
    'amount_vs_po',
  ]);
  const extraFindings = ctx.rules.filter(
    (r) =>
      !alreadyCoveredIds.has(r.id) &&
      r.status !== 'pass' &&
      r.evidence?.skipped !== true &&
      (r.status === 'fail' || r.id === 'duplicate_detection'),
  );
  for (const rule of extraFindings) {
    sentences.push(`${rule.id} (${rule.status}): ${rule.detail}.`);
  }

  if (ctx.po_match.outcome !== 'found' && ctx.po_match.notes.length > 0) {
    sentences.push(`PO match (${ctx.po_match.outcome}): ${ctx.po_match.notes[0]}.`);
  }

  return sentences.join(' ');
}

/**
 * Generate a plain-English audit explanation via Gemini with deterministic template fallback.
 * Never throws and never alters decision or risk score.
 */
export async function generateRunExplanation(
  ctx: StructuredExplanationContext,
  env: Pick<AppEnv, 'geminiApiKey' | 'geminiModel' | 'geminiFallbackModel'>,
  options: ExplanationGenerationOptions = {},
): Promise<ExplanationGenerationResult> {
  let client: GeminiTextClient;
  try {
    client = options.geminiClient ?? createGeminiClient(env.geminiApiKey);
  } catch (err) {
    return {
      explanation: buildFallbackExplanation(ctx),
      source: 'fallback',
      model: null,
      fallbackReason:
        err instanceof Error ? err.message : 'Gemini API key unavailable',
    };
  }

  const prompt = buildExplanationPrompt(ctx);
  const timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;

  const tryModel = async (model: string): Promise<string> => {
    const raw = await client.generateContent({
      model,
      contents: [{ text: prompt }],
      systemInstruction: EXPLANATION_SYSTEM_INSTRUCTION,
      temperature: 0.2,
      timeoutMs,
    });
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new Error(`Empty explanation returned by ${model}`);
    }
    return trimmed.slice(0, 4000);
  };

  try {
    const text = await tryModel(env.geminiModel);
    return {
      explanation: text,
      source: 'gemini',
      model: env.geminiModel,
      fallbackReason: null,
    };
  } catch (primaryErr) {
    const classified = classifyGeminiError(primaryErr, options.retry?.nowMs);
    if (classified.retryableFallback) {
      const delayMs = computeGeminiRetryDelayMs(classified, 0, options.retry);
      await waitRetryDelay(delayMs, options.retry?.sleep);
      const sameModelRetry = env.geminiFallbackModel === env.geminiModel;

      try {
        const text = await tryModel(env.geminiFallbackModel);
        return {
          explanation: text,
          source: 'gemini',
          model: env.geminiFallbackModel,
          fallbackReason: null,
        };
      } catch (secondErr) {
        const secondClassified = classifyGeminiError(secondErr, options.retry?.nowMs);
        const failureLabel = sameModelRetry ? 'delayed retry failed' : 'fallback failed';
        return {
          explanation: buildFallbackExplanation(ctx),
          source: 'fallback',
          model: null,
          fallbackReason: `${classified.safeMessage}; ${failureLabel}: ${secondClassified.safeMessage}`,
        };
      }
    }

    return {
      explanation: buildFallbackExplanation(ctx),
      source: 'fallback',
      model: null,
      fallbackReason: classified.safeMessage,
    };
  }
}
