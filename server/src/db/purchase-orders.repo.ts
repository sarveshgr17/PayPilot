import {
  BilledLineSchema,
  PoLedgerEntrySchema,
  PurchaseOrderLineItemSchema,
  PurchaseOrderSchema,
  PurchaseOrderWithBalanceSchema,
  type PoLedgerEntry,
  type PurchaseOrder,
  type PurchaseOrderWithBalance,
} from '@volt/shared';
import type { SqliteDb } from './connection.js';

/**
 * Reconcile spec.md Section 4 qualifying runs rule with Section 11
 * ("Reject, Request info, and Failed runs never consume PO budget"):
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

const QUANTITY_SCALE = 10_000;

function toQuantityE4(quantity: number): number {
  return Math.round(quantity * QUANTITY_SCALE);
}

function fromQuantityE4(quantityE4: number): number {
  const value = quantityE4 / QUANTITY_SCALE;
  return Object.is(value, -0) ? 0 : value;
}

function accumulateBilledLinesE4(
  billedQuantityE4ByLine: Record<number, number>,
  rawBilledLines: string | null,
): void {
  if (rawBilledLines === null) {
    return;
  }
  const billedLines = BilledLineSchema.array().parse(JSON.parse(rawBilledLines));
  for (const line of billedLines) {
    if (line.quantity !== null) {
      billedQuantityE4ByLine[line.po_line_number] =
        (billedQuantityE4ByLine[line.po_line_number] ?? 0) + toQuantityE4(line.quantity);
    }
  }
}

function quantityMapFromE4(
  quantityE4ByLine: Readonly<Record<number, number>>,
): Record<number, number> {
  const result: Record<number, number> = {};
  for (const [lineNum, qtyE4] of Object.entries(quantityE4ByLine)) {
    result[Number(lineNum)] = fromQuantityE4(qtyE4);
  }
  return result;
}

function aggregateQualifyingRows(rows: ReadonlyArray<QualifyingRunRow>): PoBillingLedger {
  let billedTotalCents = 0;
  const billedQuantityE4ByLine: Record<number, number> = {};
  const entries: PoLedgerEntry[] = [];

  for (const row of rows) {
    const amountCents = row.invoice_total_cents ?? 0;
    billedTotalCents += amountCents;
    accumulateBilledLinesE4(billedQuantityE4ByLine, row.billed_lines);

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
    billed_quantity_by_line: quantityMapFromE4(billedQuantityE4ByLine),
  };
}

function buildPurchaseOrderWithBalanceFromTotals(
  po: PurchaseOrder,
  vendorName: string,
  billedTotalCents: number,
  billedQuantityE4ByLine: Readonly<Record<number, number>>,
): PurchaseOrderWithBalance {
  const lineBalances = po.line_items.map((line) => {
    const billedQtyE4 = billedQuantityE4ByLine[line.line_number] ?? 0;
    const remainingQtyE4 = toQuantityE4(line.quantity) - billedQtyE4;
    return {
      ...line,
      billed_quantity: fromQuantityE4(billedQtyE4),
      remaining_quantity: fromQuantityE4(remainingQtyE4),
    };
  });

  return PurchaseOrderWithBalanceSchema.parse({
    ...po,
    vendor_name: vendorName,
    billed_cents: billedTotalCents,
    // Keep remaining balance as signed integer cents (never clamped to zero).
    remaining_balance_cents: po.total_cents - billedTotalCents,
    line_balances: lineBalances,
  });
}

function buildPurchaseOrderWithBalance(
  po: PurchaseOrder,
  vendorName: string,
  ledger: PoBillingLedger,
): PurchaseOrderWithBalance {
  const billedQtyE4ByLine: Record<number, number> = {};
  for (const [lineNum, qty] of Object.entries(ledger.billed_quantity_by_line)) {
    billedQtyE4ByLine[Number(lineNum)] = toQuantityE4(qty);
  }
  return buildPurchaseOrderWithBalanceFromTotals(
    po,
    vendorName,
    ledger.billed_total_cents,
    billedQtyE4ByLine,
  );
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
 * Validate against existing purchase orders inside an IMMEDIATE SQLite transaction,
 * persist the new PO row, and return the full balance-enriched PO record.
 */
export function createPurchaseOrderTransactionally(
  db: SqliteDb,
  preparePo: (existingPos: PurchaseOrder[]) => PurchaseOrder,
): PurchaseOrderWithBalance {
  const tx = db.transaction((): PurchaseOrderWithBalance => {
    const existingPos = listPurchaseOrders(db);
    const validated = PurchaseOrderSchema.parse(preparePo(existingPos));

    db.prepare(
      `INSERT INTO purchase_orders (
         id, vendor_id, currency, line_items, subtotal_cents, tax_cents,
         total_cents, valid_from, valid_until, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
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

    const enriched = getPurchaseOrderWithBalanceById(db, validated.id);
    if (!enriched) {
      throw new Error(`Inserted purchase order "${validated.id}" could not be reloaded`);
    }
    return enriched;
  });

  return tx.immediate();
}

/**
 * Atomically update status and/or valid_until on an existing purchase order inside an IMMEDIATE transaction.
 * Returns null if the purchase order ID does not exist.
 */
export function updatePurchaseOrderTransactionally(
  db: SqliteDb,
  poId: string,
  prepareUpdate: (existing: PurchaseOrder) => {
    status: PurchaseOrder['status'];
    valid_until: string;
  },
): PurchaseOrderWithBalance | null {
  const tx = db.transaction((): PurchaseOrderWithBalance | null => {
    const existing = getPurchaseOrderById(db, poId);
    if (!existing) {
      return null;
    }

    const next = prepareUpdate(existing);
    db.prepare(
      `UPDATE purchase_orders
       SET status = ?,
           valid_until = ?
       WHERE id = ?`,
    ).run(next.status, next.valid_until, poId);

    const enriched = getPurchaseOrderWithBalanceById(db, poId);
    if (!enriched) {
      throw new Error(`Updated purchase order "${poId}" could not be reloaded`);
    }
    return enriched;
  });

  return tx.immediate();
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

  const totalRows = db
    .prepare(
      `SELECT po_id, COALESCE(SUM(COALESCE(invoice_total_cents, 0)), 0) AS billed_total_cents
       FROM runs
       WHERE po_id IS NOT NULL AND ${QUALIFYING_RUN_SQL_PREDICATE}
       GROUP BY po_id`,
    )
    .all() as Array<{ po_id: string; billed_total_cents: number }>;

  const billedCentsByPo = new Map<string, number>();
  for (const row of totalRows) {
    billedCentsByPo.set(row.po_id, row.billed_total_cents);
  }

  const billedLineRows = db
    .prepare(
      `SELECT po_id, billed_lines
       FROM runs
       WHERE po_id IS NOT NULL
         AND billed_lines IS NOT NULL
         AND ${QUALIFYING_RUN_SQL_PREDICATE}`,
    )
    .all() as Array<{ po_id: string; billed_lines: string }>;

  const billedQtyE4ByPo = new Map<string, Record<number, number>>();
  for (const row of billedLineRows) {
    let target = billedQtyE4ByPo.get(row.po_id);
    if (!target) {
      target = {};
      billedQtyE4ByPo.set(row.po_id, target);
    }
    accumulateBilledLinesE4(target, row.billed_lines);
  }

  return poRows.map((row) => {
    const po = mapPurchaseOrderRow(row);
    const billedTotalCents = billedCentsByPo.get(po.id) ?? 0;
    const billedQtyE4 = billedQtyE4ByPo.get(po.id) ?? {};
    return buildPurchaseOrderWithBalanceFromTotals(
      po,
      row.vendor_name,
      billedTotalCents,
      billedQtyE4,
    );
  });
}
