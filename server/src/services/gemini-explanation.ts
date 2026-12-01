import type { AppEnv } from '../config/env.js';
import {
  buildBusinessExplanationFacts,
  buildExplanationPrompt,
  EXPLANATION_SYSTEM_INSTRUCTION,
  joinEnglishList,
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

const MAX_FALLBACK_CONCERNS = 5;

function buildInvoiceOverviewSubject(
  facts: ReturnType<typeof buildBusinessExplanationFacts>,
  options: { lowercaseLead?: boolean } = {},
): string {
  const base = facts.invoice_number
    ? `${options.lowercaseLead ? 'invoice' : 'Invoice'} ${facts.invoice_number}`
    : options.lowercaseLead
      ? 'this invoice'
      : 'This invoice';
  const vendorPart = facts.vendor_name ? ` from ${facts.vendor_name}` : '';
  const totalPart = facts.invoice_total ? ` for ${facts.invoice_total}` : '';
  return `${base}${vendorPart}${totalPart}`;
}

function lowercaseLeadingGenericWord(sentence: string): string {
  const genericStarters = [
    'The ',
    'This ',
    'An ',
    'A ',
    'Previous ',
    'Another ',
    'One ',
    'Purchase ',
    'We ',
    'Two ',
    'Including ',
  ];
  for (const starter of genericStarters) {
    if (sentence.startsWith(starter)) {
      return `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
    }
  }
  return sentence;
}

function summarizeMissingFieldsWhy(
  missingDetails: ReturnType<typeof buildBusinessExplanationFacts>['missing_details'],
): string {
  if (missingDetails.length === 0) {
    return 'These billing details are required to keep accurate records and verify payment before processing.';
  }
  if (missingDetails.length === 1) {
    const only = missingDetails[0];
    return `This information is required to ${only?.why_needed ?? 'process payment accurately'}.`;
  }
  const reasons = missingDetails.slice(0, 3).map((m) => m.why_needed);
  return `These details are needed to ${joinEnglishList(reasons)}.`;
}

/**
 * Deterministic template fallback explanation built purely from business facts.
 * Structured across What happened, Why this decision was made, and What to do next
 * in plain SME Accounts Payable English with zero internal terminology.
 */
export function buildFallbackExplanation(
  ctx: StructuredExplanationContext,
): string {
  const facts = buildBusinessExplanationFacts(ctx);
  const subject = buildInvoiceOverviewSubject(facts);

  switch (facts.decision) {
    case 'Approve': {
      const poPhrase = facts.po_number ? `open purchase order ${facts.po_number}` : 'an open purchase order';
      const vendorPhrase = facts.vendor_name
        ? `approved vendor ${facts.vendor_name}`
        : 'an approved supplier';
      const amountPhrase =
        facts.invoice_total && facts.po_total
          ? `and confirmed the billed amount (${facts.invoice_total}) is within the ${facts.po_total} authorized on the order`
          : facts.invoice_total
            ? `and verified the billed total (${facts.invoice_total})`
            : 'with no discrepancies';
      const whyPart =
        facts.minor_notes.length > 0
          ? `We matched the invoice to ${vendorPhrase} and ${poPhrase}. ${facts.minor_notes[0]}`
          : `We matched the invoice to ${vendorPhrase} and ${poPhrase}, ${amountPhrase}.`;
      return `${subject} has been approved for processing.\n\n${whyPart} ${facts.next_step}`;
    }

    case 'Reject': {
      const issues = facts.findings.slice(0, MAX_FALLBACK_CONCERNS);
      const whatHappened = `${subject} has been rejected and cannot be accepted for payment.`;
      const whyBody =
        issues.length > 0
          ? issues.map((item) => `${item.what_was_found} ${item.why_it_matters}`).join(' ')
          : 'The invoice cannot be paid under standard vendor and billing requirements.';
      return `${whatHappened}\n\n${whyBody}\n\n${facts.next_step}`;
    }

    case 'Request info': {
      const targetSubject = buildInvoiceOverviewSubject(facts, { lowercaseLead: true });
      const whatHappened = `More information is needed before we can process ${targetSubject} (Request info).`;

      const fieldLabels = facts.missing_details.map((d) => d.field);
      const firstField = fieldLabels[0];
      const article = firstField && /^[aeiou]/i.test(firstField) ? 'an' : 'a';
      const missingSentence =
        firstField && fieldLabels.length === 1
          ? `We could not identify ${article} ${firstField} on the submitted document.`
          : fieldLabels.length > 1
            ? `The submitted document is missing the ${joinEnglishList(fieldLabels)}.`
            : 'Required billing information is missing or unclear on the submitted document.';

      const whyMissing = summarizeMissingFieldsWhy(facts.missing_details);
      const secondaryConcerns = facts.findings.slice(0, 2);
      const secondarySentence =
        secondaryConcerns.length > 0
          ? ` In addition, ${secondaryConcerns
              .map((c) => `${lowercaseLeadingGenericWord(c.what_was_found)} ${c.why_it_matters}`)
              .join(' ')}`
          : '';

      return `${whatHappened}\n\n${missingSentence} ${whyMissing}${secondarySentence}\n\n${facts.next_step}`;
    }

    case 'Flag for review': {
      const issues = facts.findings.slice(0, MAX_FALLBACK_CONCERNS);
      const poNote = facts.po_number ? ` against purchase order ${facts.po_number}` : '';
      const whatHappened = `${subject}${poNote} has been flagged for review and placed on hold — it is not rejected, but needs a quick check before moving forward.`;

      let whyBody: string;
      if (issues.length === 0) {
        whyBody = 'Some billing details could not be confirmed automatically and need a human review before approving payment.';
      } else if (issues.length === 1) {
        const only = issues[0];
        whyBody = `${only?.what_was_found ?? ''} ${only?.why_it_matters ?? ''}`.trim();
      } else {
        const ordLabels = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
        whyBody = issues
          .map((item, idx) => {
            const prefix = `${ordLabels[idx] ?? 'Next'}, `;
            return `${prefix}${lowercaseLeadingGenericWord(item.what_was_found)} ${item.why_it_matters}`;
          })
          .join(' ');
      }

      return `${whatHappened}\n\n${whyBody}\n\n${facts.next_step}`;
    }
  }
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
    const classified = classifyGeminiError(primaryErr);
    if (classified.retryableFallback) {
      const delayMs = computeGeminiRetryDelayMs(0, options.retry);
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
        const secondClassified = classifyGeminiError(secondErr);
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
