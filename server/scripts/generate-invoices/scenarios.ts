import {
  GroundTruthEntrySchema,
  ScenarioManifestEntrySchema,
  type Decision,
  type ExtractedInvoice,
  type GroundTruthEntry,
  type InvoiceLayoutId,
  type PurchaseOrder,
  type ScenarioManifestEntry,
  type Vendor,
} from '@paypilot/shared';
import {
  SEED_PURCHASE_ORDERS,
  SEED_VENDORS,
} from '../../src/db/seed-data.js';
import { verifyScenario8VendorSimilarity } from './similarity.js';

export interface PrintableLineItem {
  description: string;
  quantity: number | null;
  unit_price_cents: number | null;
  amount_cents: number;
}

export interface InvoiceSpec {
  scenario_id: string;
  title: string;
  description: string;
  file_name: string;
  layout: InvoiceLayoutId;
  vendor_id: string | null;
  vendor_name_printed: string;
  vendor_address_printed: string;
  vendor_tax_id_printed: string;
  po_id: string | null;
  po_printed: string | null;
  invoice_number_printed: string | null;
  invoice_date_printed: string;
  due_date_printed: string;
  currency_printed: string;
  lines: PrintableLineItem[];
  subtotal_cents: number;
  tax_cents: number | null;
  tax_rate_percent: number | null;
  total_cents: number;
  expected_decision: Decision;
  expected_reasons: string[];
}

function requireVendor(id: string): Vendor {
  const found = SEED_VENDORS.find((v) => v.id === id);
  if (!found) throw new Error(`Missing seeded vendor: ${id}`);
  return found;
}

function requirePo(id: string): PurchaseOrder {
  const found = SEED_PURCHASE_ORDERS.find((po) => po.id === id);
  if (!found) throw new Error(`Missing seeded PO: ${id}`);
  return found;
}

function formatEin(rawTaxId: string | null): string {
  if (!rawTaxId || rawTaxId.length !== 9) {
    throw new Error(`Expected 9-character normalized tax ID, received ${String(rawTaxId)}`);
  }
  return `${rawTaxId.slice(0, 2)}-${rawTaxId.slice(2)}`;
}

function poLinesToPrintable(po: PurchaseOrder): PrintableLineItem[] {
  return po.line_items.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unit_price_cents: Math.round(line.unit_price_e4 / 100),
    amount_cents: line.amount_cents,
  }));
}

const VENDOR_ADDRESSES: Record<string, string> = {
  'VND-001': '420 Industrial Pkwy, Suite 210, Chicago, IL 60607',
  'VND-002': '1850 Precision Way, Portland, OR 97209',
  'VND-003': '910 Commerce Dr, Charlotte, NC 28202',
  'VND-004': '100 Market St, Floor 12, San Francisco, CA 94105',
  'VND-005': '740 Harbor Blvd, Seattle, WA 98134',
  'VND-006': '315 Redwood Ave, Austin, TX 78701',
  'VND-007-FAKE': '880 Silicon Valley Blvd, San Jose, CA 95110',
};

export const BUYER_NAME = 'Meridian Ops Inc.';
export const BUYER_ADDRESS = '500 Meridian Center, Suite 900, New York, NY 10018';

export const SCENARIO_8_FAKE_VENDOR_NAME = 'Horison Semicon Supply Inc';
export const SCENARIO_8_DUMMY_TAX_ID = '51-8299999';

/**
 * Build all 10 canonical test-pack invoice specs directly from Phase 1 seed records.
 */
export function buildTestPackSpecs(): InvoiceSpec[] {
  const v1 = requireVendor('VND-001');
  const po1 = requirePo('PO-2026-1001');

  const v2 = requireVendor('VND-002');
  const po2 = requirePo('PO-2026-1002');

  const v3 = requireVendor('VND-003');
  const po3 = requirePo('PO-2026-1003');

  const v4 = requireVendor('VND-004');
  const po4 = requirePo('PO-2026-1004');

  const v5 = requireVendor('VND-005');
  const po6 = requirePo('PO-2026-1006'); // Scenario 7 (Vendor E / PO-2026-1006)

  const v6 = requireVendor('VND-006');
  const po5 = requirePo('PO-2026-1005'); // Scenario 6 (Vendor F / PO-2026-1005)

  const po7 = requirePo('PO-2026-1007'); // Scenario 8 (Vendor G / PO-2026-1007)

  // Verify Scenario 8 lookalike similarity before building the pack.
  verifyScenario8VendorSimilarity(SCENARIO_8_FAKE_VENDOR_NAME, 'VND-007');

  // Scenario 2: +1.5% Shipping & Handling ($30.00 on $2,000.00 PO)
  const scenario2ShippingCents = Math.round((po2.total_cents * 150) / 10_000);
  const scenario2TotalCents = po2.total_cents + scenario2ShippingCents;

  // Scenario 3: unit prices +6% above PO
  const scenario3Lines: PrintableLineItem[] = po3.line_items.map((line) => {
    const baseUnitCents = Math.round(line.unit_price_e4 / 100);
    const bumpedUnitCents = Math.round((baseUnitCents * 10_600) / 10_000);
    return {
      description: line.description,
      quantity: line.quantity,
      unit_price_cents: bumpedUnitCents,
      amount_cents: line.quantity * bumpedUnitCents,
    };
  });
  const scenario3TotalCents = scenario3Lines.reduce((sum, l) => sum + l.amount_cents, 0);

  // Scenarios 4a, 4b, 4c: 40, 35, 30 units at $100.00 against PO-2026-1004 (100 units, $10,000)
  const po4Line = po4.line_items[0];
  if (!po4Line) throw new Error('PO-2026-1004 missing line item');
  const po4UnitCents = Math.round(po4Line.unit_price_e4 / 100);

  const specs: InvoiceSpec[] = [
    {
      scenario_id: '1',
      title: 'Happy path',
      description:
        'Explicit single PO, exact vendor and tax ID match, exact itemized amounts, separated 8% tax, USD printed.',
      file_name: 'scenario-1.pdf',
      layout: 'itemised_tax_separated',
      vendor_id: v1.id,
      vendor_name_printed: v1.name,
      vendor_address_printed: VENDOR_ADDRESSES[v1.id] ?? '',
      vendor_tax_id_printed: formatEin(v1.tax_id),
      po_id: po1.id,
      po_printed: po1.id,
      invoice_number_printed: 'NS-2026-1001',
      invoice_date_printed: '2026-10-15',
      due_date_printed: '2026-11-14',
      currency_printed: po1.currency,
      lines: poLinesToPrintable(po1),
      subtotal_cents: po1.subtotal_cents,
      tax_cents: po1.tax_cents,
      tax_rate_percent: 8,
      total_cents: po1.total_cents,
      expected_decision: 'Approve',
      expected_reasons: [],
    },
    {
      scenario_id: '2',
      title: 'Near tolerance + shipping',
      description:
        'Matches PO line item and adds a Shipping & Handling extra-charge line (+1.5%, total $2,030 vs $2,000 PO, inside 2% tolerance cap) with embedded/unseparated tax.',
      file_name: 'scenario-2.pdf',
      layout: 'bundled_embedded_tax',
      vendor_id: v2.id,
      vendor_name_printed: v2.name,
      vendor_address_printed: VENDOR_ADDRESSES[v2.id] ?? '',
      vendor_tax_id_printed: formatEin(v2.tax_id),
      po_id: po2.id,
      po_printed: po2.id,
      invoice_number_printed: 'CPC-2026-204',
      invoice_date_printed: '2026-10-18',
      due_date_printed: '2026-11-17',
      currency_printed: po2.currency,
      lines: [
        ...poLinesToPrintable(po2),
        {
          description: 'Shipping & Handling',
          quantity: null,
          unit_price_cents: null,
          amount_cents: scenario2ShippingCents,
        },
      ],
      subtotal_cents: scenario2TotalCents,
      tax_cents: null,
      tax_rate_percent: null,
      total_cents: scenario2TotalCents,
      expected_decision: 'Approve',
      expected_reasons: [
        'amount_vs_po_tolerance_warn',
        'cumulative_billing_tolerance_warn',
      ],
    },
    {
      scenario_id: '3',
      title: 'Outside tolerance',
      description:
        'Quantities match PO-2026-1003, but unit prices are +6% above PO ($3,180 vs $3,000, exceeding the 2% cap).',
      file_name: 'scenario-3.pdf',
      layout: 'itemised_tax_separated',
      vendor_id: v3.id,
      vendor_name_printed: v3.name,
      vendor_address_printed: VENDOR_ADDRESSES[v3.id] ?? '',
      vendor_tax_id_printed: formatEin(v3.tax_id),
      po_id: po3.id,
      po_printed: po3.id,
      invoice_number_printed: 'BRP-2026-309',
      invoice_date_printed: '2026-10-22',
      due_date_printed: '2026-11-21',
      currency_printed: po3.currency,
      lines: scenario3Lines,
      subtotal_cents: scenario3TotalCents,
      tax_cents: po3.tax_cents,
      tax_rate_percent: 0,
      total_cents: scenario3TotalCents,
      expected_decision: 'Flag for review',
      expected_reasons: [
        'amount_vs_po_exceeded',
        'cumulative_billing_exceeded',
        'line_items_vs_po_unit_price_exceeded',
      ],
    },
    {
      scenario_id: '4a',
      title: 'Split PO, invoice 1',
      description:
        'First partial invoice against PO-2026-1004 billing 40 of 100 units ($4,000 of $10,000 PO).',
      file_name: 'scenario-4a.pdf',
      layout: 'bundled_embedded_tax',
      vendor_id: v4.id,
      vendor_name_printed: v4.name,
      vendor_address_printed: VENDOR_ADDRESSES[v4.id] ?? '',
      vendor_tax_id_printed: formatEin(v4.tax_id),
      po_id: po4.id,
      po_printed: po4.id,
      invoice_number_printed: 'SCI-2026-401',
      invoice_date_printed: '2026-10-25',
      due_date_printed: '2026-11-24',
      currency_printed: po4.currency,
      lines: [
        {
          description: po4Line.description,
          quantity: 40,
          unit_price_cents: po4UnitCents,
          amount_cents: 40 * po4UnitCents,
        },
      ],
      subtotal_cents: 40 * po4UnitCents,
      tax_cents: null,
      tax_rate_percent: null,
      total_cents: 40 * po4UnitCents,
      expected_decision: 'Approve',
      expected_reasons: [],
    },
    {
      scenario_id: '4b',
      title: 'Split PO, invoice 2',
      description:
        'Second partial invoice against PO-2026-1004 billing 35 units ($3,500; cumulative $7,500 / 75 units).',
      file_name: 'scenario-4b.pdf',
      layout: 'itemised_tax_separated',
      vendor_id: v4.id,
      vendor_name_printed: v4.name,
      vendor_address_printed: VENDOR_ADDRESSES[v4.id] ?? '',
      vendor_tax_id_printed: formatEin(v4.tax_id),
      po_id: po4.id,
      po_printed: po4.id,
      invoice_number_printed: 'SCI-2026-402',
      invoice_date_printed: '2026-11-02',
      due_date_printed: '2026-12-02',
      currency_printed: po4.currency,
      lines: [
        {
          description: po4Line.description,
          quantity: 35,
          unit_price_cents: po4UnitCents,
          amount_cents: 35 * po4UnitCents,
        },
      ],
      subtotal_cents: 35 * po4UnitCents,
      tax_cents: 0,
      tax_rate_percent: 0,
      total_cents: 35 * po4UnitCents,
      expected_decision: 'Approve',
      expected_reasons: [],
    },
    {
      scenario_id: '4c',
      title: 'Split PO, invoice 3',
      description:
        'Third invoice against PO-2026-1004 billing 30 units ($3,000); cumulative $10,500 exceeds $10,200 cap and 105 units exceeds 25 remaining.',
      file_name: 'scenario-4c.pdf',
      layout: 'modern_two_column_footer_po',
      vendor_id: v4.id,
      vendor_name_printed: v4.name,
      vendor_address_printed: VENDOR_ADDRESSES[v4.id] ?? '',
      vendor_tax_id_printed: formatEin(v4.tax_id),
      po_id: po4.id,
      po_printed: po4.id,
      invoice_number_printed: 'SCI-2026-403',
      invoice_date_printed: '2026-11-10',
      due_date_printed: '2026-12-10',
      currency_printed: po4.currency,
      lines: [
        {
          description: po4Line.description,
          quantity: 30,
          unit_price_cents: po4UnitCents,
          amount_cents: 30 * po4UnitCents,
        },
      ],
      subtotal_cents: 30 * po4UnitCents,
      tax_cents: 0,
      tax_rate_percent: 0,
      total_cents: 30 * po4UnitCents,
      expected_decision: 'Flag for review',
      expected_reasons: [
        'cumulative_billing_exceeded',
        'line_items_vs_po_quantity_exceeded',
      ],
    },
    {
      scenario_id: '5',
      title: 'Duplicate resubmission',
      description:
        'Same vendor (VND-001), PO (PO-2026-1001), invoice number (NS-2026-1001), and total ($2,160.00) as Scenario 1, rendered in a different layout with distinct bytes.',
      file_name: 'scenario-5.pdf',
      layout: 'modern_two_column_footer_po',
      vendor_id: v1.id,
      vendor_name_printed: v1.name,
      vendor_address_printed: VENDOR_ADDRESSES[v1.id] ?? '',
      vendor_tax_id_printed: formatEin(v1.tax_id),
      po_id: po1.id,
      po_printed: po1.id,
      invoice_number_printed: 'NS-2026-1001',
      invoice_date_printed: '2026-10-15',
      due_date_printed: '2026-11-14',
      currency_printed: po1.currency,
      lines: poLinesToPrintable(po1),
      subtotal_cents: po1.subtotal_cents,
      tax_cents: po1.tax_cents,
      tax_rate_percent: 8,
      total_cents: po1.total_cents,
      expected_decision: 'Reject',
      expected_reasons: ['duplicate_exact'],
    },
    {
      scenario_id: '6',
      title: 'Scanned, missing invoice number',
      description:
        'Image-only PDF (1.8 deg rotation + scanner noise, zero selectable text) for Vendor F / PO-2026-1005 with invoice number omitted.',
      file_name: 'scenario-6.pdf',
      layout: 'scanned_image_only',
      vendor_id: v6.id,
      vendor_name_printed: v6.name,
      vendor_address_printed: VENDOR_ADDRESSES[v6.id] ?? '',
      vendor_tax_id_printed: formatEin(v6.tax_id),
      po_id: po5.id,
      po_printed: po5.id,
      invoice_number_printed: null,
      invoice_date_printed: '2026-11-12',
      due_date_printed: '2026-12-12',
      currency_printed: po5.currency,
      lines: poLinesToPrintable(po5),
      subtotal_cents: po5.subtotal_cents,
      tax_cents: po5.tax_cents,
      tax_rate_percent: 0,
      total_cents: po5.total_cents,
      expected_decision: 'Request info',
      expected_reasons: ['required_fields_missing'],
    },
    {
      scenario_id: '7',
      title: 'Missing PO reference',
      description:
        'Complete invoice from Vendor E (Harborview Logistics Services Co), but no PO reference is printed on the document.',
      file_name: 'scenario-7.pdf',
      layout: 'bundled_embedded_tax',
      vendor_id: v5.id,
      vendor_name_printed: v5.name,
      vendor_address_printed: VENDOR_ADDRESSES[v5.id] ?? '',
      vendor_tax_id_printed: formatEin(v5.tax_id),
      po_id: po6.id,
      po_printed: null,
      invoice_number_printed: 'HLS-2026-701',
      invoice_date_printed: '2026-11-16',
      due_date_printed: '2026-12-16',
      currency_printed: po6.currency,
      lines: poLinesToPrintable(po6),
      subtotal_cents: po6.subtotal_cents,
      tax_cents: null,
      tax_rate_percent: null,
      total_cents: po6.total_cents,
      expected_decision: 'Request info',
      expected_reasons: ['required_fields_missing', 'po_missing'],
    },
    {
      scenario_id: '8',
      title: 'Lookalike vendor',
      description:
        'All 7 required fields present against PO-2026-1007, but vendor name impersonates Vendor G (Horizon Semiconductor Supply Inc) with similarity 0.750 in [0.65, 0.80].',
      file_name: 'scenario-8.pdf',
      layout: 'itemised_tax_separated',
      vendor_id: null,
      vendor_name_printed: SCENARIO_8_FAKE_VENDOR_NAME,
      vendor_address_printed: VENDOR_ADDRESSES['VND-007-FAKE'] ?? '',
      vendor_tax_id_printed: SCENARIO_8_DUMMY_TAX_ID,
      po_id: po7.id,
      po_printed: po7.id,
      invoice_number_printed: 'HSP-2026-801',
      invoice_date_printed: '2026-11-20',
      due_date_printed: '2026-12-20',
      currency_printed: po7.currency,
      lines: poLinesToPrintable(po7),
      subtotal_cents: po7.subtotal_cents,
      tax_cents: po7.tax_cents,
      tax_rate_percent: 0,
      total_cents: po7.total_cents,
      expected_decision: 'Flag for review',
      expected_reasons: ['vendor_lookalike'],
    },
  ];

  return specs;
}

function toDollars(cents: number): number {
  return cents / 100;
}

export function toGroundTruthEntry(spec: InvoiceSpec): GroundTruthEntry {
  const expectedExtracted: ExtractedInvoice = {
    vendor_name: { value: spec.vendor_name_printed, found: true, confidence: 1 },
    vendor_address: { value: spec.vendor_address_printed, found: true, confidence: 1 },
    vendor_tax_id: { value: spec.vendor_tax_id_printed, found: true, confidence: 1 },
    invoice_number:
      spec.invoice_number_printed !== null
        ? { value: spec.invoice_number_printed, found: true, confidence: 1 }
        : { value: null, found: false, confidence: 0 },
    invoice_date: { value: spec.invoice_date_printed, found: true, confidence: 1 },
    due_date: { value: spec.due_date_printed, found: true, confidence: 1 },
    currency: { value: spec.currency_printed, found: true, confidence: 1 },
    subtotal: { value: toDollars(spec.subtotal_cents), found: true, confidence: 1 },
    tax_amount:
      spec.tax_cents !== null
        ? { value: toDollars(spec.tax_cents), found: true, confidence: 1 }
        : { value: null, found: false, confidence: 0 },
    tax_rate:
      spec.tax_rate_percent !== null
        ? { value: spec.tax_rate_percent, found: true, confidence: 1 }
        : { value: null, found: false, confidence: 0 },
    total: { value: toDollars(spec.total_cents), found: true, confidence: 1 },
    po_references: spec.po_printed !== null ? [spec.po_printed] : [],
    line_items: spec.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unit_price: line.unit_price_cents !== null ? toDollars(line.unit_price_cents) : null,
      amount: toDollars(line.amount_cents),
    })),
    consistency_evidence: [],
  };

  return GroundTruthEntrySchema.parse({
    scenario_id: spec.scenario_id,
    file_name: spec.file_name,
    vendor_id: spec.vendor_id,
    po_id: spec.po_id,
    expected_extracted: expectedExtracted,
    expected_decision: spec.expected_decision,
    expected_reasons: spec.expected_reasons,
  });
}

export function toScenarioManifestEntry(spec: InvoiceSpec): ScenarioManifestEntry {
  return ScenarioManifestEntrySchema.parse({
    scenario_id: spec.scenario_id,
    title: spec.title,
    file_name: spec.file_name,
    layout: spec.layout,
    vendor_id: spec.vendor_id,
    vendor_name_printed: spec.vendor_name_printed,
    po_id: spec.po_id,
    po_printed: spec.po_printed,
    invoice_number_printed: spec.invoice_number_printed,
    invoice_date_printed: spec.invoice_date_printed,
    currency_printed: spec.currency_printed,
    total_dollars: toDollars(spec.total_cents),
    total_cents: spec.total_cents,
    expected_decision: spec.expected_decision,
    expected_reasons: spec.expected_reasons,
    description: spec.description,
  });
}
