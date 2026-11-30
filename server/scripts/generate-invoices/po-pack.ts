import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import {
  V11GroundTruthSchema,
  type ExtractedInvoice,
  type ExtractedPurchaseOrder,
  type V11GroundTruth,
} from '@paypilot/shared';
import { REPO_ROOT } from '../../src/config/env.js';
import { BUYER_ADDRESS, BUYER_NAME } from './scenarios.js';

export const DEFAULT_V11_TEST_DIR = path.join(
  REPO_ROOT,
  'server',
  'test-invoices',
  'v1_1',
);

const FIXED_PDF_DATE = new Date('2026-11-01T00:00:00.000Z');

export interface GeneratedV11Artifact {
  file_name: string;
  sha256: string;
  bytes: number;
}

export interface GenerateV11PackResult {
  outputDir: string;
  files: GeneratedV11Artifact[];
  groundTruth: V11GroundTruth;
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function collectPdfBytes(
  title: string,
  draw: (doc: PDFKit.PDFDocument) => void,
): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      info: {
        Title: title,
        Author: 'PayPilot V1.1 Test Pack Generator',
        CreationDate: FIXED_PDF_DATE,
        ModDate: FIXED_PDF_DATE,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolvePromise(Buffer.concat(chunks)));
    doc.on('error', rejectPromise);

    draw(doc);
    doc.end();
  });
}

interface PoDocSpec {
  po_reference: string;
  vendor_name: string;
  vendor_address: string;
  vendor_tax_id: string | null;
  order_date: string | null;
  valid_from: string | null;
  valid_until: string | null;
  currency: string;
  lines: Array<{
    description: string;
    quantity: number;
    unit_price_cents: number;
    amount_cents: number;
  }>;
  subtotal_cents: number;
  tax_cents: number | null;
  total_cents: number;
}

function renderPurchaseOrderPdf(spec: PoDocSpec): Promise<Buffer> {
  return collectPdfBytes(`Purchase Order ${spec.po_reference}`, (doc) => {
    const left = 50;
    const right = 562;

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a').text(BUYER_NAME, left, 50);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(BUYER_ADDRESS, left, 70);

    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0f172a').text('PURCHASE ORDER', 320, 48, {
      width: right - 320,
      align: 'right',
    });

    doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text(`PO Number: ${spec.po_reference}`, 320, 78, {
      width: right - 320,
      align: 'right',
    });

    doc.font('Helvetica').fontSize(9.5).fillColor('#334155');
    let metaY = 94;
    if (spec.order_date) {
      doc.text(`Order Date: ${spec.order_date}`, 320, metaY, {
        width: right - 320,
        align: 'right',
      });
      metaY += 14;
    }
    if (spec.valid_from) {
      doc.text(`Valid From: ${spec.valid_from}`, 320, metaY, {
        width: right - 320,
        align: 'right',
      });
      metaY += 14;
    }
    if (spec.valid_until) {
      doc.text(`Valid Until: ${spec.valid_until}`, 320, metaY, {
        width: right - 320,
        align: 'right',
      });
      metaY += 14;
    }
    doc.text(`Currency: ${spec.currency}`, 320, metaY, {
      width: right - 320,
      align: 'right',
    });

    doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(left, 162).lineTo(right, 162).stroke();

    doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('SUPPLIER', left, 178);
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(spec.vendor_name, left, 193);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(spec.vendor_address, left, 209);
    if (spec.vendor_tax_id) {
      doc.text(`Tax ID: ${spec.vendor_tax_id}`, left, 223);
    }

    const tableTop = 258;
    doc.rect(left, tableTop, right - left, 24).fill('#f1f5f9');
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a');
    doc.text('Description', left + 8, tableTop + 7, { width: 250 });
    doc.text('Qty', 315, tableTop + 7, { width: 55, align: 'right' });
    doc.text('Unit Price', 380, tableTop + 7, { width: 80, align: 'right' });
    doc.text('Amount', 470, tableTop + 7, { width: 84, align: 'right' });

    let y = tableTop + 34;
    doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b');
    for (const line of spec.lines) {
      doc.text(line.description, left + 8, y, { width: 250 });
      doc.text(String(line.quantity), 315, y, { width: 55, align: 'right' });
      doc.text(formatMoney(line.unit_price_cents), 380, y, { width: 80, align: 'right' });
      doc.text(formatMoney(line.amount_cents), 470, y, { width: 84, align: 'right' });
      y += 22;
      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(left, y - 5).lineTo(right, y - 5).stroke();
    }

    y += 14;
    doc.font('Helvetica').fontSize(10).fillColor('#334155');
    doc.text('Subtotal:', 370, y, { width: 90, align: 'right' });
    doc.text(formatMoney(spec.subtotal_cents), 470, y, { width: 84, align: 'right' });

    if (spec.tax_cents !== null) {
      y += 18;
      doc.text('Tax:', 370, y, { width: 90, align: 'right' });
      doc.text(formatMoney(spec.tax_cents), 470, y, { width: 84, align: 'right' });
    }

    y += 22;
    doc.strokeColor('#0f172a').lineWidth(1).moveTo(370, y - 4).lineTo(right, y - 4).stroke();
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a');
    doc.text('Total:', 370, y + 2, { width: 90, align: 'right' });
    doc.text(formatMoney(spec.total_cents), 470, y + 2, { width: 84, align: 'right' });
  });
}

function renderMatchingInvoicePdf(params: {
  po: PoDocSpec;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
}): Promise<Buffer> {
  const { po } = params;
  return collectPdfBytes(`Invoice ${params.invoiceNumber}`, (doc) => {
    const left = 50;
    const right = 562;

    doc.font('Helvetica-Bold').fontSize(16).fillColor('#0f172a').text(po.vendor_name, left, 50);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(po.vendor_address, left, 72);
    if (po.vendor_tax_id) {
      doc.text(`Tax ID: ${po.vendor_tax_id}`, left, 86);
    }

    doc.font('Helvetica-Bold').fontSize(22).fillColor('#0f172a').text('INVOICE', 360, 48, {
      width: right - 360,
      align: 'right',
    });

    const metaTop = 80;
    doc.font('Helvetica').fontSize(9.5).fillColor('#334155');
    doc.text(`Invoice Number: ${params.invoiceNumber}`, 330, metaTop, {
      width: right - 330,
      align: 'right',
    });
    doc.text(`Invoice Date: ${params.invoiceDate}`, 330, metaTop + 14, {
      width: right - 330,
      align: 'right',
    });
    doc.text(`Due Date: ${params.dueDate}`, 330, metaTop + 28, {
      width: right - 330,
      align: 'right',
    });
    doc.text(`Currency: ${po.currency}`, 330, metaTop + 42, {
      width: right - 330,
      align: 'right',
    });
    doc.font('Helvetica-Bold').text(`PO Number: ${po.po_reference}`, 330, metaTop + 56, {
      width: right - 330,
      align: 'right',
    });

    doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(left, 158).lineTo(right, 158).stroke();

    doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('BILL TO', left, 174);
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(BUYER_NAME, left, 189);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(BUYER_ADDRESS, left, 204);

    const tableTop = 248;
    doc.rect(left, tableTop, right - left, 24).fill('#f1f5f9');
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a');
    doc.text('Description', left + 8, tableTop + 7, { width: 250 });
    doc.text('Qty', 315, tableTop + 7, { width: 55, align: 'right' });
    doc.text('Unit Price', 380, tableTop + 7, { width: 80, align: 'right' });
    doc.text('Amount', 470, tableTop + 7, { width: 84, align: 'right' });

    let y = tableTop + 34;
    doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b');
    for (const line of po.lines) {
      doc.text(line.description, left + 8, y, { width: 250 });
      doc.text(String(line.quantity), 315, y, { width: 55, align: 'right' });
      doc.text(formatMoney(line.unit_price_cents), 380, y, { width: 80, align: 'right' });
      doc.text(formatMoney(line.amount_cents), 470, y, { width: 84, align: 'right' });
      y += 22;
      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(left, y - 5).lineTo(right, y - 5).stroke();
    }

    y += 14;
    doc.font('Helvetica').fontSize(10).fillColor('#334155');
    doc.text('Subtotal:', 370, y, { width: 90, align: 'right' });
    doc.text(formatMoney(po.subtotal_cents), 470, y, { width: 84, align: 'right' });
    y += 18;
    doc.text('Tax (8.0%):', 370, y, { width: 90, align: 'right' });
    doc.text(formatMoney(po.tax_cents ?? 0), 470, y, { width: 84, align: 'right' });
    y += 22;
    doc.strokeColor('#0f172a').lineWidth(1).moveTo(370, y - 4).lineTo(right, y - 4).stroke();
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a');
    doc.text('Total Due:', 370, y + 2, { width: 90, align: 'right' });
    doc.text(formatMoney(po.total_cents), 470, y + 2, { width: 84, align: 'right' });
  });
}

export const V11_CLEAN_PO_SPEC: PoDocSpec = {
  po_reference: 'PO-2026-3501',
  vendor_name: 'Kestrel Robotics Manufacturing Inc',
  vendor_address: '480 Foundry Way, Suite 300, Pittsburgh, PA 15213',
  vendor_tax_id: '84-2910475',
  order_date: null,
  valid_from: '2026-06-01',
  valid_until: '2027-12-31',
  currency: 'USD',
  lines: [
    {
      description: 'Autonomous Pallet Scanner Unit',
      quantity: 4,
      unit_price_cents: 125_000,
      amount_cents: 500_000,
    },
    {
      description: 'Industrial LiDAR Calibration Kit',
      quantity: 5,
      unit_price_cents: 32_000,
      amount_cents: 160_000,
    },
  ],
  subtotal_cents: 660_000,
  tax_cents: 52_800,
  total_cents: 712_800,
};

export const V11_INCOMPLETE_PO_SPEC: PoDocSpec = {
  po_reference: 'PO-2026-3502',
  vendor_name: 'Boreal Thermal Systems Ltd',
  vendor_address: '920 Cryo Commerce Blvd, Minneapolis, MN 55401',
  vendor_tax_id: '73-6104829',
  order_date: '04/05/2026',
  valid_from: null,
  valid_until: null,
  currency: 'USD',
  lines: [
    {
      description: 'Cryogenic Chiller Manifold',
      quantity: 2,
      unit_price_cents: 120_000,
      amount_cents: 240_000,
    },
  ],
  subtotal_cents: 240_000,
  tax_cents: null,
  total_cents: 240_000,
};

function buildCleanPoGroundTruth(): ExtractedPurchaseOrder {
  return {
    document_type: 'purchase_order',
    po_reference: { value: V11_CLEAN_PO_SPEC.po_reference, found: true, confidence: 0.99 },
    supplier_name: { value: V11_CLEAN_PO_SPEC.vendor_name, found: true, confidence: 0.99 },
    currency: { value: V11_CLEAN_PO_SPEC.currency, found: true, confidence: 0.99 },
    valid_from: { value: V11_CLEAN_PO_SPEC.valid_from, found: true, confidence: 0.99 },
    valid_until: { value: V11_CLEAN_PO_SPEC.valid_until, found: true, confidence: 0.99 },
    subtotal: { value: formatMoney(V11_CLEAN_PO_SPEC.subtotal_cents), found: true, confidence: 0.99 },
    tax_amount: { value: formatMoney(V11_CLEAN_PO_SPEC.tax_cents ?? 0), found: true, confidence: 0.99 },
    total: { value: formatMoney(V11_CLEAN_PO_SPEC.total_cents), found: true, confidence: 0.99 },
    line_items: V11_CLEAN_PO_SPEC.lines.map((line) => ({
      description: line.description,
      quantity: String(line.quantity),
      unit_price: formatMoney(line.unit_price_cents),
      amount: formatMoney(line.amount_cents),
    })),
  };
}

function buildIncompletePoGroundTruth(): ExtractedPurchaseOrder {
  return {
    document_type: 'purchase_order',
    po_reference: { value: V11_INCOMPLETE_PO_SPEC.po_reference, found: true, confidence: 0.99 },
    supplier_name: { value: V11_INCOMPLETE_PO_SPEC.vendor_name, found: true, confidence: 0.99 },
    currency: { value: V11_INCOMPLETE_PO_SPEC.currency, found: true, confidence: 0.99 },
    valid_from: { value: null, found: false, confidence: 0 },
    valid_until: { value: null, found: false, confidence: 0 },
    subtotal: {
      value: formatMoney(V11_INCOMPLETE_PO_SPEC.subtotal_cents),
      found: true,
      confidence: 0.99,
    },
    tax_amount: { value: null, found: false, confidence: 0 },
    total: {
      value: formatMoney(V11_INCOMPLETE_PO_SPEC.total_cents),
      found: true,
      confidence: 0.99,
    },
    line_items: V11_INCOMPLETE_PO_SPEC.lines.map((line) => ({
      description: line.description,
      quantity: String(line.quantity),
      unit_price: formatMoney(line.unit_price_cents),
      amount: formatMoney(line.amount_cents),
    })),
  };
}

function buildInvoiceGroundTruth(): ExtractedInvoice {
  return {
    vendor_name: { value: V11_CLEAN_PO_SPEC.vendor_name, found: true, confidence: 0.99 },
    vendor_address: { value: V11_CLEAN_PO_SPEC.vendor_address, found: true, confidence: 0.98 },
    vendor_tax_id: { value: V11_CLEAN_PO_SPEC.vendor_tax_id ?? null, found: true, confidence: 0.99 },
    invoice_number: { value: 'INV-KR-9001', found: true, confidence: 0.99 },
    invoice_date: { value: '2026-11-18', found: true, confidence: 0.99 },
    due_date: { value: '2026-12-18', found: true, confidence: 0.99 },
    currency: { value: 'USD', found: true, confidence: 0.99 },
    subtotal: { value: V11_CLEAN_PO_SPEC.subtotal_cents / 100, found: true, confidence: 0.99 },
    tax_amount: { value: (V11_CLEAN_PO_SPEC.tax_cents ?? 0) / 100, found: true, confidence: 0.99 },
    tax_rate: { value: 8, found: true, confidence: 0.99 },
    total: { value: V11_CLEAN_PO_SPEC.total_cents / 100, found: true, confidence: 0.99 },
    po_references: [V11_CLEAN_PO_SPEC.po_reference],
    line_items: V11_CLEAN_PO_SPEC.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unit_price: line.unit_price_cents / 100,
      amount: line.amount_cents / 100,
    })),
    consistency_evidence: [],
  };
}

/**
 * Generate isolated V1.1 synthetic PO PDFs, matching invoice PDF, and v1_1_ground_truth.json
 * strictly inside `server/test-invoices/v1_1/` without touching any V1 artifact.
 */
export async function generateV11TestPack(
  outputDir: string = DEFAULT_V11_TEST_DIR,
): Promise<GenerateV11PackResult> {
  mkdirSync(outputDir, { recursive: true });

  const poCleanBuffer = await renderPurchaseOrderPdf(V11_CLEAN_PO_SPEC);
  const poIncompleteBuffer = await renderPurchaseOrderPdf(V11_INCOMPLETE_PO_SPEC);
  const invoiceBuffer = await renderMatchingInvoicePdf({
    po: V11_CLEAN_PO_SPEC,
    invoiceNumber: 'INV-KR-9001',
    invoiceDate: '2026-11-18',
    dueDate: '2026-12-18',
  });

  const groundTruth = V11GroundTruthSchema.parse({
    vendor_setup: {
      name: V11_CLEAN_PO_SPEC.vendor_name,
      aliases: ['Kestrel Robotics'],
      tax_id: '842910475',
      status: 'approved',
    },
    po_clean: {
      file_name: 'po-clean.pdf',
      expected_extracted: buildCleanPoGroundTruth(),
    },
    po_incomplete: {
      file_name: 'po-incomplete.pdf',
      expected_extracted: buildIncompletePoGroundTruth(),
    },
    invoice: {
      file_name: 'invoice-for-new-po.pdf',
      expected_extracted: buildInvoiceGroundTruth(),
      expected_decision: 'Approve',
      expected_reasons: [],
    },
  });

  const groundTruthJson = `${JSON.stringify(groundTruth, null, 2)}\n`;

  const targets: Array<{ file_name: string; content: Buffer | string }> = [
    { file_name: 'po-clean.pdf', content: poCleanBuffer },
    { file_name: 'po-incomplete.pdf', content: poIncompleteBuffer },
    { file_name: 'invoice-for-new-po.pdf', content: invoiceBuffer },
    { file_name: 'v1_1_ground_truth.json', content: groundTruthJson },
  ];

  const files: GeneratedV11Artifact[] = [];
  for (const target of targets) {
    const targetPath = path.join(outputDir, target.file_name);
    if (typeof target.content === 'string') {
      writeFileSync(targetPath, target.content, 'utf8');
    } else {
      writeFileSync(targetPath, target.content);
    }
    const byteLen =
      typeof target.content === 'string'
        ? Buffer.byteLength(target.content, 'utf8')
        : target.content.byteLength;
    files.push({
      file_name: target.file_name,
      sha256: sha256Hex(target.content),
      bytes: byteLen,
    });
  }

  return { outputDir, files, groundTruth };
}
