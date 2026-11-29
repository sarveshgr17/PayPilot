import type {
  NormalisedInvoice,
  SettingsMap,
  VendorMatchResult,
} from '@paypilot/shared';
import type { SqliteDb } from '../../db/connection.js';
import { listVendors } from '../../db/vendors.repo.js';
import { matchVendor } from '../../rules/vendor-match.js';

export interface VendorCheckStageResult {
  vendorMatch: VendorMatchResult;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 4 (vendor_check): match normalised vendor against registered vendors via Phase 3 helper.
 */
export function runVendorCheckStage(
  db: SqliteDb,
  normalised: NormalisedInvoice,
  settings: SettingsMap,
): VendorCheckStageResult {
  const vendors = listVendors(db);
  const vendorMatch = matchVendor(normalised, vendors, settings);

  return {
    vendorMatch,
    outputSnapshot: { ...vendorMatch },
  };
}
