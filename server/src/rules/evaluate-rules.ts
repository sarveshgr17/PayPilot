import type { BilledLine, RuleResult } from '@paypilot/shared';
import { evalDuplicateDetection } from './duplicate-detection.js';
import {
  evalInvoiceConsistency,
  evalLineItemsSum,
  evalPositiveAmount,
  evalRequiredFields,
  evalTaxArithmetic,
} from './invoice-rules.js';
import { evalLineItemsVsPo } from './line-items-vs-po.js';
import {
  evalAmountVsPo,
  evalCumulativeBilling,
  evalCurrencyMatch,
  evalDateValidity,
  evalTaxIdMatch,
} from './po-rules.js';
import type { RuleEvaluationContext } from './types.js';

export interface RulesEvaluationOutput {
  rules: RuleResult[];
  billedLines: BilledLine[];
}

/**
 * Evaluate all 12 independent deterministic rules without short-circuiting.
 * Dependent rules emit explicit skipped warnings when upstream vendor/PO checks fail.
 */
export function evaluateAllRules(ctx: RuleEvaluationContext): RulesEvaluationOutput {
  const lineItemsVsPo = evalLineItemsVsPo(ctx);

  const rules: RuleResult[] = [
    evalRequiredFields(ctx),
    evalPositiveAmount(ctx),
    evalInvoiceConsistency(ctx),
    evalLineItemsSum(ctx),
    evalTaxArithmetic(ctx),
    evalTaxIdMatch(ctx),
    evalAmountVsPo(ctx),
    lineItemsVsPo.rule,
    evalCumulativeBilling(ctx),
    evalDateValidity(ctx),
    evalDuplicateDetection(ctx),
    evalCurrencyMatch(ctx),
  ];

  return {
    rules,
    billedLines: lineItemsVsPo.billedLines,
  };
}
