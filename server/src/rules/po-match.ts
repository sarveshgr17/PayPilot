import {
  PoMatchResultSchema,
  type NormalisedInvoice,
  type PoMatchResult,
  type PurchaseOrder,
  type Vendor,
  type VendorMatchResult,
} from '@paypilot/shared';
import { canonicalAlnum } from './normalisation.js';

function lookupPo(
  poReferenceNorm: string,
  purchaseOrders: ReadonlyArray<PurchaseOrder>,
): PurchaseOrder | null {
  const exact = purchaseOrders.find((po) => po.id === poReferenceNorm);
  if (exact) return exact;

  const targetCanonical = canonicalAlnum(poReferenceNorm);
  return (
    purchaseOrders.find((po) => canonicalAlnum(po.id) === targetCanonical) ?? null
  );
}

/**
 * Stage 5 deterministic PO matching per spec.md Section 5 (po_match).
 * Enforces explicit single PO reference only and checks defects in spec order:
 *   closed -> expired -> belongs_to_other_vendor.
 */
export function matchPurchaseOrder(
  invoice: NormalisedInvoice,
  vendorMatch: VendorMatchResult,
  purchaseOrders: ReadonlyArray<PurchaseOrder>,
  asOf: string,
  vendors: ReadonlyArray<Vendor> = [],
): PoMatchResult {
  const refs = invoice.po_references_norm;

  if (refs.length === 0) {
    return PoMatchResultSchema.parse({
      outcome: 'missing',
      po: null,
      references: [],
      notes: ['PO reference is missing on the invoice'],
    });
  }

  if (refs.length > 1) {
    return PoMatchResultSchema.parse({
      outcome: 'multiple_references',
      po: null,
      references: refs,
      notes: [`Multiple PO references printed: ${refs.join(', ')}`],
    });
  }

  const ref = refs[0];
  if (!ref) {
    throw new Error('Unexpected empty PO reference');
  }

  const po = lookupPo(ref, purchaseOrders);
  if (!po) {
    return PoMatchResultSchema.parse({
      outcome: 'not_found',
      po: null,
      references: [ref],
      notes: [`Purchase order ${ref} does not exist`],
    });
  }

  const notes: string[] = [];
  const registeredVendor = vendors.find((v) => v.id === po.vendor_id);
  const vendorLabel = registeredVendor
    ? `${registeredVendor.name} (${po.vendor_id})`
    : po.vendor_id;

  const vendorConfident =
    vendorMatch.outcome === 'exact_or_alias_match' ||
    vendorMatch.outcome === 'probable_match';
  const wrongVendor =
    vendorConfident &&
    vendorMatch.matched_vendor !== null &&
    po.vendor_id !== vendorMatch.matched_vendor.id;

  if (po.status === 'closed') {
    notes.push(`Purchase order ${po.id} is closed`);
    if (asOf > po.valid_until) {
      notes.push(`Purchase order ${po.id} is also past valid_until (${po.valid_until})`);
    }
    if (wrongVendor) {
      notes.push(`Purchase order ${po.id} belongs to ${vendorLabel}`);
    }
    return PoMatchResultSchema.parse({
      outcome: 'closed',
      po,
      references: [ref],
      notes,
    });
  }

  if (asOf > po.valid_until) {
    notes.push(`Purchase order ${po.id} expired on ${po.valid_until} (asOf ${asOf})`);
    if (wrongVendor) {
      notes.push(`Purchase order ${po.id} belongs to ${vendorLabel}`);
    }
    return PoMatchResultSchema.parse({
      outcome: 'expired',
      po,
      references: [ref],
      notes,
    });
  }

  if (wrongVendor) {
    notes.push(
      `Purchase order ${po.id} belongs to ${vendorLabel}, not ${vendorMatch.matched_vendor?.name ?? 'matched vendor'}`,
    );
    return PoMatchResultSchema.parse({
      outcome: 'belongs_to_other_vendor',
      po,
      references: [ref],
      notes,
    });
  }

  if (!vendorConfident) {
    notes.push(
      `Purchase order ${po.id} is registered to ${vendorLabel} (vendor check outcome: ${vendorMatch.outcome})`,
    );
  }

  return PoMatchResultSchema.parse({
    outcome: 'found',
    po,
    references: [ref],
    notes,
  });
}
