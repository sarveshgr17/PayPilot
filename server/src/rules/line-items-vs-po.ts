import type { BilledLine, PurchaseOrderLineItem, RuleResult } from '@paypilot/shared';
import { matchExtraChargeKeyword } from '../config/extra-charge-keywords.js';
import { normalizeDescription } from './normalisation.js';
import { buildRuleResult, buildSkippedRule, type RuleEvaluationContext } from './types.js';

const LINE_MATCH_THRESHOLD = 0.80;
const LINE_AMBIGUITY_MARGIN = 0.05;

function tokenize(normDesc: string): Set<string> {
  return new Set(normDesc.split(/\s+/).filter(Boolean));
}

/**
 * Token Jaccard similarity in [0, 1] per spec.md line 163.
 */
export function tokenJaccardSimilarity(aNorm: string, bNorm: string): number {
  const setA = tokenize(aNorm);
  const setB = tokenize(bNorm);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface LineMatchOutcome {
  poLine: PurchaseOrderLineItem | null;
  reason: string | null;
  method: 'exact' | 'jaccard' | 'none';
  score: number;
}

function matchOrdinaryLineToPo(
  invoiceDescNorm: string,
  poLines: ReadonlyArray<PurchaseOrderLineItem>,
): LineMatchOutcome {
  // 1. Exact normalized description match first
  const exactMatches = poLines.filter(
    (poLine) => normalizeDescription(poLine.description) === invoiceDescNorm,
  );
  if (exactMatches.length === 1 && exactMatches[0]) {
    return {
      poLine: exactMatches[0],
      reason: null,
      method: 'exact',
      score: 1,
    };
  }
  if (exactMatches.length > 1) {
    return {
      poLine: null,
      reason: `Ambiguous exact match across ${String(exactMatches.length)} PO lines`,
      method: 'exact',
      score: 1,
    };
  }

  // 2. Token Jaccard >= 0.80 with ambiguity lead >= 0.05
  const scored = poLines
    .map((poLine) => ({
      poLine,
      score: tokenJaccardSimilarity(
        invoiceDescNorm,
        normalizeDescription(poLine.description),
      ),
    }))
    .filter((entry) => entry.score >= LINE_MATCH_THRESHOLD)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.poLine.line_number - b.poLine.line_number;
    });

  const best = scored[0];
  if (!best) {
    return {
      poLine: null,
      reason: `Unrecognised line description (no PO line scored >= ${String(LINE_MATCH_THRESHOLD)})`,
      method: 'none',
      score: 0,
    };
  }

  const runnerUp = scored[1];
  if (runnerUp && best.score - runnerUp.score < LINE_AMBIGUITY_MARGIN) {
    return {
      poLine: null,
      reason: `Ambiguous PO line match (${best.score.toFixed(3)} vs ${runnerUp.score.toFixed(3)}, margin < ${String(LINE_AMBIGUITY_MARGIN)})`,
      method: 'jaccard',
      score: best.score,
    };
  }

  return {
    poLine: best.poLine,
    reason: null,
    method: 'jaccard',
    score: best.score,
  };
}

export interface LineItemsVsPoOutput {
  rule: RuleResult;
  billedLines: BilledLine[];
}

/**
 * Rule 8: line_items_vs_po
 * Also produces billed_lines allocations persisted at decision time (including flagged runs).
 */
export function evalLineItemsVsPo(ctx: RuleEvaluationContext): LineItemsVsPoOutput {
  const { invoice, poMatch, poLedger, settings } = ctx;

  if (poMatch.outcome !== 'found' || poMatch.po === null) {
    return {
      rule: buildSkippedRule(
        'line_items_vs_po',
        'Line Items vs PO',
        'Skipped; no usable PO matched',
        { po_outcome: poMatch.outcome },
      ),
      billedLines: [],
    };
  }

  const po = poMatch.po;
  if (invoice.line_items.length === 0) {
    return {
      rule: buildRuleResult(
        'line_items_vs_po',
        'Line Items vs PO',
        'warn',
        'medium',
        'Invoice contains no line items to verify against PO',
        { po_id: po.id, line_count: 0 },
      ),
      billedLines: [],
    };
  }

  const extraCharges: Array<{
    description: string;
    keyword: string;
    amount_cents: number;
  }> = [];
  const issues: string[] = [];
  const lineMatches: Array<Record<string, unknown>> = [];
  const billedLines: BilledLine[] = [];
  const aggregatedQtyByPoLine = new Map<number, number>();
  const poLineByNumber = new Map<number, PurchaseOrderLineItem>(
    po.line_items.map((l) => [l.line_number, l]),
  );

  for (const line of invoice.line_items) {
    const match = matchOrdinaryLineToPo(line.description_norm, po.line_items);
    if (!match.poLine) {
      // Only treat as an extra charge when the line does not match or collide with ordinary PO lines.
      if (match.method === 'none') {
        const extraKeyword = matchExtraChargeKeyword(line.description);
        if (extraKeyword !== null) {
          extraCharges.push({
            description: line.description,
            keyword: extraKeyword,
            amount_cents: line.amount_cents,
          });
          continue;
        }
      }

      issues.push(`${line.description}: ${match.reason ?? 'unmatched'}`);
      lineMatches.push({
        description: line.description,
        matched_po_line: null,
        error: match.reason,
      });
      continue;
    }

    const poLine = match.poLine;
    const unitCapE4 =
      poLine.unit_price_e4 +
      Math.round((poLine.unit_price_e4 * settings.tolerance_bps) / 10_000);

    if (line.unit_price_e4 === null) {
      issues.push(`${line.description}: missing unit price`);
    } else if (!Number.isFinite(line.unit_price_e4) || line.unit_price_e4 < 0) {
      issues.push(`${line.description}: unit price must be a finite non-negative amount`);
    } else if (line.unit_price_e4 > unitCapE4) {
      issues.push(
        `${line.description}: unit price (${String(line.unit_price_e4)} e4) exceeds cap (${String(unitCapE4)} e4)`,
      );
    }

    let quantityNote: string | null = null;
    let validQuantity: number | null = line.quantity;
    if (line.quantity === null) {
      quantityNote = 'Null quantity; quantity check skipped for this line';
    } else if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
      issues.push(`${line.description}: quantity must be a finite positive number`);
      quantityNote = 'Invalid non-positive quantity';
      validQuantity = null;
    } else {
      aggregatedQtyByPoLine.set(
        poLine.line_number,
        (aggregatedQtyByPoLine.get(poLine.line_number) ?? 0) + line.quantity,
      );
    }

    billedLines.push({
      po_line_number: poLine.line_number,
      quantity: validQuantity,
      amount_cents: line.amount_cents,
    });

    lineMatches.push({
      description: line.description,
      matched_po_line: poLine.line_number,
      method: match.method,
      score: match.score,
      unit_price_e4: line.unit_price_e4,
      po_unit_price_e4: poLine.unit_price_e4,
      unit_price_cap_e4: unitCapE4,
      quantity: line.quantity,
      quantity_note: quantityNote,
    });
  }

  const quantityChecks: Array<Record<string, unknown>> = [];
  for (const [poLineNumber, invoiceAggQty] of aggregatedQtyByPoLine.entries()) {
    const poLine = poLineByNumber.get(poLineNumber);
    if (!poLine) continue;
    const priorQty = poLedger?.billed_quantity_by_line[poLineNumber] ?? 0;
    const remainingQty = poLine.quantity - priorQty;

    quantityChecks.push({
      po_line_number: poLineNumber,
      po_quantity: poLine.quantity,
      prior_billed_quantity: priorQty,
      remaining_quantity: remainingQty,
      invoice_aggregated_quantity: invoiceAggQty,
    });

    if (invoiceAggQty > remainingQty) {
      issues.push(
        `PO line ${String(poLineNumber)} (${poLine.description}): invoice quantity ${String(invoiceAggQty)} exceeds remaining quantity ${String(remainingQty)}`,
      );
    }
  }

  const evidence = {
    po_id: po.id,
    extra_charges: extraCharges,
    line_matches: lineMatches,
    quantity_checks: quantityChecks,
    issues,
  };

  if (issues.length > 0) {
    return {
      rule: buildRuleResult(
        'line_items_vs_po',
        'Line Items vs PO',
        'fail',
        'high',
        issues.join('; '),
        evidence,
      ),
      billedLines,
    };
  }

  return {
    rule: buildRuleResult(
      'line_items_vs_po',
      'Line Items vs PO',
      'pass',
      'low',
      extraCharges.length > 0
        ? `All ordinary lines match PO ${po.id} within price and quantity caps (${String(extraCharges.length)} extra-charge line(s) excluded from item matching)`
        : `All line items match PO ${po.id} within price and quantity caps`,
      evidence,
    ),
    billedLines,
  };
}
