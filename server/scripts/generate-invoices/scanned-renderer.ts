import { createCanvas } from '@napi-rs/canvas';
import { BUYER_ADDRESS, BUYER_NAME, type InvoiceSpec } from './scenarios.js';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Render Scenario 6 as a genuinely rasterized, slightly rotated, noisy
 * image-only PNG using system generic font families (no hardcoded paths).
 */
export function renderScannedInvoicePng(spec: InvoiceSpec): Buffer {
  const width = 1224;
  const height = 1584;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const rand = mulberry32(0x5eede606);

  // Off-white warm paper background
  ctx.fillStyle = '#f6f4ec';
  ctx.fillRect(0, 0, width, height);

  // Subtle paper shading border
  ctx.strokeStyle = '#dfd9c8';
  ctx.lineWidth = 18;
  ctx.strokeRect(9, 9, width - 18, height - 18);

  // Slight page skew (+1.8 degrees) around page center
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((1.8 * Math.PI) / 180);
  ctx.translate(-width / 2, -height / 2);

  // Vendor heading
  ctx.fillStyle = '#1b1d21';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText(spec.vendor_name_printed, 90, 130);

  ctx.font = '20px sans-serif';
  ctx.fillStyle = '#3c4048';
  ctx.fillText(spec.vendor_address_printed, 90, 168);
  ctx.fillText(`Tax ID: ${spec.vendor_tax_id_printed}`, 90, 198);

  // Document title on top right (invoice number deliberately omitted per Scenario 6)
  ctx.textAlign = 'right';
  ctx.fillStyle = '#1b1d21';
  ctx.font = 'bold 40px sans-serif';
  ctx.fillText('INVOICE', width - 90, 132);
  ctx.font = '20px monospace';
  ctx.fillStyle = '#30343b';
  ctx.fillText(`Invoice Date: ${spec.invoice_date_printed}`, width - 90, 172);
  ctx.fillText(`Due Date:     ${spec.due_date_printed}`, width - 90, 202);
  ctx.fillText(`Currency:     ${spec.currency_printed}`, width - 90, 232);
  if (spec.po_printed) {
    ctx.fillText(`PO Reference: ${spec.po_printed}`, width - 90, 262);
  }
  ctx.textAlign = 'left';

  // Horizontal rule
  ctx.strokeStyle = '#2d3138';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(90, 295);
  ctx.lineTo(width - 90, 295);
  ctx.stroke();

  // Bill-to block
  ctx.fillStyle = '#4a4f58';
  ctx.font = 'bold 18px sans-serif';
  ctx.fillText('BILL TO', 90, 340);
  ctx.fillStyle = '#1b1d21';
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText(BUYER_NAME, 90, 374);
  ctx.font = '20px sans-serif';
  ctx.fillStyle = '#3c4048';
  ctx.fillText(BUYER_ADDRESS, 90, 404);

  // Table header
  const tableTop = 475;
  ctx.fillStyle = '#e7e4d8';
  ctx.fillRect(90, tableTop, width - 180, 46);
  ctx.strokeStyle = '#636872';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(90, tableTop, width - 180, 46);

  ctx.fillStyle = '#1b1d21';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('Description', 108, tableTop + 30);
  ctx.textAlign = 'right';
  ctx.fillText('Qty', 760, tableTop + 30);
  ctx.fillText('Unit Price', 935, tableTop + 30);
  ctx.fillText('Amount', width - 108, tableTop + 30);
  ctx.textAlign = 'left';

  // Table rows
  let rowY = tableTop + 86;
  ctx.font = '21px sans-serif';
  for (const line of spec.lines) {
    ctx.fillStyle = '#1f2328';
    ctx.fillText(line.description, 108, rowY);

    ctx.textAlign = 'right';
    ctx.font = '21px monospace';
    ctx.fillText(line.quantity !== null ? String(line.quantity) : '—', 760, rowY);
    ctx.fillText(
      line.unit_price_cents !== null ? formatMoney(line.unit_price_cents) : '—',
      935,
      rowY,
    );
    ctx.fillText(formatMoney(line.amount_cents), width - 108, rowY);
    ctx.textAlign = 'left';
    ctx.font = '21px sans-serif';

    ctx.strokeStyle = '#c8c4b6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(90, rowY + 20);
    ctx.lineTo(width - 90, rowY + 20);
    ctx.stroke();

    rowY += 54;
  }

  // Totals box
  const summaryTop = rowY + 35;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#2d3138';
  ctx.font = '22px sans-serif';
  ctx.fillText('Subtotal:', 920, summaryTop);
  ctx.font = '22px monospace';
  ctx.fillText(formatMoney(spec.subtotal_cents), width - 108, summaryTop);

  ctx.font = '22px sans-serif';
  ctx.fillText(`Tax (${String(spec.tax_rate_percent ?? 0)}%):`, 920, summaryTop + 42);
  ctx.font = '22px monospace';
  ctx.fillText(formatMoney(spec.tax_cents ?? 0), width - 108, summaryTop + 42);

  ctx.strokeStyle = '#1b1d21';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(730, summaryTop + 62);
  ctx.lineTo(width - 90, summaryTop + 62);
  ctx.stroke();

  ctx.font = 'bold 26px sans-serif';
  ctx.fillStyle = '#111316';
  ctx.fillText(`Total (${spec.currency_printed}):`, 920, summaryTop + 100);
  ctx.font = 'bold 26px monospace';
  ctx.fillText(formatMoney(spec.total_cents), width - 108, summaryTop + 100);
  ctx.textAlign = 'left';

  // Scanned "RECEIVED" faint rubber stamp artifact
  ctx.save();
  ctx.translate(250, summaryTop + 130);
  ctx.rotate(-0.18);
  ctx.strokeStyle = 'rgba(130, 50, 50, 0.35)';
  ctx.lineWidth = 3;
  ctx.strokeRect(-95, -26, 210, 48);
  ctx.fillStyle = 'rgba(130, 50, 50, 0.38)';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('SCANNED COPY', -82, 6);
  ctx.restore();

  ctx.restore();

  // Deterministic scanner speckles & faint streaks across page
  for (let i = 0; i < 4500; i += 1) {
    const x = Math.floor(rand() * width);
    const y = Math.floor(rand() * height);
    const size = rand() > 0.85 ? 2 : 1;
    const shade = Math.floor(60 + rand() * 140);
    ctx.fillStyle = `rgba(${String(shade)}, ${String(shade)}, ${String(shade)}, 0.28)`;
    ctx.fillRect(x, y, size, size);
  }

  for (let s = 0; s < 14; s += 1) {
    const y = Math.floor(rand() * height);
    ctx.strokeStyle = 'rgba(100, 100, 100, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y + (rand() - 0.5) * 3);
    ctx.stroke();
  }

  return canvas.toBuffer('image/png');
}
