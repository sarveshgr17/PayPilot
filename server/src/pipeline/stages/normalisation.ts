import type { ExtractedInvoice, NormalisedInvoice } from '@volt/shared';
import { normaliseInvoice } from '../../rules/normalisation.js';

export interface NormalisationStageResult {
  normalised: NormalisedInvoice;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 3 (normalisation): delegate deterministically to normaliseInvoice.
 */
export function runNormalisationStage(
  extracted: ExtractedInvoice,
): NormalisationStageResult {
  const normalised = normaliseInvoice(extracted);
  return {
    normalised,
    outputSnapshot: {
      normalised,
    },
  };
}
