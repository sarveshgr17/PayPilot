import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GroundTruthEntrySchema,
  type ExtractedInvoice,
  type PurchaseOrder,
  type RunRecord,
  type Vendor,
} from '@paypilot/shared';
import { REPO_ROOT } from '../config/env.js';
import { openDatabase, type SqliteDb } from '../db/connection.js';
import { runMigrations } from '../db/migrations.js';
import { createRun, updateRun } from '../db/runs.repo.js';
import { DEFAULT_SETTINGS, SEED_PURCHASE_ORDERS, SEED_VENDORS } from '../db/seed-data.js';
import { seedReferenceData } from '../db/seed.js';
import {
  computeRiskScore,
  decideOutcome,
  evaluateInvoiceDeterministic,
  evaluateInvoiceFromDb,
  isSameVendorForDuplicate,
  matchPurchaseOrder,
  matchVendor,
  normaliseInvoice,
  normalizeCurrency,
  parseDeterministicDate,
  parseEnglishCurrencyToCents,
  roundScaledDecimal,
  toIntegerCents,
} from '../rules/index.js';

const FIXED_AS_OF = '2026-11-28';

function makeBaseExtracted(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendor_name: { value: 'Northstar Industrial Supply Inc', found: true, confidence: 0.99 },
    vendor_address: { value: '420 Industrial Pkwy, Chicago, IL', found: true, confidence: 0.95 },
    vendor_tax_id: { value: '94-3827104', found: true, confidence: 0.99 },
    invoice_number: { value: 'NS-2026-900', found: true, confidence: 0.99 },
    invoice_date: { value: '2026-11-10', found: true, confidence: 0.99 },
    due_date: { value: '2026-12-10', found: true, confidence: 0.99 },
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
      {
        description: 'Stainless Fastener Assortment Kit',
        quantity: 20,
        unit_price: 40,
        amount: 800,
      },
    ],
    consistency_evidence: [],
    ...overrides,
  };
}

function makePriorRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'prior-run-1',
    status: 'completed',
    origin: 'upload',
    file_name: 'prior.pdf',
    file_path: 'uploads/prior.pdf',
    file_hash: 'hash-prior',
    vendor_id: 'VND-001',
    vendor_name_norm: 'northstar industrial supply',
    po_id: 'PO-2026-1001',
    invoice_number_norm: 'NS2026900',
    invoice_date: '2026-11-10',
    invoice_total_cents: 216_000,
    decision: 'Approve',
    risk_score: 0,
    decision_reasons: [],
    billed_lines: [],
    explanation: null,
    vendor_email_draft: null,
    reviewer_decision: null,
    reviewer_note: null,
    reviewed_at: null,
    settings_snapshot: DEFAULT_SETTINGS,
    error_message: null,
    created_at: '2026-11-10T10:00:00.000Z',
    completed_at: '2026-11-10T10:00:05.000Z',
    ...overrides,
  };
}

describe('Deterministic rules engine', () => {
  const tempDirs: string[] = [];
  const dbs: SqliteDb[] = [];

  function createIsolatedSeededDb(): SqliteDb {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'paypilot-phase3-'));
    tempDirs.push(tempDir);
    const db = openDatabase(path.join(tempDir, 'test.db'));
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

  describe('normalisation', () => {
    it('parses integer cents, e4 unit prices, unambiguous/ambiguous dates, and currency symbols', () => {
      expect(parseDeterministicDate('2026-11-10', true)).toEqual({
        iso: '2026-11-10',
        ambiguous: false,
      });
      expect(parseDeterministicDate('Nov 10, 2026', true)).toEqual({
        iso: '2026-11-10',
        ambiguous: false,
      });
      expect(parseDeterministicDate('13/05/2026', true)).toEqual({
        iso: '2026-05-13',
        ambiguous: false,
      });
      expect(parseDeterministicDate('05/22/2026', true)).toEqual({
        iso: '2026-05-22',
        ambiguous: false,
      });
      // Both components <= 12 (including equal 05/05/2026) must be flagged ambiguous
      expect(parseDeterministicDate('04/05/2026', true)).toEqual({
        iso: null,
        ambiguous: true,
      });
      expect(parseDeterministicDate('05/05/2026', true)).toEqual({
        iso: null,
        ambiguous: true,
      });
      expect(parseDeterministicDate('2026-02-30', true)).toEqual({
        iso: null,
        ambiguous: true,
      });
      expect(parseDeterministicDate(null, false)).toEqual({
        iso: null,
        ambiguous: false,
      });

      const norm = normaliseInvoice(
        makeBaseExtracted({
          invoice_number: { value: 'INV-0042', found: true, confidence: 0.99 },
          currency: { value: '€', found: true, confidence: 0.99 },
          subtotal: { value: 19.99, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 19.99, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Micro Screw', quantity: 1000, unit_price: 0.0125, amount: 12.5 },
          ],
        }),
      );
      expect(norm.invoice_number_norm).toBe('INV42');
      expect(norm.currency_iso).toBe('EUR');
      expect(norm.subtotal_cents).toBe(1999);
      expect(norm.line_items[0]?.unit_price_e4).toBe(125);
      expect(norm.line_items[0]?.amount_cents).toBe(1250);
    });

    it('validates ISO 4217 currency codes, symbols, and invalid/missing currencies', () => {
      expect(normalizeCurrency('USD', true)).toBe('USD');
      expect(normalizeCurrency('eur', true)).toBe('EUR');
      expect(normalizeCurrency('GBP', true)).toBe('GBP');
      expect(normalizeCurrency('INR', true)).toBe('INR');

      expect(normalizeCurrency('TBD', true)).toBeNull();
      expect(normalizeCurrency('UNK', true)).toBeNull();
      expect(normalizeCurrency('XXX', true)).toBeNull();
      expect(normalizeCurrency('XTS', true)).toBeNull();

      expect(normalizeCurrency(null, false)).toBeNull();
      expect(normalizeCurrency('', true)).toBeNull();
      expect(normalizeCurrency('   ', true)).toBeNull();

      expect(normalizeCurrency('USD$', true)).toBe('USD');
      expect(normalizeCurrency('$ USD', true)).toBe('USD');
      expect(normalizeCurrency('USD ($)', true)).toBe('USD');
      expect(normalizeCurrency('EUR (€)', true)).toBe('EUR');
      expect(normalizeCurrency('£ GBP', true)).toBe('GBP');
      expect(normalizeCurrency('INR (₹)', true)).toBe('INR');
      expect(normalizeCurrency('EUR ($)', true)).toBeNull();

      const tbdResult = evaluateInvoiceDeterministic(
        makeBaseExtracted({ currency: { value: 'TBD', found: true, confidence: 0.99 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(tbdResult.normalised.currency_iso).toBeNull();
      expect(tbdResult.rules.find((r) => r.id === 'required_fields')?.status).toBe('fail');
      expect(tbdResult.decision).toBe('Request info');
    });

    it('converts decimal amounts to integer cents deterministically without half-cent drift', () => {
      expect(toIntegerCents(1.005)).toBe(101);
      expect(toIntegerCents(2.675)).toBe(268);
      expect(toIntegerCents(19.99)).toBe(1999);
      expect(toIntegerCents(0.01)).toBe(1);
      expect(toIntegerCents(2160)).toBe(216_000);
      expect(toIntegerCents(-19.99)).toBe(-1999);
      expect(toIntegerCents(-1.005)).toBe(-101);
      expect(Object.is(toIntegerCents(0), 0)).toBe(true);
      expect(Object.is(toIntegerCents(-0), 0)).toBe(true);
      expect(toIntegerCents(null)).toBeNull();
      expect(toIntegerCents(Number.NaN)).toBeNull();
      expect(toIntegerCents(Number.POSITIVE_INFINITY)).toBeNull();
      expect(toIntegerCents(Number.NEGATIVE_INFINITY)).toBeNull();
      expect(roundScaledDecimal(0.00015, 4)).toBe(2);

      const norm = normaliseInvoice(
        makeBaseExtracted({
          subtotal: { value: 1.005, found: true, confidence: 0.99 },
          tax_amount: { value: 2.675, found: true, confidence: 0.99 },
          total: { value: 3.68, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Precision Item', quantity: 1, unit_price: 1.005, amount: 1.005 },
          ],
        }),
      );
      expect(norm.subtotal_cents).toBe(101);
      expect(norm.tax_cents).toBe(268);
      expect(norm.total_cents).toBe(368);
      expect(norm.line_items[0]?.amount_cents).toBe(101);
      expect(norm.line_items[0]?.unit_price_e4).toBe(10_050);
    });

    it('applies PO-collision guard using canonical PO reference comparison', () => {
      const norm = normaliseInvoice(
        makeBaseExtracted({
          invoice_number: { value: 'PO-2026-1001', found: true, confidence: 0.99 },
          po_references: ['po 2026/1001', 'PO-2026-1001'],
        }),
      );
      expect(norm.po_references_norm).toEqual(['PO-2026-1001']);
      expect(norm.po_reference_norm).toBe('PO-2026-1001');
      expect(norm.invoice_number.found).toBe(false);
      expect(norm.invoice_number_norm).toBeNull();
      expect(norm.notes).toContain('invoice_number matched PO reference');
    });

    it('verifies deterministic consistency evidence and English written amounts', () => {
      expect(parseEnglishCurrencyToCents('Four thousand dollars and zero cents')).toBe(400_000);
      expect(parseEnglishCurrencyToCents('One hundred twenty-five and 50/100 dollars')).toBe(12_550);
      expect(parseEnglishCurrencyToCents('quatre mille euros')).toBeNull();

      const norm = normaliseInvoice(
        makeBaseExtracted({
          consistency_evidence: [
            {
              type: 'conflicting_totals',
              printed_values: ['$2,160.00', '$2,500.00'],
              excerpts: ['Total: $2,160.00', 'Balance Due: $2,500.00'],
            },
            {
              type: 'written_vs_numeric_total',
              printed_values: ['Four thousand dollars', '$2,160.00'],
              excerpts: ['Amount in words: Four thousand dollars'],
            },
            {
              type: 'written_vs_numeric_total',
              printed_values: ['unparseable garbled words', '$2,160.00'],
              excerpts: ['garbled'],
            },
          ],
        }),
      );

      expect(norm.consistency_findings[0]?.verified).toBe(true);
      expect(norm.consistency_findings[1]?.verified).toBe(true);
      expect(norm.consistency_findings[2]?.verified).toBe(false);
    });
  });

  describe('vendor_check and po_match', () => {
    it('detects exact-alias collision, ambiguity margin, blocked vendor, lookalike, and unknown', () => {
      const collidingVendors: Vendor[] = [
        { ...SEED_VENDORS[0], id: 'V-1', normalized_name: 'acme supply', aliases: [] },
        { ...SEED_VENDORS[1], id: 'V-2', normalized_name: 'other corp', aliases: ['Acme Supply Co'] },
      ];
      const collisionResult = matchVendor(
        normaliseInvoice(makeBaseExtracted({ vendor_name: { value: 'Acme Supply Inc', found: true, confidence: 1 } })),
        collidingVendors,
        DEFAULT_SETTINGS,
      );
      expect(collisionResult.outcome).toBe('ambiguous');
      expect(collisionResult.matched_vendor).toBeNull();

      // Blocked vendor VND-008
      const blockedResult = matchVendor(
        normaliseInvoice(makeBaseExtracted({ vendor_name: { value: 'Apex Counterfeit Trading LLC', found: true, confidence: 1 } })),
        SEED_VENDORS,
        DEFAULT_SETTINGS,
      );
      expect(blockedResult.outcome).toBe('blocked');

      // Two close fuzzy approved candidates > 0.80 within < 0.05 margin -> ambiguous
      const closeVendors: Vendor[] = [
        { ...SEED_VENDORS[0], id: 'V-A', name: 'Global Tech Services Inc', normalized_name: 'global tech services', aliases: [] },
        { ...SEED_VENDORS[1], id: 'V-B', name: 'Global Tech Service Inc', normalized_name: 'global tech service', aliases: [] },
      ];
      const fuzzyAmbiguous = matchVendor(
        normaliseInvoice(makeBaseExtracted({ vendor_name: { value: 'Global Tech Servicess Inc', found: true, confidence: 1 } })),
        closeVendors,
        DEFAULT_SETTINGS,
      );
      expect(fuzzyAmbiguous.outcome).toBe('ambiguous');
    });

    it('enforces PO defect priority closed -> expired -> belongs_to_other_vendor and preserves PO for downstream rules', () => {
      const v1 = SEED_VENDORS[0];
      const vendorMatch = matchVendor(normaliseInvoice(makeBaseExtracted()), SEED_VENDORS, DEFAULT_SETTINGS);

      const closedWrongVendorPo: PurchaseOrder = {
        ...SEED_PURCHASE_ORDERS[0],
        id: 'PO-MULTI-DEFECT',
        vendor_id: 'VND-002',
        status: 'closed',
        valid_until: '2025-01-01',
      };

      const res1 = matchPurchaseOrder(
        normaliseInvoice(makeBaseExtracted({ po_references: ['PO-MULTI-DEFECT'] })),
        vendorMatch,
        [closedWrongVendorPo],
        FIXED_AS_OF,
        SEED_VENDORS,
      );
      expect(res1.outcome).toBe('closed');
      expect(res1.po?.id).toBe('PO-MULTI-DEFECT');

      const expiredWrongVendorPo: PurchaseOrder = {
        ...closedWrongVendorPo,
        status: 'open',
      };
      const res2 = matchPurchaseOrder(
        normaliseInvoice(makeBaseExtracted({ po_references: ['PO-MULTI-DEFECT'] })),
        vendorMatch,
        [expiredWrongVendorPo],
        FIXED_AS_OF,
        SEED_VENDORS,
      );
      expect(res2.outcome).toBe('expired');

      const wrongVendorPo: PurchaseOrder = {
        ...expiredWrongVendorPo,
        valid_until: '2027-12-31',
      };
      const res3 = matchPurchaseOrder(
        normaliseInvoice(makeBaseExtracted({ po_references: ['PO-MULTI-DEFECT'] })),
        vendorMatch,
        [wrongVendorPo],
        FIXED_AS_OF,
        SEED_VENDORS,
      );
      expect(res3.outcome).toBe('belongs_to_other_vendor');
      expect(v1.id).toBe('VND-001');
    });
  });

  describe('focused rule and unit-test matrix', () => {
    it('evaluates tax ID edit distances 0, 1, 2, missing tax ID, and vendor with null tax_id', () => {
      // Edit distance 0 -> Approve
      const d0 = evaluateInvoiceDeterministic(makeBaseExtracted(), {
        vendors: SEED_VENDORS,
        purchaseOrders: SEED_PURCHASE_ORDERS,
        settings: DEFAULT_SETTINGS,
        asOf: FIXED_AS_OF,
      });
      expect(d0.rules.find((r) => r.id === 'tax_id_match')?.status).toBe('pass');
      expect(d0.decision).toBe('Approve');

      // Edit distance 1 -> warn (+10), still approves
      const d1 = evaluateInvoiceDeterministic(
        makeBaseExtracted({ vendor_tax_id: { value: '94-3827105', found: true, confidence: 0.99 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(d1.rules.find((r) => r.id === 'tax_id_match')?.status).toBe('warn');
      expect(d1.decision).toBe('Approve');
      expect(d1.risk_score).toBe(10);

      // Edit distance 2 -> fail (+75), Flag for review
      const d2 = evaluateInvoiceDeterministic(
        makeBaseExtracted({ vendor_tax_id: { value: '94-3827199', found: true, confidence: 0.99 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(d2.rules.find((r) => r.id === 'tax_id_match')?.status).toBe('fail');
      expect(d2.decision).toBe('Flag for review');
      expect(d2.risk_score).toBe(75);

      // Missing invoice tax ID -> Request info + tax_id_match skipped (0 points)
      const missingTaxId = evaluateInvoiceDeterministic(
        makeBaseExtracted({ vendor_tax_id: { value: null, found: false, confidence: 0 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(missingTaxId.decision).toBe('Request info');
      expect(missingTaxId.rules.find((r) => r.id === 'tax_id_match')?.evidence?.skipped).toBe(true);
      expect(missingTaxId.risk_score).toBe(35);

      // Vendor record with null tax_id (VND-009) -> tax_id_match fail -> Flag for review
      const vendorNullTax = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Silverline Facilities Maintenance Corp', found: true, confidence: 0.99 },
          vendor_tax_id: { value: '12-3456789', found: true, confidence: 0.99 },
          po_references: ['PO-2026-9999'],
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: [
            {
              ...SEED_PURCHASE_ORDERS[0],
              id: 'PO-2026-9999',
              vendor_id: 'VND-009',
              subtotal_cents: 200_000,
              tax_cents: 16_000,
              total_cents: 216_000,
            },
          ],
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(vendorNullTax.rules.find((r) => r.id === 'tax_id_match')?.status).toBe('fail');
      expect(vendorNullTax.decision).toBe('Flag for review');
    });

    it('handles closed/expired/wrong-vendor/multiple POs and validates date & currency against resolved POs', () => {
      // Closed PO-2026-1008 with out-of-window date & EUR currency
      const closedWithBadDateAndCurrency = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Silverline Facilities Maintenance Corp', found: true, confidence: 0.99 },
          po_references: ['PO-2026-1008'],
          invoice_date: { value: '2024-12-01', found: true, confidence: 0.99 },
          currency: { value: 'EUR', found: true, confidence: 0.99 },
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(closedWithBadDateAndCurrency.po_match.outcome).toBe('closed');
      expect(closedWithBadDateAndCurrency.rules.find((r) => r.id === 'date_validity')?.status).toBe('fail');
      expect(closedWithBadDateAndCurrency.rules.find((r) => r.id === 'currency_match')?.status).toBe('fail');
      expect(closedWithBadDateAndCurrency.decision).toBe('Flag for review');

      // Expired PO-2026-1009 -> Flag for review
      const expiredPo = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Silverline Facilities Maintenance Corp', found: true, confidence: 0.99 },
          po_references: ['PO-2026-1009'],
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(expiredPo.po_match.outcome).toBe('expired');
      expect(expiredPo.decision).toBe('Flag for review');

      // Wrong-vendor PO (VND-001 billing PO-2026-1002 belonging to VND-002)
      const wrongVendor = evaluateInvoiceDeterministic(
        makeBaseExtracted({ po_references: ['PO-2026-1002'] }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(wrongVendor.po_match.outcome).toBe('belongs_to_other_vendor');
      expect(wrongVendor.decision).toBe('Flag for review');

      // Multiple PO references -> Flag for review (not Request info)
      const multiPo = evaluateInvoiceDeterministic(
        makeBaseExtracted({ po_references: ['PO-2026-1001', 'PO-2026-1002'] }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(multiPo.po_match.outcome).toBe('multiple_references');
      expect(multiPo.rules.find((r) => r.id === 'required_fields')?.status).toBe('pass');
      expect(multiPo.rules.find((r) => r.id === 'date_validity')?.evidence?.skipped).toBe(true);
      expect(multiPo.decision).toBe('Flag for review');
    });

    it('handles ambiguous/future dates, non-USD currency, zero/negative total, and embedded-tax vs missing subtotal', () => {
      const futureDate = evaluateInvoiceDeterministic(
        makeBaseExtracted({ invoice_date: { value: '2026-12-05', found: true, confidence: 0.99 } }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(futureDate.rules.find((r) => r.id === 'date_validity')?.status).toBe('fail');
      expect(futureDate.decision).toBe('Flag for review');

      const ambiguousDate = evaluateInvoiceDeterministic(
        makeBaseExtracted({ invoice_date: { value: '04/05/2026', found: true, confidence: 0.99 } }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(ambiguousDate.decision).toBe('Request info');

      const nonUsd = evaluateInvoiceDeterministic(
        makeBaseExtracted({ currency: { value: 'GBP', found: true, confidence: 0.99 } }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(nonUsd.rules.find((r) => r.id === 'currency_match')?.status).toBe('fail');
      expect(nonUsd.decision).toBe('Flag for review');

      const zeroTotal = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          subtotal: { value: 0, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 0, found: true, confidence: 0.99 },
          line_items: [],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(zeroTotal.rules.find((r) => r.id === 'positive_amount')?.status).toBe('fail');
      expect(zeroTotal.decision).toBe('Reject');

      const negTotal = evaluateInvoiceDeterministic(
        makeBaseExtracted({ total: { value: -50, found: true, confidence: 0.99 } }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(negTotal.decision).toBe('Reject');

      // Missing subtotal with no separate tax must warn (not embedded-tax pass)
      const missingSubtotal = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          subtotal: { value: null, found: false, confidence: 0 },
          tax_amount: { value: null, found: false, confidence: 0 },
          tax_rate: { value: null, found: false, confidence: 0 },
          total: { value: 2000, found: true, confidence: 0.99 },
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(missingSubtotal.rules.find((r) => r.id === 'line_items_sum')?.status).toBe('warn');
      expect(missingSubtotal.rules.find((r) => r.id === 'tax_arithmetic')?.status).toBe('warn');
    });

    it('handles line-item edge cases: missing unit price, null qty, empty lines, ambiguity, and aggregate excess quantity', () => {
      // Missing unit price -> fail
      const missingUnitPrice = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          line_items: [
            { description: 'Heavy-Duty Torque Wrench Set', quantity: 10, unit_price: null, amount: 1200 },
          ],
          subtotal: { value: 1200, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 1200, found: true, confidence: 0.99 },
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(missingUnitPrice.rules.find((r) => r.id === 'line_items_vs_po')?.status).toBe('fail');
      expect(missingUnitPrice.decision).toBe('Flag for review');

      // Null quantity on ordinary line -> skips quantity check with note, persists billed_lines
      const nullQty = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          line_items: [
            { description: 'Heavy-Duty Torque Wrench Set', quantity: null, unit_price: 120, amount: 1200 },
          ],
          subtotal: { value: 1200, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 1200, found: true, confidence: 0.99 },
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(nullQty.rules.find((r) => r.id === 'line_items_vs_po')?.status).toBe('pass');
      expect(nullQty.billed_lines).toEqual([{ po_line_number: 1, quantity: null, amount_cents: 120_000 }]);

      // Empty line items -> warn (+10), still approves if rest ok
      const emptyLines = evaluateInvoiceDeterministic(
        makeBaseExtracted({ line_items: [] }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(emptyLines.rules.find((r) => r.id === 'line_items_vs_po')?.status).toBe('warn');
      expect(emptyLines.rules.find((r) => r.id === 'line_items_sum')?.status).toBe('warn');
      expect(emptyLines.decision).toBe('Approve');

      // Line description ambiguity (< 0.05 lead between two plausible PO lines >= 0.80)
      const ambigPo: PurchaseOrder = {
        ...SEED_PURCHASE_ORDERS[0],
        id: 'PO-AMBIG-LINE',
        line_items: [
          { line_number: 1, description: 'Industrial Steel Bolt Kit Alpha', quantity: 10, unit_price_e4: 100_000, amount_cents: 100_000 },
          { line_number: 2, description: 'Industrial Steel Bolt Kit Beta', quantity: 10, unit_price_e4: 100_000, amount_cents: 100_000 },
        ],
        subtotal_cents: 200_000,
        tax_cents: 0,
        total_cents: 200_000,
      };
      const ambigLineEval = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          po_references: ['PO-AMBIG-LINE'],
          subtotal: { value: 50, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 50, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Industrial Steel Bolt Kit Gamma', quantity: 5, unit_price: 10, amount: 50 },
          ],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: [ambigPo], settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(ambigLineEval.rules.find((r) => r.id === 'line_items_vs_po')?.status).toBe('fail');

      // Multiple invoice lines aggregating to excess PO quantity (6 + 6 = 12 > 10)
      // Must fail AND persist billed_lines allocations for auditability
      const aggExcess = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          subtotal: { value: 1440, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 1440, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Heavy-Duty Torque Wrench Set', quantity: 6, unit_price: 120, amount: 720 },
            { description: 'Heavy-Duty Torque Wrench Set', quantity: 6, unit_price: 120, amount: 720 },
          ],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(aggExcess.rules.find((r) => r.id === 'line_items_vs_po')?.status).toBe('fail');
      expect(aggExcess.decision).toBe('Flag for review');
      expect(aggExcess.billed_lines).toHaveLength(2);

      // Ordinary PO lines containing extra-charge keywords (e.g. "Shipping", "Freight", "Handling")
      // must match the PO line first instead of being skipped as extra charges.
      const po1003ExactOk = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'BlueRidge Packaging Solutions Corp', found: true, confidence: 0.99 },
          vendor_tax_id: { value: '81-5039264', found: true, confidence: 0.99 },
          po_references: ['PO-2026-1003'],
          subtotal: { value: 3000, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 3000, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Corrugated Shipping Cartons 18x14x12', quantity: 50, unit_price: 50, amount: 2500 },
            { description: 'Reinforced Kraft Packing Tape Rolls', quantity: 20, unit_price: 25, amount: 500 },
          ],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      const po1003LineRule = po1003ExactOk.rules.find((r) => r.id === 'line_items_vs_po');
      expect(po1003LineRule?.status).toBe('pass');
      expect(po1003LineRule?.evidence?.extra_charges).toEqual([]);
      expect(po1003ExactOk.billed_lines).toEqual([
        { po_line_number: 1, quantity: 50, amount_cents: 250_000 },
        { po_line_number: 2, quantity: 20, amount_cents: 50_000 },
      ]);

      // PO-2026-1003 line 1 ("Corrugated Shipping Cartons 18x14x12") still undergoes unit-price validation
      const po1003CartonOverpriced = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'BlueRidge Packaging Solutions Corp', found: true, confidence: 0.99 },
          vendor_tax_id: { value: '81-5039264', found: true, confidence: 0.99 },
          po_references: ['PO-2026-1003'],
          subtotal: { value: 53, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 53, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Corrugated Shipping Cartons 18x14x12', quantity: 1, unit_price: 53, amount: 53 },
          ],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      const cartonRule = po1003CartonOverpriced.rules.find((r) => r.id === 'line_items_vs_po');
      expect(cartonRule?.status).toBe('fail');
      expect(cartonRule?.evidence?.extra_charges).toEqual([]);
      expect(po1003CartonOverpriced.decision).toBe('Flag for review');

      // PO-2026-1006 ("Regional Freight Pallet Handling") matches ordinary PO line 1 while genuine extra charges still exclude
      const po1006WithExtra = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Harborview Logistics Services Co', found: true, confidence: 0.99 },
          vendor_tax_id: { value: '35-8471920', found: true, confidence: 0.99 },
          po_references: ['PO-2026-1006'],
          subtotal: { value: 1825, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 1825, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Regional Freight Pallet Handling', quantity: 12, unit_price: 150, amount: 1800 },
            { description: 'Shipping & Handling', quantity: null, unit_price: null, amount: 25 },
          ],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      const po1006Rule = po1006WithExtra.rules.find((r) => r.id === 'line_items_vs_po');
      expect(po1006Rule?.status).toBe('pass');
      expect(po1006Rule?.evidence?.extra_charges).toEqual([
        { description: 'Shipping & Handling', keyword: 'shipping', amount_cents: 2500 },
      ]);
      expect(po1006WithExtra.billed_lines).toEqual([
        { po_line_number: 1, quantity: 12, amount_cents: 180_000 },
      ]);

      const po1006OverQty = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Harborview Logistics Services Co', found: true, confidence: 0.99 },
          vendor_tax_id: { value: '35-8471920', found: true, confidence: 0.99 },
          po_references: ['PO-2026-1006'],
          subtotal: { value: 1950, found: true, confidence: 0.99 },
          tax_amount: { value: 0, found: true, confidence: 0.99 },
          total: { value: 1950, found: true, confidence: 0.99 },
          line_items: [
            { description: 'Regional Freight Pallet Handling', quantity: 13, unit_price: 150, amount: 1950 },
          ],
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(po1006OverQty.rules.find((r) => r.id === 'line_items_vs_po')?.status).toBe('fail');
    });

    it('handles duplicate detection across matched/unmatched vendors, null safety, and 7-day recurring window', () => {
      // Shared vendor matcher never matches null/empty
      expect(isSameVendorForDuplicate({ vendor_id: null, vendor_name_norm: null }, { vendor_id: null, vendor_name_norm: null })).toBe(false);
      expect(isSameVendorForDuplicate({ vendor_id: 'VND-001', vendor_name_norm: 'a' }, { vendor_id: 'VND-002', vendor_name_norm: 'a' })).toBe(false);
      expect(isSameVendorForDuplicate({ vendor_id: 'VND-001', vendor_name_norm: 'northstar industrial supply' }, { vendor_id: null, vendor_name_norm: 'northstar industrial supply' })).toBe(true);

      // Suspected duplicate: same vendor + invoice number with different total
      const diffTotal = evaluateInvoiceDeterministic(
        makeBaseExtracted({ total: { value: 1900, found: true, confidence: 0.99 }, subtotal: { value: 1900, found: true, confidence: 0.99 }, tax_amount: { value: 0, found: true, confidence: 0.99 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
          duplicateCandidates: [makePriorRun()],
        },
      );
      expect(diffTotal.rules.find((r) => r.id === 'duplicate_detection')?.status).toBe('warn');
      expect(diffTotal.decision).toBe('Flag for review');
      expect(diffTotal.risk_score).toBeGreaterThanOrEqual(30);

      // Suspected duplicate: different invoice number, identical total, 7 days apart -> Flag
      const within7Days = evaluateInvoiceDeterministic(
        makeBaseExtracted({ invoice_number: { value: 'NS-2026-901', found: true, confidence: 0.99 }, invoice_date: { value: '2026-11-17', found: true, confidence: 0.99 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
          duplicateCandidates: [makePriorRun({ invoice_date: '2026-11-10' })],
        },
      );
      expect(within7Days.rules.find((r) => r.id === 'duplicate_detection')?.status).toBe('warn');
      expect(within7Days.decision).toBe('Flag for review');

      // Recurring monthly invoice (same vendor, same amount, different invoice number, 30 days apart) -> Approve
      const monthlyRecurring = evaluateInvoiceDeterministic(
        makeBaseExtracted({ invoice_number: { value: 'NS-2026-902', found: true, confidence: 0.99 }, invoice_date: { value: '2026-11-25', found: true, confidence: 0.99 } }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
          duplicateCandidates: [makePriorRun({ invoice_date: '2026-10-25' })],
        },
      );
      expect(monthlyRecurring.rules.find((r) => r.id === 'duplicate_detection')?.status).toBe('pass');
      expect(monthlyRecurring.decision).toBe('Approve');

      // Comparison when current vendor is unmatched (vendor_id null) vs prior matched vendor_id using vendor_name_norm
      const acrossUnmatched = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Unlisted Vendor Co', found: true, confidence: 0.99 },
          invoice_number: { value: 'UV-100', found: true, confidence: 0.99 },
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
          duplicateCandidates: [
            makePriorRun({
              id: 'prior-unlisted',
              vendor_id: null,
              vendor_name_norm: 'unlisted vendor',
              invoice_number_norm: 'UV100',
              invoice_total_cents: 216_000,
            }),
          ],
        },
      );
      expect(acrossUnmatched.rules.find((r) => r.id === 'duplicate_detection')?.status).toBe('fail');
      expect(acrossUnmatched.decision).toBe('Reject');
    });

    it('enforces tier precedence Reject > Request info > Flag for review > Approve and caps risk score at 100', () => {
      // 1. blocked vendor + missing invoice number -> Reject
      const blockedPlusMissing = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Apex Counterfeit Trading LLC', found: true, confidence: 0.99 },
          invoice_number: { value: null, found: false, confidence: 0 },
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(blockedPlusMissing.decision).toBe('Reject');
      expect(blockedPlusMissing.decision_reasons.map((r) => r.signal_id)).toEqual(
        expect.arrayContaining(['vendor_blocked', 'required_fields_missing']),
      );

      // 2. unknown vendor + missing invoice number -> Request info
      const unknownPlusMissing = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          vendor_name: { value: 'Completely Unknown Logistics LLC', found: true, confidence: 0.99 },
          invoice_number: { value: null, found: false, confidence: 0 },
        }),
        { vendors: SEED_VENDORS, purchaseOrders: SEED_PURCHASE_ORDERS, settings: DEFAULT_SETTINGS, asOf: FIXED_AS_OF },
      );
      expect(unknownPlusMissing.decision).toBe('Request info');

      // 3. suspected duplicate + missing invoice number -> Request info
      const suspectedPlusMissing = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          invoice_number: { value: null, found: false, confidence: 0 },
          invoice_date: { value: '2026-11-12', found: true, confidence: 0.99 },
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
          duplicateCandidates: [makePriorRun({ invoice_date: '2026-11-10', invoice_total_cents: 216_000 })],
        },
      );
      expect(suspectedPlusMissing.rules.find((r) => r.id === 'duplicate_detection')?.status).toBe('warn');
      expect(suspectedPlusMissing.decision).toBe('Request info');

      // 4. exact duplicate + missing invoice date -> Reject (clarified replacement test)
      const exactPlusMissingDate = evaluateInvoiceDeterministic(
        makeBaseExtracted({
          invoice_date: { value: null, found: false, confidence: 0 },
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
          duplicateCandidates: [makePriorRun()],
        },
      );
      expect(exactPlusMissingDate.rules.find((r) => r.id === 'duplicate_detection')?.status).toBe('fail');
      expect(exactPlusMissingDate.rules.find((r) => r.id === 'required_fields')?.status).toBe('fail');
      expect(exactPlusMissingDate.decision).toBe('Reject');

      // Direct decision-stage precedence & risk score cap check (90 + 35 + 75 = 200 -> capped at 100)
      const capped = computeRiskScore([
        { signal_id: 'duplicate_exact', tier: 1, severity: 'critical', summary: 'Exact dup' },
        { signal_id: 'duplicate_exact', tier: 1, severity: 'critical', summary: 'Not double-counted' },
        { signal_id: 'required_fields_missing', tier: 2, severity: 'high', summary: 'Missing field' },
        { signal_id: 'tax_id_mismatch', tier: 3, severity: 'critical', summary: 'Tax ID mismatch' },
      ]);
      expect(capped).toBe(100);

      const syntheticOutcome = decideOutcome({
        vendorMatch: { outcome: 'exact_or_alias_match', matched_vendor: SEED_VENDORS[0], score: 1, candidates: [], notes: [] },
        poMatch: { outcome: 'found', po: SEED_PURCHASE_ORDERS[0], references: ['PO-2026-1001'], notes: [] },
        rules: [
          { id: 'duplicate_detection', name: 'Duplicate Detection', status: 'fail', severity: 'critical', detail: 'Exact' },
          { id: 'required_fields', name: 'Required Fields', status: 'fail', severity: 'high', detail: 'Missing' },
        ],
        billedLines: [],
      });
      expect(syntheticOutcome.decision).toBe('Reject');
    });
  });

  describe('DB integration with bundled test pack and excludeRunId', () => {
    it('evaluates all 10 Phase 2 ground_truth scenarios sequentially against SQLite and handles excludeRunId', () => {
      const db = createIsolatedSeededDb();
      const rawGroundTruth = readFileSync(
        path.join(REPO_ROOT, 'server', 'test-invoices', 'ground_truth.json'),
        'utf8',
      );
      const scenarios = GroundTruthEntrySchema.array().parse(JSON.parse(rawGroundTruth));
      expect(scenarios).toHaveLength(10);

      const decisionsByScenario: Record<string, string> = {};
      const runIdsByScenario: Record<string, string> = {};

      for (const entry of scenarios) {
        const runId = `test-pack-${entry.scenario_id}`;
        runIdsByScenario[entry.scenario_id] = runId;

        createRun(db, {
          id: runId,
          origin: 'sample',
          file_name: entry.file_name,
          file_path: `samples/${entry.file_name}`,
          settings_snapshot: DEFAULT_SETTINGS,
          created_at: `2026-11-28T10:00:0${String(Object.keys(decisionsByScenario).length)}.000Z`,
        });

        const result = evaluateInvoiceFromDb(db, entry.expected_extracted, {
          currentRunId: runId,
          asOf: FIXED_AS_OF,
        });
        decisionsByScenario[entry.scenario_id] = result.decision;

        updateRun(db, runId, {
          status: 'completed',
          vendor_id: result.vendor_match.matched_vendor?.id ?? null,
          vendor_name_norm: result.normalised.vendor_name_norm,
          po_id: result.po_match.po?.id ?? null,
          invoice_number_norm: result.normalised.invoice_number_norm,
          invoice_date: result.normalised.invoice_date_iso,
          invoice_total_cents: result.normalised.total_cents,
          decision: result.decision,
          risk_score: result.risk_score,
          decision_reasons: result.decision_reasons,
          billed_lines: result.billed_lines,
          completed_at: '2026-11-28T10:01:00.000Z',
        });

        expect(result.decision).toBe(entry.expected_decision);

        if (entry.scenario_id === '2') {
          expect(result.decision_reasons.map((r) => r.signal_id)).toEqual([
            'amount_vs_po_tolerance_warn',
            'cumulative_billing_tolerance_warn',
          ]);
          expect(result.risk_score).toBe(20);
        }

        if (entry.scenario_id === '3') {
          const lineRule = result.rules.find((r) => r.id === 'line_items_vs_po');
          expect(lineRule?.status).toBe('fail');
          expect(lineRule?.evidence?.extra_charges).toEqual([]);
          expect(lineRule?.evidence?.line_matches).toEqual([
            expect.objectContaining({
              description: 'Corrugated Shipping Cartons 18x14x12',
              matched_po_line: 1,
              method: 'exact',
              unit_price_e4: 530_000,
              po_unit_price_e4: 500_000,
              unit_price_cap_e4: 510_000,
            }),
            expect.objectContaining({
              description: 'Reinforced Kraft Packing Tape Rolls',
              matched_po_line: 2,
              method: 'exact',
              unit_price_e4: 265_000,
              po_unit_price_e4: 250_000,
              unit_price_cap_e4: 255_000,
            }),
          ]);
          expect(lineRule?.evidence?.issues).toEqual([
            expect.stringContaining('Corrugated Shipping Cartons 18x14x12'),
            expect.stringContaining('Reinforced Kraft Packing Tape Rolls'),
          ]);
          expect(result.billed_lines).toEqual([
            { po_line_number: 1, quantity: 50, amount_cents: 265_000 },
            { po_line_number: 2, quantity: 20, amount_cents: 53_000 },
          ]);
          expect(result.decision_reasons.map((r) => r.signal_id)).toEqual([
            'amount_vs_po_exceeded',
            'line_items_vs_po_failed',
            'cumulative_billing_exceeded',
          ]);
        }

        if (entry.scenario_id === '4c') {
          const cumRule = result.rules.find((r) => r.id === 'cumulative_billing');
          expect(cumRule?.status).toBe('fail');
          expect(cumRule?.evidence).toEqual(
            expect.objectContaining({
              po_id: 'PO-2026-1004',
              po_total_cents: 1_000_000,
              po_cap_cents: 1_020_000,
              prior_billed_cents: 750_000,
              current_invoice_cents: 300_000,
              projected_billed_cents: 1_050_000,
              remaining_balance_cents: -50_000,
            }),
          );
          expect(
            (cumRule?.evidence?.prior_ledger as Array<{ run_id: string }> | undefined)?.map(
              (l) => l.run_id,
            ),
          ).toEqual([runIdsByScenario['4a'], runIdsByScenario['4b']]);

          const lineRule = result.rules.find((r) => r.id === 'line_items_vs_po');
          expect(lineRule?.status).toBe('fail');
          expect(lineRule?.evidence?.quantity_checks).toEqual([
            {
              po_line_number: 1,
              po_quantity: 100,
              prior_billed_quantity: 75,
              remaining_quantity: 25,
              invoice_aggregated_quantity: 30,
            },
          ]);
          expect(result.billed_lines).toEqual([
            { po_line_number: 1, quantity: 30, amount_cents: 300_000 },
          ]);
        }

        if (entry.scenario_id === '5') {
          const dupRule = result.rules.find((r) => r.id === 'duplicate_detection');
          expect(dupRule?.status).toBe('fail');
          expect(dupRule?.evidence?.match_type).toBe('exact');
          expect(dupRule?.evidence?.matched_run_id).toBe(runIdsByScenario['1']);
          expect(dupRule?.evidence?.matched_run_ids).toContain(runIdsByScenario['1']);
          expect(result.decision_reasons.map((r) => r.signal_id)).toEqual([
            'duplicate_exact',
            'line_items_vs_po_failed',
            'cumulative_billing_exceeded',
          ]);
          expect(result.risk_score).toBe(100);
        }

        if (entry.scenario_id === '8') {
          expect(result.vendor_match.outcome).toBe('lookalike');
          expect(result.vendor_match.matched_vendor).toBeNull();
          expect(result.vendor_match.score).toBeGreaterThanOrEqual(0.65);
          expect(result.vendor_match.score).toBeLessThanOrEqual(0.8);
          expect(result.vendor_match.candidates[0]).toEqual(
            expect.objectContaining({
              vendor_id: 'VND-007',
              vendor_name: 'Horizon Semiconductor Supply Inc',
              score: result.vendor_match.score,
            }),
          );
          expect(result.vendor_match.notes[0]).toContain('VND-007');
          expect(result.vendor_match.notes[0]).toContain('Horizon Semiconductor Supply Inc');
          expect(result.decision_reasons.map((r) => r.signal_id)).toEqual(['vendor_lookalike']);
          expect(result.risk_score).toBe(75);
        }
      }

      // Re-evaluating Scenario 4a with currentRunId='test-pack-4a' excludes itself from cumulative PO billing and duplicates
      const s4a = scenarios.find((s) => s.scenario_id === '4a')!;
      const reeval4a = evaluateInvoiceFromDb(db, s4a.expected_extracted, {
        currentRunId: 'test-pack-4a',
        asOf: FIXED_AS_OF,
      });
      // Prior qualifying run on PO-2026-1004 is only 4b ($3,500), plus current 4a ($4,000) = $7,500 <= $10,000 -> Approve
      expect(reeval4a.decision).toBe('Approve');
      const cumRule = reeval4a.rules.find((r) => r.id === 'cumulative_billing');
      expect(cumRule?.evidence?.prior_billed_cents).toBe(350_000);
      expect(cumRule?.evidence?.projected_billed_cents).toBe(750_000);
    });
  });

  describe('rule and normalisation edge cases', () => {
    function makeHardeningBaseExtracted(
      overrides: Partial<ExtractedInvoice> = {},
    ): ExtractedInvoice {
      return makeBaseExtracted({
        invoice_number: { value: 'NS-2026-990', found: true, confidence: 0.99 },
        ...overrides,
      });
    }

    it('rejects negative unit prices and zero/negative quantities on ordinary PO line matches', () => {
      const negPriceResult = evaluateInvoiceDeterministic(
        makeHardeningBaseExtracted({
          line_items: [
            {
              description: 'Heavy-Duty Torque Wrench Set',
              quantity: 2,
              unit_price: -120,
              amount: 1200,
            },
            {
              description: 'Stainless Fastener Assortment Kit',
              quantity: 20,
              unit_price: 40,
              amount: 800,
            },
          ],
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      const negPriceRule = negPriceResult.rules.find((r) => r.id === 'line_items_vs_po');
      expect(negPriceRule?.status).toBe('fail');
      expect(JSON.stringify(negPriceRule?.evidence)).toContain(
        'unit price must be a finite non-negative amount',
      );
      expect(negPriceResult.decision).toBe('Flag for review');

      for (const badQty of [0, -3]) {
        const badQtyResult = evaluateInvoiceDeterministic(
          makeHardeningBaseExtracted({
            line_items: [
              {
                description: 'Heavy-Duty Torque Wrench Set',
                quantity: badQty,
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
          }),
          {
            vendors: SEED_VENDORS,
            purchaseOrders: SEED_PURCHASE_ORDERS,
            settings: DEFAULT_SETTINGS,
            asOf: FIXED_AS_OF,
          },
        );
        const qtyRule = badQtyResult.rules.find((r) => r.id === 'line_items_vs_po');
        expect(qtyRule?.status).toBe('fail');
        expect(JSON.stringify(qtyRule?.evidence)).toContain(
          'quantity must be a finite positive number',
        );
        expect(badQtyResult.decision).toBe('Flag for review');
      }
    });

    it('skips line_items_sum when total and line/subtotal are both absent, while warning or evaluating when data exists', () => {
      const emptyAllMissing = evaluateInvoiceDeterministic(
        makeHardeningBaseExtracted({
          subtotal: { value: null, found: false, confidence: 0 },
          tax_amount: { value: null, found: false, confidence: 0 },
          total: { value: null, found: false, confidence: 0 },
          line_items: [],
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      const skippedSumRule = emptyAllMissing.rules.find((r) => r.id === 'line_items_sum');
      expect(skippedSumRule?.status).toBe('warn');
      expect(skippedSumRule?.evidence?.skipped).toBe(true);

      // When total is present but lines/subtotal missing, line_items_sum warns cleanly (not skipped)
      const missingLinesWithTotal = evaluateInvoiceDeterministic(
        makeHardeningBaseExtracted({
          subtotal: { value: null, found: false, confidence: 0 },
          line_items: [],
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      const warnSumRule = missingLinesWithTotal.rules.find((r) => r.id === 'line_items_sum');
      expect(warnSumRule?.status).toBe('warn');
      expect(warnSumRule?.evidence?.skipped).not.toBe(true);

      // When lines and subtotal exist (even if total missing), line_items_sum evaluates pass/fail
      const linesPresentMissingTotal = evaluateInvoiceDeterministic(
        makeHardeningBaseExtracted({
          total: { value: null, found: false, confidence: 0 },
        }),
        {
          vendors: SEED_VENDORS,
          purchaseOrders: SEED_PURCHASE_ORDERS,
          settings: DEFAULT_SETTINGS,
          asOf: FIXED_AS_OF,
        },
      );
      expect(linesPresentMissingTotal.rules.find((r) => r.id === 'line_items_sum')?.status).toBe(
        'pass',
      );
    });

    it('parses YYYY/MM/DD and named-month ordinals cleanly while keeping ambiguous numeric dates rejected, and strips ISO 4217 currency tokens from money strings', () => {
      expect(parseDeterministicDate('2026/05/04', true)).toEqual({
        iso: '2026-05-04',
        ambiguous: false,
      });
      expect(parseDeterministicDate('Nov 10th, 2026', true)).toEqual({
        iso: '2026-11-10',
        ambiguous: false,
      });
      expect(parseDeterministicDate('1st Nov 2026', true)).toEqual({
        iso: '2026-11-01',
        ambiguous: false,
      });
      expect(parseDeterministicDate('2026 Nov 22nd', true)).toEqual({
        iso: '2026-11-22',
        ambiguous: false,
      });
      // Numeric ambiguous dates must remain ambiguous
      expect(parseDeterministicDate('04/05/2026', true)).toEqual({
        iso: null,
        ambiguous: true,
      });
      expect(parseDeterministicDate('05/05/2026', true)).toEqual({
        iso: null,
        ambiguous: true,
      });

      const norm = normaliseInvoice(
        makeHardeningBaseExtracted({
          consistency_evidence: [
            {
              type: 'conflicting_totals',
              printed_values: ['USD 2,160.00', '2,500.00 EUR'],
              excerpts: ['Total: USD 2,160.00', 'Balance: 2,500.00 EUR'],
            },
            {
              type: 'written_vs_numeric_total',
              printed_values: ['USD100.50', 'Two thousand one hundred sixty dollars'],
              excerpts: ['USD100.50 vs Two thousand one hundred sixty dollars'],
            },
            {
              type: 'conflicting_totals',
              printed_values: ['XYZ 100.00', '200.00'],
              excerpts: ['Invalid XYZ currency token'],
            },
          ],
        }),
      );
      expect(norm.consistency_findings[0]?.verified).toBe(true);
      expect(norm.consistency_findings[1]?.verified).toBe(true);
      expect(norm.consistency_findings[2]?.verified).toBe(false);
    });
  });
});
