import type { ExtractedInvoice, NormalisedInvoice } from '@paypilot/shared';
import { normaliseInvoice } from '../../rules/normalisation.js';

export interface NormalisationStageResult {
  normalised: NormalisedInvoice;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 3 (normalisation): delegate deterministically to Phase 3 normaliseInvoice.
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
