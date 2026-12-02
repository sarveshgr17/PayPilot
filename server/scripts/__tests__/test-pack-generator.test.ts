import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GroundTruthEntrySchema,
  ScenarioManifestEntrySchema,
} from '@volt/shared';
import { SEED_PURCHASE_ORDERS, SEED_VENDORS } from '../../src/db/seed-data.js';
import {
  levenshteinDistance,
  normalizeVendorName,
  tokenAwareLevenshteinSimilarity,
} from '../../src/services/vendor-similarity.js';
import {
  DEFAULT_TEST_INVOICES_DIR,
  generateTestPack,
} from '../generate-invoices/index.js';
import { SCENARIO_8_FAKE_VENDOR_NAME } from '../generate-invoices/scenarios.js';
import { scoreAgainstVendor } from '../generate-invoices/similarity.js';

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return result.pages.map((p) => p.text).join('\n');
  } finally {
    await parser.destroy();
  }
}

describe('Invoice test pack generator and vendor similarity', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizes all seeded vendor names accurately and handles suffix rules cleanly', () => {
    for (const vendor of SEED_VENDORS) {
      expect(normalizeVendorName(vendor.name)).toBe(vendor.normalized_name);
    }

    expect(normalizeVendorName('  Acme, Pvt. Ltd. ')).toBe('acme');
    expect(normalizeVendorName('Global Logistics Private Limited')).toBe('global logistics');
    // Suffix tokens in the middle of a name must never be stripped.
    expect(normalizeVendorName('Co Op Logistics Inc')).toBe('co op logistics');
    expect(normalizeVendorName('Inc Services Group LLC')).toBe('inc services group');
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
  });

  it('tunes Scenario 8 fake vendor into [0.65, 0.80] against VND007 and < 0.65 against all others', () => {
    const fakeNorm = normalizeVendorName(SCENARIO_8_FAKE_VENDOR_NAME);
    const v7 = SEED_VENDORS.find((v) => v.id === 'VND007');
    expect(v7).toBeDefined();
    if (!v7) return;

    const v7Score = scoreAgainstVendor(fakeNorm, v7);
    expect(v7Score).toBeGreaterThanOrEqual(0.65);
    expect(v7Score).toBeLessThanOrEqual(0.80);

    // Both canonical VND007 normalized_name and best score lie squarely in [0.65, 0.80].
    const canonicalScore = tokenAwareLevenshteinSimilarity(
      fakeNorm,
      v7.normalized_name,
    );
    expect(canonicalScore).toBeCloseTo(0.75, 4);
    expect(canonicalScore).toBeGreaterThanOrEqual(0.65);
    expect(canonicalScore).toBeLessThanOrEqual(0.80);

    for (const vendor of SEED_VENDORS) {
      if (vendor.id === 'VND007') continue;
      const otherScore = scoreAgainstVendor(fakeNorm, vendor);
      expect(otherScore).toBeLessThan(0.65);
    }
  });

  it('validates all 10 committed PDFs, layouts, ground_truth.json, scenarios.json, and PO reconciliations', async () => {
    const groundTruthRaw = readFileSync(
      path.join(DEFAULT_TEST_INVOICES_DIR, 'ground_truth.json'),
      'utf8',
    );
    const scenariosRaw = readFileSync(
      path.join(DEFAULT_TEST_INVOICES_DIR, 'scenarios.json'),
      'utf8',
    );

    const groundTruth = GroundTruthEntrySchema.array().parse(
      JSON.parse(groundTruthRaw),
    );
    const manifest = ScenarioManifestEntrySchema.array().parse(
      JSON.parse(scenariosRaw),
    );

    expect(groundTruth).toHaveLength(10);
    expect(manifest).toHaveLength(10);
    expect(manifest.map((m) => m.scenario_id)).toEqual([
      '1',
      '2',
      '3',
      '4a',
      '4b',
      '4c',
      '5',
      '6',
      '7',
      '8',
    ]);

    // At least 3 distinct digital layouts plus scanned image-only layout.
    const layouts = new Set(manifest.map((m) => m.layout));
    expect(layouts).toEqual(
      new Set([
        'itemised_tax_separated',
        'bundled_embedded_tax',
        'modern_two_column_footer_po',
        'scanned_image_only',
      ]),
    );

    for (let i = 0; i < manifest.length; i += 1) {
      const m = manifest[i];
      const gt = groundTruth[i];
      if (!m || !gt) continue;

      expect(m.file_name).toBe(gt.file_name);
      expect(m.expected_decision).toBe(gt.expected_decision);

      // Dates strictly inside spec Section 7 window (2026-10-01..2026-11-25)
      expect(m.invoice_date_printed >= '2026-10-01').toBe(true);
      expect(m.invoice_date_printed <= '2026-11-25').toBe(true);

      const pdfPath = path.join(DEFAULT_TEST_INVOICES_DIR, m.file_name);
      expect(existsSync(pdfPath)).toBe(true);

      const pdfBytes = readFileSync(pdfPath);
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      const doc = await PDFDocument.load(pdfBytes);
      expect(doc.getPageCount()).toBe(1);

      // Reconcile line-item math in integer cents
      const lineSumCents = gt.expected_extracted.line_items.reduce(
        (sum, l) => sum + Math.round(l.amount * 100),
        0,
      );
      const subtotalCents = Math.round((gt.expected_extracted.subtotal.value ?? 0) * 100);
      const totalCents = Math.round((gt.expected_extracted.total.value ?? 0) * 100);
      const taxCents = gt.expected_extracted.tax_amount.found
        ? Math.round((gt.expected_extracted.tax_amount.value ?? 0) * 100)
        : 0;

      expect(lineSumCents).toBe(subtotalCents);
      expect(subtotalCents + taxCents).toBe(totalCents);
      expect(totalCents).toBe(m.total_cents);

      if (gt.po_id) {
        const po = SEED_PURCHASE_ORDERS.find((p) => p.id === gt.po_id);
        expect(po).toBeDefined();
        expect(gt.expected_extracted.currency.value).toBe(po?.currency);
      }
    }

    // Scenario 2: +1.5% Shipping & Handling extra-charge line ($2,030 vs $2,000 PO)
    const s2 = groundTruth.find((g) => g.scenario_id === '2');
    expect(s2?.expected_decision).toBe('Approve');
    expect(s2?.expected_extracted.total.value).toBe(2030);
    expect(s2?.expected_extracted.tax_amount.found).toBe(false);
    expect(s2?.expected_extracted.line_items[1]).toEqual({
      description: 'Shipping & Handling',
      quantity: null,
      unit_price: null,
      amount: 30,
    });

    // Scenario 3: +6% unit prices ($3,180 vs $3,000 PO)
    const s3 = groundTruth.find((g) => g.scenario_id === '3');
    expect(s3?.expected_decision).toBe('Flag for review');
    expect(s3?.expected_extracted.total.value).toBe(3180);

    // Scenarios 4a-4c: shared PO-2026-1004, cumulative $10,500 / 105 units
    const s4 = groundTruth.filter((g) => ['4a', '4b', '4c'].includes(g.scenario_id));
    expect(s4.map((x) => x.po_id)).toEqual([
      'PO-2026-1004',
      'PO-2026-1004',
      'PO-2026-1004',
    ]);
    expect(s4.map((x) => x.expected_extracted.total.value)).toEqual([4000, 3500, 3000]);
    expect(s4.map((x) => x.expected_decision)).toEqual([
      'Approve',
      'Approve',
      'Flag for review',
    ]);

    // Scenario 5 vs Scenario 1: same invoice # & total, different layout and bytes
    const s1 = groundTruth.find((g) => g.scenario_id === '1');
    const s5 = groundTruth.find((g) => g.scenario_id === '5');
    expect(s1?.expected_extracted.invoice_number.value).toBe(
      s5?.expected_extracted.invoice_number.value,
    );
    expect(s1?.expected_extracted.total.value).toBe(
      s5?.expected_extracted.total.value,
    );
    expect(s1?.po_id).toBe('PO-2026-1001');
    expect(s5?.po_id).toBe('PO-2026-1001');

    const s1Bytes = readFileSync(path.join(DEFAULT_TEST_INVOICES_DIR, 'scenario-1.pdf'));
    const s5Bytes = readFileSync(path.join(DEFAULT_TEST_INVOICES_DIR, 'scenario-5.pdf'));
    expect(sha256(s1Bytes)).not.toBe(sha256(s5Bytes));

    const s1Text = await extractPdfText(s1Bytes);
    const s5Text = await extractPdfText(s5Bytes);
    expect(s1Text).toContain('NS-2026-1001');
    expect(s5Text).toContain('NS-2026-1001');
    expect(s5Text).toContain('PO-2026-1001');

    // Scenario 6: genuinely image-only PDF with no selectable text & no font resources
    const s6Bytes = readFileSync(path.join(DEFAULT_TEST_INVOICES_DIR, 'scenario-6.pdf'));
    const s6Text = await extractPdfText(s6Bytes);
    expect(s6Text.trim()).toBe('');

    const s6Doc = await PDFDocument.load(s6Bytes);
    const s6Page = s6Doc.getPage(0);
    const resources = s6Page.node.Resources();
    expect(resources?.get(PDFName.of('Font'))).toBeUndefined();
    expect(resources?.get(PDFName.of('XObject'))).toBeDefined();

    // Scenario 7: no PO reference printed on the PDF
    const s7Bytes = readFileSync(path.join(DEFAULT_TEST_INVOICES_DIR, 'scenario-7.pdf'));
    const s7Text = await extractPdfText(s7Bytes);
    expect(s7Text).toContain('HLS-2026-701');
    expect(s7Text).not.toMatch(/PO-2026-/i);
  });

  it('produces byte-for-byte identical artifacts across repeated runs matching committed files', async () => {
    const dirA = mkdtempSync(path.join(tmpdir(), 'volt-gen-a-'));
    const dirB = mkdtempSync(path.join(tmpdir(), 'volt-gen-b-'));
    tempDirs.push(dirA, dirB);

    const resA = await generateTestPack(dirA);
    const resB = await generateTestPack(dirB);

    expect(resA.files).toEqual(resB.files);

    for (const fileInfo of resA.files) {
      const committedBytes = readFileSync(
        path.join(DEFAULT_TEST_INVOICES_DIR, fileInfo.file_name),
      );
      if (fileInfo.file_name.endsWith('.json')) {
        // Committed manifests inside server/test-invoices/ remain frozen with legacy VND-### IDs
        const normalizedCommitted = committedBytes
          .toString('utf8')
          .replace(/VND-(\d{3})/g, 'VND$1');
        const generatedJson = readFileSync(path.join(dirA, fileInfo.file_name), 'utf8');
        expect(generatedJson).toBe(normalizedCommitted);
      } else {
        expect(sha256(committedBytes)).toBe(fileInfo.sha256);
      }
    }
  });
});
