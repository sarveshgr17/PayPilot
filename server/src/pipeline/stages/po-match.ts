import type {
  NormalisedInvoice,
  PoMatchResult,
  VendorMatchResult,
} from '@paypilot/shared';
import type { SqliteDb } from '../../db/connection.js';
import { listPurchaseOrders } from '../../db/purchase-orders.repo.js';
import { listVendors } from '../../db/vendors.repo.js';
import { matchPurchaseOrder } from '../../rules/po-match.js';

export interface PoMatchStageResult {
  poMatch: PoMatchResult;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 5 (po_match): explicitly match single PO reference via Phase 3 matchPurchaseOrder.
 */
export function runPoMatchStage(
  db: SqliteDb,
  normalised: NormalisedInvoice,
  vendorMatch: VendorMatchResult,
  asOf: string,
): PoMatchStageResult {
  const purchaseOrders = listPurchaseOrders(db);
  const vendors = listVendors(db);
  const poMatch = matchPurchaseOrder(
    normalised,
    vendorMatch,
    purchaseOrders,
    asOf,
    vendors,
  );

  return {
    poMatch,
    outputSnapshot: { ...poMatch },
  };
}
