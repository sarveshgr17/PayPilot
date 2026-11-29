import {
  BilledLineSchema,
  PoLedgerEntrySchema,
  PurchaseOrderLineItemSchema,
  PurchaseOrderSchema,
  PurchaseOrderWithBalanceSchema,
  type PoLedgerEntry,
  type PurchaseOrder,
  type PurchaseOrderWithBalance,
} from '@paypilot/shared';
import type { SqliteDb } from './connection.js';

/**
 * NOTE ON SPEC DISCREPANCY (per approved Phase 1 clarification):
 * spec.md Section 4 (lines 94-95) defines qualifying runs as:
 *   "(decision = 'Approve' AND reviewer_decision IS NOT 'rejected') OR reviewer_decision = 'approved'"
 * while Section 11 (line 260) explicitly states:
 *   "Reject, Request info, and Failed runs never consume PO budget."
 * To satisfy both sections and protect PO budgets:
 * - Completed 'Approve' runs qualify unless reviewer_decision = 'rejected'.
 * - Completed 'Flag for review' runs qualify only when reviewer_decision = 'approved'.
 * - 'Reject', 'Request info', 'failed', 'queued', and 'running' runs never qualify.
 */
const QUALIFYING_RUN_SQL_PREDICATE = `
  status = 'completed'
  AND (
    (decision = 'Approve' AND (reviewer_decision IS NULL OR reviewer_decision != 'rejected'))
    OR (decision = 'Flag for review' AND reviewer_decision = 'approved')
  )
`;

interface PurchaseOrderRow {
  id: string;
  vendor_id: string;
  currency: string;
  line_items: string;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  valid_from: string;
  valid_until: string;
  status: string;
  created_at: string;
}

interface PurchaseOrderWithVendorRow extends PurchaseOrderRow {
  vendor_name: string;
}

interface QualifyingRunRow {
  id: string;
  po_id: string;
  invoice_number_norm: string | null;
  invoice_total_cents: number | null;
  billed_lines: string | null;
  decision: string;
  reviewer_decision: string | null;
  created_at: string;
}

export interface PoBillingLedger {
  entries: PoLedgerEntry[];
  billed_total_cents: number;
  billed_quantity_by_line: Record<number, number>;
}

function mapPurchaseOrderRow(row: PurchaseOrderRow): PurchaseOrder {
  const lineItems = PurchaseOrderLineItemSchema.array().parse(
    JSON.parse(row.line_items),
  );
  return PurchaseOrderSchema.parse({
    ...row,
    line_items: lineItems,
  });
}

function aggregateQualifyingRows(rows: ReadonlyArray<QualifyingRunRow>): PoBillingLedger {
  let billedTotalCents = 0;
  const billedQuantityByLine: Record<number, number> = {};
  const entries: PoLedgerEntry[] = [];

  for (const row of rows) {
    const amountCents = row.invoice_total_cents ?? 0;
    billedTotalCents += amountCents;

    if (row.billed_lines !== null) {
      const billedLines = BilledLineSchema.array().parse(JSON.parse(row.billed_lines));
      for (const line of billedLines) {
        if (line.quantity !== null) {
          billedQuantityByLine[line.po_line_number] =
            (billedQuantityByLine[line.po_line_number] ?? 0) + line.quantity;
        }
      }
    }

    entries.push(
      PoLedgerEntrySchema.parse({
        run_id: row.id,
        invoice_number_norm: row.invoice_number_norm,
        amount_cents: amountCents,
        decision: row.decision,
        reviewer_decision: row.reviewer_decision,
        created_at: row.created_at,
      }),
    );
  }

  return {
    entries,
    billed_total_cents: billedTotalCents,
    billed_quantity_by_line: billedQuantityByLine,
  };
}

function buildPurchaseOrderWithBalance(
  po: PurchaseOrder,
  vendorName: string,
  ledger: PoBillingLedger,
): PurchaseOrderWithBalance {
  const lineBalances = po.line_items.map((line) => {
    const billedQty = ledger.billed_quantity_by_line[line.line_number] ?? 0;
    return {
      ...line,
      billed_quantity: billedQty,
      remaining_quantity: line.quantity - billedQty,
    };
  });

  return PurchaseOrderWithBalanceSchema.parse({
    ...po,
    vendor_name: vendorName,
    billed_cents: ledger.billed_total_cents,
    // Keep remaining balance as signed integer cents (never clamped to zero).
    remaining_balance_cents: po.total_cents - ledger.billed_total_cents,
    line_balances: lineBalances,
  });
}

/**
 * List all purchase orders ordered by ID.
 */
export function listPurchaseOrders(db: SqliteDb): PurchaseOrder[] {
  const rows = db
    .prepare(
      `SELECT id, vendor_id, currency, line_items, subtotal_cents, tax_cents,
              total_cents, valid_from, valid_until, status, created_at
       FROM purchase_orders
       ORDER BY id ASC`,
    )
    .all() as PurchaseOrderRow[];
  return rows.map(mapPurchaseOrderRow);
}

/**
 * Look up a single purchase order by ID.
 */
export function getPurchaseOrderById(
  db: SqliteDb,
  id: string,
): PurchaseOrder | null {
  const row = db
    .prepare(
      `SELECT id, vendor_id, currency, line_items, subtotal_cents, tax_cents,
              total_cents, valid_from, valid_until, status, created_at
       FROM purchase_orders
       WHERE id = ?`,
    )
    .get(id) as PurchaseOrderRow | undefined;
  return row ? mapPurchaseOrderRow(row) : null;
}

/**
 * Insert a purchase order if its ID does not yet exist.
 */
export function insertPurchaseOrderIfAbsent(
  db: SqliteDb,
  po: PurchaseOrder,
): boolean {
  const validated = PurchaseOrderSchema.parse(po);
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO purchase_orders (
         id, vendor_id, currency, line_items, subtotal_cents, tax_cents,
         total_cents, valid_from, valid_until, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      validated.id,
      validated.vendor_id,
      validated.currency,
      JSON.stringify(validated.line_items),
      validated.subtotal_cents,
      validated.tax_cents,
      validated.total_cents,
      validated.valid_from,
      validated.valid_until,
      validated.status,
      validated.created_at,
    );
  return info.changes > 0;
}

/**
 * Compute prior qualifying invoices and per-line billed quantities for one PO.
 */
export function getPurchaseOrderBillingLedger(
  db: SqliteDb,
  poId: string,
  excludeRunId?: string,
): PoBillingLedger {
  const rows = (excludeRunId
    ? db
        .prepare(
          `SELECT id, po_id, invoice_number_norm, invoice_total_cents, billed_lines,
                  decision, reviewer_decision, created_at
           FROM runs
           WHERE po_id = ? AND id != ? AND ${QUALIFYING_RUN_SQL_PREDICATE}
           ORDER BY created_at ASC, id ASC`,
        )
        .all(poId, excludeRunId)
    : db
        .prepare(
          `SELECT id, po_id, invoice_number_norm, invoice_total_cents, billed_lines,
                  decision, reviewer_decision, created_at
           FROM runs
           WHERE po_id = ? AND ${QUALIFYING_RUN_SQL_PREDICATE}
           ORDER BY created_at ASC, id ASC`,
        )
        .all(poId)) as QualifyingRunRow[];

  return aggregateQualifyingRows(rows);
}

/**
 * Look up one purchase order enriched with vendor name and qualifying billing balance.
 */
export function getPurchaseOrderWithBalanceById(
  db: SqliteDb,
  poId: string,
): PurchaseOrderWithBalance | null {
  const row = db
    .prepare(
      `SELECT po.id, po.vendor_id, po.currency, po.line_items, po.subtotal_cents,
              po.tax_cents, po.total_cents, po.valid_from, po.valid_until,
              po.status, po.created_at, v.name AS vendor_name
       FROM purchase_orders po
       JOIN vendors v ON v.id = po.vendor_id
       WHERE po.id = ?`,
    )
    .get(poId) as PurchaseOrderWithVendorRow | undefined;

  if (!row) {
    return null;
  }

  const po = mapPurchaseOrderRow(row);
  const ledger = getPurchaseOrderBillingLedger(db, po.id);
  return buildPurchaseOrderWithBalance(po, row.vendor_name, ledger);
}

/**
 * List all purchase orders enriched with vendor names and remaining balances.
 */
export function listPurchaseOrdersWithBalances(
  db: SqliteDb,
): PurchaseOrderWithBalance[] {
  const poRows = db
    .prepare(
      `SELECT po.id, po.vendor_id, po.currency, po.line_items, po.subtotal_cents,
              po.tax_cents, po.total_cents, po.valid_from, po.valid_until,
              po.status, po.created_at, v.name AS vendor_name
       FROM purchase_orders po
       JOIN vendors v ON v.id = po.vendor_id
       ORDER BY po.id ASC`,
    )
    .all() as PurchaseOrderWithVendorRow[];

  const qualifyingRows = db
    .prepare(
      `SELECT id, po_id, invoice_number_norm, invoice_total_cents, billed_lines,
              decision, reviewer_decision, created_at
       FROM runs
       WHERE po_id IS NOT NULL AND ${QUALIFYING_RUN_SQL_PREDICATE}
       ORDER BY created_at ASC, id ASC`,
    )
    .all() as QualifyingRunRow[];

  const rowsByPo = new Map<string, QualifyingRunRow[]>();
  for (const qRow of qualifyingRows) {
    const existing = rowsByPo.get(qRow.po_id);
    if (existing) {
      existing.push(qRow);
    } else {
      rowsByPo.set(qRow.po_id, [qRow]);
    }
  }

  return poRows.map((row) => {
    const po = mapPurchaseOrderRow(row);
    const ledger = aggregateQualifyingRows(rowsByPo.get(po.id) ?? []);
    return buildPurchaseOrderWithBalance(po, row.vendor_name, ledger);
  });
}
