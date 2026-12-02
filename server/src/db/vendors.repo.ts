import { VendorSchema, type Vendor } from '@volt/shared';
import type { SqliteDb } from './connection.js';

export class VendorDuplicateIdError extends Error {
  constructor(id: string) {
    super(`Vendor ID "${id}" already exists`);
    this.name = 'VendorDuplicateIdError';
  }
}

interface VendorRow {
  id: string;
  name: string;
  normalized_name: string;
  aliases: string;
  tax_id: string | null;
  status: string;
  created_at: string;
}

function mapVendorRow(row: VendorRow): Vendor {
  const aliasesParsed: unknown = JSON.parse(row.aliases);
  return VendorSchema.parse({
    ...row,
    aliases: aliasesParsed,
  });
}

/**
 * List all vendors ordered by ID.
 */
export function listVendors(db: SqliteDb): Vendor[] {
  const rows = db
    .prepare('SELECT id, name, normalized_name, aliases, tax_id, status, created_at FROM vendors ORDER BY id ASC')
    .all() as VendorRow[];
  return rows.map(mapVendorRow);
}

export function getVendorById(db: SqliteDb, id: string): Vendor | null {
  const row = db
    .prepare('SELECT id, name, normalized_name, aliases, tax_id, status, created_at FROM vendors WHERE id = ?')
    .get(id) as VendorRow | undefined;
  return row ? mapVendorRow(row) : null;
}

export function insertVendorIfAbsent(db: SqliteDb, vendor: Vendor): boolean {
  const validated = VendorSchema.parse(vendor);
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO vendors (id, name, normalized_name, aliases, tax_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      validated.id,
      validated.name,
      validated.normalized_name,
      JSON.stringify(validated.aliases),
      validated.tax_id,
      validated.status,
      validated.created_at,
    );
  return info.changes > 0;
}

/**
 * Compute the next sequential VND### ID above the highest existing numeric suffix in vendors.
 * Parses both current `VND###` and legacy `VND-###` IDs seamlessly.
 */
export function computeNextVendorId(db: SqliteDb): string {
  const rows = db.prepare('SELECT id FROM vendors').all() as Array<{ id: string }>;
  let maxNumeric = 0;
  for (const row of rows) {
    const match = /^VND-?(\d+)$/i.exec(row.id.trim());
    if (!match?.[1]) continue;
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > maxNumeric) {
      maxNumeric = num;
    }
  }
  const next = maxNumeric + 1;
  return `VND${String(next).padStart(3, '0')}`;
}

/**
 * Insert a new vendor inside an IMMEDIATE SQLite transaction using a caller-supplied
 * post-lock validation/build callback so conflict checks and ID allocation are atomic.
 */
export function createVendorTransactionally(
  db: SqliteDb,
  prepareVendor: (nextId: string, existingVendors: Vendor[]) => Vendor,
): Vendor {
  const tx = db.transaction((): Vendor => {
    const existingVendors = listVendors(db);
    const nextId = computeNextVendorId(db);
    const vendor = VendorSchema.parse(prepareVendor(nextId, existingVendors));

    const existingSameId = getVendorById(db, vendor.id);
    if (existingSameId) {
      throw new VendorDuplicateIdError(vendor.id);
    }

    db.prepare(
      `INSERT INTO vendors (id, name, normalized_name, aliases, tax_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      vendor.id,
      vendor.name,
      vendor.normalized_name,
      JSON.stringify(vendor.aliases),
      vendor.tax_id,
      vendor.status,
      vendor.created_at,
    );

    return vendor;
  });

  return tx.immediate();
}

/**
 * Update an existing vendor inside an IMMEDIATE SQLite transaction.
 * Returns null if no vendor with the given ID exists.
 */
export function updateVendorTransactionally(
  db: SqliteDb,
  vendorId: string,
  prepareUpdate: (existing: Vendor, otherVendors: Vendor[]) => Vendor,
): Vendor | null {
  const tx = db.transaction((): Vendor | null => {
    const existing = getVendorById(db, vendorId);
    if (!existing) {
      return null;
    }

    const otherVendors = listVendors(db).filter((vendor) => vendor.id !== vendorId);
    const updated = VendorSchema.parse(prepareUpdate(existing, otherVendors));

    db.prepare(
      `UPDATE vendors
       SET name = ?,
           normalized_name = ?,
           aliases = ?,
           tax_id = ?,
           status = ?
       WHERE id = ?`,
    ).run(
      updated.name,
      updated.normalized_name,
      JSON.stringify(updated.aliases),
      updated.tax_id,
      updated.status,
      vendorId,
    );

    return updated;
  });

  return tx.immediate();
}

export type DeleteVendorResult =
  | { deleted: true; id: string; vendor: Vendor }
  | { deleted: false; reason: 'not_found' }
  | {
      deleted: false;
      reason: 'in_use';
      vendor: Vendor;
      purchaseOrderCount: number;
      runCount: number;
    };

/**
 * Delete a vendor inside an IMMEDIATE SQLite transaction only when no purchase orders or runs
 * reference it, preserving historical foreign-key integrity.
 */
export function deleteVendorById(
  db: SqliteDb,
  vendorId: string,
): DeleteVendorResult {
  const tx = db.transaction((): DeleteVendorResult => {
    const existing = getVendorById(db, vendorId);
    if (!existing) {
      return { deleted: false, reason: 'not_found' };
    }

    const poCountRow = db
      .prepare('SELECT COUNT(*) AS count FROM purchase_orders WHERE vendor_id = ?')
      .get(vendorId) as { count: number };
    const runCountRow = db
      .prepare('SELECT COUNT(*) AS count FROM runs WHERE vendor_id = ?')
      .get(vendorId) as { count: number };

    const purchaseOrderCount = Number(poCountRow.count ?? 0);
    const runCount = Number(runCountRow.count ?? 0);
    if (purchaseOrderCount > 0 || runCount > 0) {
      return {
        deleted: false,
        reason: 'in_use',
        vendor: existing,
        purchaseOrderCount,
        runCount,
      };
    }

    db.prepare('DELETE FROM vendors WHERE id = ?').run(vendorId);
    return { deleted: true, id: existing.id, vendor: existing };
  });

  return tx.immediate();
}

