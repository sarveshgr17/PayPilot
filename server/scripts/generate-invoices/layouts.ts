import PDFDocument from 'pdfkit';
import { BUYER_ADDRESS, BUYER_NAME, type InvoiceSpec } from './scenarios.js';

const FIXED_PDF_DATE = new Date('2026-11-01T00:00:00.000Z');

export function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function collectPdfBytes(
  options: PDFKit.PDFDocumentOptions,
  draw: (doc: PDFKit.PDFDocument) => void,
): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      info: {
        Title: 'PayPilot Test Invoice',
        Author: 'PayPilot Test Pack Generator',
        CreationDate: FIXED_PDF_DATE,
        ModDate: FIXED_PDF_DATE,
      },
      ...options,
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolvePromise(Buffer.concat(chunks)));
    doc.on('error', rejectPromise);

    draw(doc);
    doc.end();
  });
}

/**
 * Layout A: Clean itemised table with separated tax and prominent header PO.
 */
function renderItemisedTaxSeparatedLayout(
  doc: PDFKit.PDFDocument,
  spec: InvoiceSpec,
): void {
  const left = 50;
  const right = 562;

  doc.font('Helvetica-Bold').fontSize(16).fillColor('#0f172a').text(spec.vendor_name_printed, left, 50);
  doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(spec.vendor_address_printed, left, 72);
  doc.text(`Tax ID: ${spec.vendor_tax_id_printed}`, left, 86);

  doc.font('Helvetica-Bold').fontSize(22).fillColor('#0f172a').text('INVOICE', 360, 48, {
    width: right - 360,
    align: 'right',
  });

  const metaTop = 80;
  doc.font('Helvetica').fontSize(9.5).fillColor('#334155');
  if (spec.invoice_number_printed) {
    doc.text(`Invoice Number: ${spec.invoice_number_printed}`, 330, metaTop, {
      width: right - 330,
      align: 'right',
    });
  }
  doc.text(`Invoice Date: ${spec.invoice_date_printed}`, 330, metaTop + 14, {
    width: right - 330,
    align: 'right',
  });
  doc.text(`Due Date: ${spec.due_date_printed}`, 330, metaTop + 28, {
    width: right - 330,
    align: 'right',
  });
  doc.text(`Currency: ${spec.currency_printed}`, 330, metaTop + 42, {
    width: right - 330,
    align: 'right',
  });
  if (spec.po_printed) {
    doc.font('Helvetica-Bold').text(`PO Number: ${spec.po_printed}`, 330, metaTop + 56, {
      width: right - 330,
      align: 'right',
    });
  }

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
  for (const line of spec.lines) {
    doc.text(line.description, left + 8, y, { width: 255 });
    doc.text(line.quantity !== null ? String(line.quantity) : '—', 315, y, {
      width: 55,
      align: 'right',
    });
    doc.text(
      line.unit_price_cents !== null ? formatMoney(line.unit_price_cents) : '—',
      380,
      y,
      { width: 80, align: 'right' },
    );
    doc.text(formatMoney(line.amount_cents), 470, y, { width: 84, align: 'right' });

    doc.strokeColor('#e2e8f0').lineWidth(0.75).moveTo(left, y + 18).lineTo(right, y + 18).stroke();
    y += 28;
  }

  y += 14;
  doc.font('Helvetica').fontSize(10).fillColor('#334155');
  doc.text('Subtotal:', 360, y, { width: 100, align: 'right' });
  doc.text(formatMoney(spec.subtotal_cents), 470, y, { width: 84, align: 'right' });

  y += 18;
  const taxLabel = `Tax (${String(spec.tax_rate_percent ?? 0)}%):`;
  doc.text(taxLabel, 360, y, { width: 100, align: 'right' });
  doc.text(formatMoney(spec.tax_cents ?? 0), 470, y, { width: 84, align: 'right' });

  y += 22;
  doc.strokeColor('#0f172a').lineWidth(1.25).moveTo(355, y - 4).lineTo(right, y - 4).stroke();
  doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#0f172a');
  doc.text(`Total (${spec.currency_printed}):`, 355, y + 2, { width: 105, align: 'right' });
  doc.text(formatMoney(spec.total_cents), 470, y + 2, { width: 84, align: 'right' });

  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor('#64748b')
    .text('Payment terms: Net 30 days. Remit in USD.', left, 725, {
      width: right - left,
      align: 'center',
    });
}

/**
 * Layout B: Bundled charges with tax embedded / not separately stated.
 */
function renderBundledEmbeddedTaxLayout(
  doc: PDFKit.PDFDocument,
  spec: InvoiceSpec,
): void {
  const left = 50;
  const right = 562;

  doc.rect(left, 45, right - left, 68).fill('#1e293b');
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#ffffff').text(spec.vendor_name_printed, left + 16, 58);
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#cbd5e1')
    .text(`${spec.vendor_address_printed}  |  Tax ID: ${spec.vendor_tax_id_printed}`, left + 16, 82);

  doc
    .font('Helvetica-Bold')
    .fontSize(14)
    .fillColor('#e2e8f0')
    .text('STATEMENT OF CHARGES', 340, 62, { width: right - 356, align: 'right' });

  const infoTop = 132;
  doc.rect(left, infoTop, 250, 74).strokeColor('#cbd5e1').lineWidth(1).stroke();
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text('BILLED TO', left + 10, infoTop + 8);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a').text(BUYER_NAME, left + 10, infoTop + 22);
  doc.font('Helvetica').fontSize(9).fillColor('#475569').text(BUYER_ADDRESS, left + 10, infoTop + 37, {
    width: 230,
  });

  doc.rect(312, infoTop, right - 312, 74).strokeColor('#cbd5e1').lineWidth(1).stroke();
  doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b');
  if (spec.invoice_number_printed) {
    doc.text(`Invoice #: ${spec.invoice_number_printed}`, 322, infoTop + 10);
  }
  doc.text(`Date: ${spec.invoice_date_printed}   Due: ${spec.due_date_printed}`, 322, infoTop + 26);
  doc.text(`Currency: ${spec.currency_printed}`, 322, infoTop + 42);
  if (spec.po_printed) {
    doc.font('Helvetica-Bold').text(`Authorized PO: ${spec.po_printed}`, 322, infoTop + 56);
  }

  const tableTop = 232;
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#1e293b');
  doc.text('Charge Description', left, tableTop);
  doc.text('Units', 310, tableTop, { width: 60, align: 'right' });
  doc.text('Unit Rate', 380, tableTop, { width: 80, align: 'right' });
  doc.text('Charge', 470, tableTop, { width: 92, align: 'right' });
  doc.strokeColor('#334155').lineWidth(1.25).moveTo(left, tableTop + 16).lineTo(right, tableTop + 16).stroke();

  let y = tableTop + 26;
  doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a');
  for (const line of spec.lines) {
    doc.text(line.description, left, y, { width: 255 });
    doc.text(line.quantity !== null ? String(line.quantity) : '—', 310, y, {
      width: 60,
      align: 'right',
    });
    doc.text(
      line.unit_price_cents !== null ? formatMoney(line.unit_price_cents) : '—',
      380,
      y,
      { width: 80, align: 'right' },
    );
    doc.text(formatMoney(line.amount_cents), 470, y, { width: 92, align: 'right' });
    y += 26;
  }

  y += 10;
  doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(left, y).lineTo(right, y).stroke();
  y += 14;

  doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(
    'Tax Notice: Applicable taxes included in line prices or tax-exempt (not separately stated).',
    left,
    y,
    { width: 295 },
  );

  doc.font('Helvetica').fontSize(10).fillColor('#334155');
  doc.text('Subtotal:', 360, y, { width: 100, align: 'right' });
  doc.text(formatMoney(spec.subtotal_cents), 470, y, { width: 92, align: 'right' });

  y += 22;
  doc.rect(355, y - 4, right - 355, 26).fill('#f1f5f9');
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a');
  doc.text(`Total (${spec.currency_printed}):`, 360, y + 3, { width: 100, align: 'right' });
  doc.text(formatMoney(spec.total_cents), 470, y + 3, { width: 92, align: 'right' });
}

/**
 * Layout C: Modern two-column layout with PO reference placed in the footer.
 */
function renderModernTwoColumnFooterPoLayout(
  doc: PDFKit.PDFDocument,
  spec: InvoiceSpec,
): void {
  const left = 50;
  const right = 562;

  // Top accent bar
  doc.rect(left, 44, right - left, 5).fill('#4f46e5');

  // Two-column header
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111827').text('TAX INVOICE', left, 64);
  if (spec.invoice_number_printed) {
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#4f46e5').text(
      `#${spec.invoice_number_printed}`,
      left,
      88,
    );
  }

  doc.font('Helvetica').fontSize(9.5).fillColor('#374151');
  doc.text(`Issued: ${spec.invoice_date_printed}`, 360, 66, { width: right - 360, align: 'right' });
  doc.text(`Due: ${spec.due_date_printed}`, 360, 81, { width: right - 360, align: 'right' });
  doc.text(`Currency: ${spec.currency_printed}`, 360, 96, { width: right - 360, align: 'right' });

  // Left column: Supplier card; Right column: Buyer card
  const cardTop = 128;
  doc.roundedRect(left, cardTop, 246, 86, 4).fillAndStroke('#f8fafc', '#e2e8f0');
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text('FROM SUPPLIER', left + 12, cardTop + 10);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a').text(spec.vendor_name_printed, left + 12, cardTop + 24, {
    width: 222,
  });
  doc.font('Helvetica').fontSize(8.8).fillColor('#475569').text(spec.vendor_address_printed, left + 12, cardTop + 42, {
    width: 222,
  });
  doc.text(`EIN / Tax ID: ${spec.vendor_tax_id_printed}`, left + 12, cardTop + 68);

  doc.roundedRect(316, cardTop, right - 316, 86, 4).fillAndStroke('#f8fafc', '#e2e8f0');
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text('REMIT / BILL TO', 328, cardTop + 10);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a').text(BUYER_NAME, 328, cardTop + 24, {
    width: 222,
  });
  doc.font('Helvetica').fontSize(8.8).fillColor('#475569').text(BUYER_ADDRESS, 328, cardTop + 42, {
    width: 222,
  });

  // Item table
  const tableTop = 242;
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#4f46e5');
  doc.text('ITEM', left, tableTop);
  doc.text('QTY', 320, tableTop, { width: 55, align: 'right' });
  doc.text('PRICE', 385, tableTop, { width: 80, align: 'right' });
  doc.text('LINE TOTAL', 472, tableTop, { width: 90, align: 'right' });
  doc.strokeColor('#c7d2fe').lineWidth(1).moveTo(left, tableTop + 15).lineTo(right, tableTop + 15).stroke();

  let y = tableTop + 24;
  spec.lines.forEach((line, idx) => {
    if (idx % 2 === 1) {
      doc.rect(left, y - 5, right - left, 24).fill('#f8fafc');
    }
    doc.font('Helvetica').fontSize(9.5).fillColor('#111827');
    doc.text(line.description, left + 4, y, { width: 260 });
    doc.text(line.quantity !== null ? String(line.quantity) : '—', 320, y, {
      width: 55,
      align: 'right',
    });
    doc.text(
      line.unit_price_cents !== null ? formatMoney(line.unit_price_cents) : '—',
      385,
      y,
      { width: 80, align: 'right' },
    );
    doc.text(formatMoney(line.amount_cents), 472, y, { width: 90, align: 'right' });
    y += 28;
  });

  // Two-column bottom summary
  const summaryTop = y + 20;
  doc.roundedRect(336, summaryTop, right - 336, 78, 4).fillAndStroke('#eef2ff', '#c7d2fe');
  doc.font('Helvetica').fontSize(9.5).fillColor('#334155');
  doc.text('Subtotal', 348, summaryTop + 12);
  doc.text(formatMoney(spec.subtotal_cents), 462, summaryTop + 12, { width: 88, align: 'right' });

  doc.text(`Tax (${String(spec.tax_rate_percent ?? 0)}%)`, 348, summaryTop + 30);
  doc.text(formatMoney(spec.tax_cents ?? 0), 462, summaryTop + 30, { width: 88, align: 'right' });

  doc.font('Helvetica-Bold').fontSize(11).fillColor('#1e1b4b');
  doc.text(`Amount Due (${spec.currency_printed})`, 348, summaryTop + 52);
  doc.text(formatMoney(spec.total_cents), 462, summaryTop + 52, { width: 88, align: 'right' });

  // Dedicated footer band with PO reference
  const footerTop = 700;
  doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(left, footerTop).lineTo(right, footerTop).stroke();
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a').text(
    spec.po_printed
      ? `Purchase Order Reference: ${spec.po_printed}`
      : 'Purchase Order Reference: None provided',
    left,
    footerTop + 12,
  );
  doc.font('Helvetica').fontSize(8.5).fillColor('#64748b').text(
    'Accounts Payable: ap@meridianops.example  |  Please quote Invoice # and PO Reference on remittance.',
    left,
    footerTop + 28,
  );
}

/**
 * Render one digital layout PDF deterministically to a Buffer.
 */
export function renderDigitalInvoicePdf(spec: InvoiceSpec): Promise<Buffer> {
  return collectPdfBytes({ margin: 50 }, (doc) => {
    switch (spec.layout) {
      case 'itemised_tax_separated':
        renderItemisedTaxSeparatedLayout(doc, spec);
        break;
      case 'bundled_embedded_tax':
        renderBundledEmbeddedTaxLayout(doc, spec);
        break;
      case 'modern_two_column_footer_po':
        renderModernTwoColumnFooterPoLayout(doc, spec);
        break;
      default:
        throw new Error(`Unsupported digital layout: ${spec.layout}`);
    }
  });
}

/**
 * Wrap a rasterized PNG image inside a single-page PDF with zero text objects.
 */
export function renderImageOnlyPdf(pngBuffer: Buffer): Promise<Buffer> {
  return collectPdfBytes({ margin: 0 }, (doc) => {
    doc.image(pngBuffer, 0, 0, { width: 612, height: 792 });
  });
}
