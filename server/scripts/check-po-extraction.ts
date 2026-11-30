import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { V11GroundTruthSchema, type ExtractedPurchaseOrder } from '@paypilot/shared';
import { loadEnv, REPO_ROOT } from '../src/config/env.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedReferenceData } from '../src/db/seed.js';
import {
  BoundedPoExtractionCache,
  extractPurchaseOrderFromPdfBuffer,
} from '../src/services/po-extraction.js';
import {
  parseDecimalStringToScaledBigInt,
  parsePrintedMoneyStringToCents,
  parsePrintedNumericToDecimalString,
  PO_MAX_QUANTITY_DECIMALS,
} from '../src/services/po-money.js';

function normText(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function safeMoneyCents(v: string | null | undefined, label: string): number | null {
  if (v === null || v === undefined) return null;
  try {
    return parsePrintedMoneyStringToCents(v, label);
  } catch {
    return null;
  }
}

const MONEY_SCALAR_KEYS = new Set(['subtotal', 'tax_amount', 'total']);

function comparePoExtraction(
  label: string,
  actual: ExtractedPurchaseOrder,
  expected: ExtractedPurchaseOrder,
): string[] {
  const issues: string[] = [];

  if (actual.document_type !== expected.document_type) {
    issues.push(
      `${label}: document_type expected "${expected.document_type}", got "${actual.document_type}"`,
    );
  }

  const scalarKeys = [
    'po_reference',
    'supplier_name',
    'currency',
    'valid_from',
    'valid_until',
    'subtotal',
    'tax_amount',
    'total',
  ] as const;

  for (const key of scalarKeys) {
    const expField = expected[key];
    const actField = actual[key];
    if (expField.found !== actField.found) {
      issues.push(
        `${label}.${key}: found expected ${String(expField.found)}, got ${String(actField.found)} (value=${String(actField.value)})`,
      );
      continue;
    }
    if (!expField.found) continue;

    if (MONEY_SCALAR_KEYS.has(key)) {
      const expCents = safeMoneyCents(expField.value, `expected.${key}`);
      const actCents = safeMoneyCents(actField.value, `actual.${key}`);
      if (expCents === null || actCents === null || expCents !== actCents) {
        issues.push(
          `${label}.${key}: expected money "${String(expField.value)}" (${String(expCents)}), got "${String(actField.value)}" (${String(actCents)})`,
        );
      }
    } else if (normText(expField.value) !== normText(actField.value)) {
      issues.push(
        `${label}.${key}: expected "${String(expField.value)}", got "${String(actField.value)}"`,
      );
    }
  }

  if (actual.line_items.length !== expected.line_items.length) {
    issues.push(
      `${label}.line_items: expected ${String(expected.line_items.length)} items, got ${String(actual.line_items.length)}`,
    );
  } else {
    for (let i = 0; i < expected.line_items.length; i += 1) {
      const expLine = expected.line_items[i];
      const actLine = actual.line_items[i];
      if (!expLine || !actLine) continue;
      if (normText(expLine.description) !== normText(actLine.description)) {
        issues.push(
          `${label}.line_items[${String(i)}].description: expected "${String(expLine.description)}", got "${String(actLine.description)}"`,
        );
      }
      const expQty = parsePrintedNumericToDecimalString(expLine.quantity, PO_MAX_QUANTITY_DECIMALS);
      const actQty = parsePrintedNumericToDecimalString(actLine.quantity, PO_MAX_QUANTITY_DECIMALS);
      if (
        expQty === null ||
        actQty === null ||
        parseDecimalStringToScaledBigInt(expQty, PO_MAX_QUANTITY_DECIMALS, 'expected qty') !==
          parseDecimalStringToScaledBigInt(actQty, PO_MAX_QUANTITY_DECIMALS, 'actual qty')
      ) {
        issues.push(
          `${label}.line_items[${String(i)}].quantity: expected "${String(expLine.quantity)}", got "${String(actLine.quantity)}"`,
        );
      }
      const expPrice = safeMoneyCents(expLine.unit_price, 'expected.unit_price');
      const actPrice = safeMoneyCents(actLine.unit_price, 'actual.unit_price');
      if (expPrice === null || actPrice === null || expPrice !== actPrice) {
        issues.push(
          `${label}.line_items[${String(i)}].unit_price: expected "${String(expLine.unit_price)}", got "${String(actLine.unit_price)}"`,
        );
      }
      const expAmt = safeMoneyCents(expLine.amount, 'expected.amount');
      const actAmt = safeMoneyCents(actLine.amount, 'actual.amount');
      if (expAmt === null || actAmt === null || expAmt !== actAmt) {
        issues.push(
          `${label}.line_items[${String(i)}].amount: expected "${String(expLine.amount)}", got "${String(actLine.amount)}"`,
        );
      }
    }
  }

  return issues;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const apiKey = env.geminiApiKey?.trim() ?? '';
  if (!apiKey) {
    console.warn(
      '[check-po-extraction] GEMINI_API_KEY is not configured. Live PO extraction verification was not run.',
    );
    return;
  }

  const v11Dir = path.join(REPO_ROOT, 'server', 'test-invoices', 'v1_1');
  const groundTruthPath = path.join(v11Dir, 'v1_1_ground_truth.json');
  if (!existsSync(groundTruthPath)) {
    console.error(`[check-po-extraction] Missing V1.1 ground truth file at ${groundTruthPath}`);
    process.exit(1);
  }

  const groundTruth = V11GroundTruthSchema.parse(
    JSON.parse(readFileSync(groundTruthPath, 'utf8')),
  );

  const db = openDatabase(':memory:');
  try {
    runMigrations(db);
    seedReferenceData(db);

    const cases = [
      { key: 'po_clean', entry: groundTruth.po_clean },
      { key: 'po_incomplete', entry: groundTruth.po_incomplete },
    ] as const;

    const allIssues: string[] = [];

    for (const item of cases) {
      const pdfPath = path.join(v11Dir, item.entry.file_name);
      const pdfBuffer = readFileSync(pdfPath);
      const draft = await extractPurchaseOrderFromPdfBuffer(
        db,
        {
          buffer: pdfBuffer,
          originalFileName: item.entry.file_name,
          env,
        },
        {
          cache: new BoundedPoExtractionCache(4),
          bypassCache: true,
        },
      );

      const issues = comparePoExtraction(
        item.key,
        draft.extracted,
        item.entry.expected_extracted,
      );
      allIssues.push(...issues);
      console.info(
        `[check-po-extraction] ${item.entry.file_name}: model=${draft.model}, document_type=${draft.document_type}, lines=${String(draft.extracted.line_items.length)}, issues=${String(issues.length)}`,
      );
    }

    if (allIssues.length > 0) {
      console.error('[check-po-extraction] Discrepancies detected:');
      for (const issue of allIssues) {
        console.error(`  - ${issue}`);
      }
      process.exit(1);
    }

    console.info('[check-po-extraction] Live Gemini PO extraction matched V1.1 ground truth.');
  } finally {
    db.close();
  }
}

void main().catch((err: unknown) => {
  console.error(
    '[check-po-extraction] Failed:',
    err instanceof Error ? err.message : 'Unknown error',
  );
  process.exit(1);
});
