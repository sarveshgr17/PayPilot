import { VendorSchema, type Vendor } from '@paypilot/shared';
import type { SqliteDb } from './connection.js';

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

/**
 * Look up a single vendor by ID.
 */
export function getVendorById(db: SqliteDb, id: string): Vendor | null {
  const row = db
    .prepare('SELECT id, name, normalized_name, aliases, tax_id, status, created_at FROM vendors WHERE id = ?')
    .get(id) as VendorRow | undefined;
  return row ? mapVendorRow(row) : null;
}

/**
 * Insert a vendor record if its ID does not yet exist.
 */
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
