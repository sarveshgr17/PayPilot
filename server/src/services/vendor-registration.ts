import {
  CreateVendorRequestSchema,
  UpdateVendorRequestSchema,
  type SimilarVendorConflictDetails,
  type Vendor,
  type VendorConflictDetails,
} from '@volt/shared';
import type { SqliteDb } from '../db/connection.js';
import { getAllSettings } from '../db/settings.repo.js';
import {
  createVendorTransactionally,
  deleteVendorById,
  updateVendorTransactionally,
} from '../db/vendors.repo.js';
import { canonicalAlnum } from '../rules/normalisation.js';
import {
  normalizeVendorName,
  tokenAwareLevenshteinSimilarity,
} from './vendor-similarity.js';

export class VendorRegistrationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'VendorRegistrationError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface VendorSimilarityHit {
  vendor: Vendor;
  score: number;
  matchedVia: 'name' | 'alias';
}

/**
 * Normalise a raw tax ID using the existing canonicalAlnum helper; blank strings become null.
 */
export function normalizeVendorTaxId(rawTaxId: string | null | undefined): string | null {
  if (rawTaxId === null || rawTaxId === undefined) {
    return null;
  }
  const normalized = canonicalAlnum(rawTaxId.trim());
  return normalized.length > 0 ? normalized : null;
}

/**
 * Score one candidate normalized string against every vendor's normalized name and aliases.
 */
export function findClosestVendorMatch(
  candidateNorm: string,
  vendors: ReadonlyArray<Vendor>,
): VendorSimilarityHit | null {
  if (!candidateNorm) return null;

  let best: VendorSimilarityHit | null = null;
  for (const vendor of vendors) {
    const nameScore = tokenAwareLevenshteinSimilarity(candidateNorm, vendor.normalized_name);
    if (!best || nameScore > best.score) {
      best = { vendor, score: nameScore, matchedVia: 'name' };
    }

    for (const alias of vendor.aliases) {
      const aliasNorm = normalizeVendorName(alias);
      if (!aliasNorm) continue;
      const aliasScore = tokenAwareLevenshteinSimilarity(candidateNorm, aliasNorm);
      if (!best || aliasScore > best.score) {
        best = { vendor, score: aliasScore, matchedVia: 'alias' };
      }
    }
  }

  return best;
}

function findExactNameOrAliasConflict(
  normCandidate: string,
  existingVendors: ReadonlyArray<Vendor>,
  field: 'name' | 'aliases',
): VendorConflictDetails | null {
  for (const vendor of existingVendors) {
    if (vendor.normalized_name === normCandidate) {
      return {
        field,
        conflicting_vendor_id: vendor.id,
        conflicting_vendor_name: vendor.name,
      };
    }
    for (const alias of vendor.aliases) {
      if (normalizeVendorName(alias) === normCandidate) {
        return {
          field,
          conflicting_vendor_id: vendor.id,
          conflicting_vendor_name: vendor.name,
        };
      }
    }
  }
  return null;
}

function normalizeVendorAliases(
  rawAliases: ReadonlyArray<string>,
  ownNormalizedName: string,
  invalidAliasCode: string,
): { dedupedAliases: string[]; aliasNorms: string[] } {
  const dedupedAliases: string[] = [];
  const aliasNorms: string[] = [];
  const seenAliasNorms = new Set<string>();

  for (const rawAlias of rawAliases) {
    const trimmedAlias = rawAlias.trim();
    const aliasNorm = normalizeVendorName(trimmedAlias);
    if (!aliasNorm) {
      throw new VendorRegistrationError(
        400,
        invalidAliasCode,
        `Alias "${trimmedAlias}" must contain alphanumeric characters`,
      );
    }
    if (aliasNorm === ownNormalizedName || seenAliasNorms.has(aliasNorm)) {
      continue;
    }
    seenAliasNorms.add(aliasNorm);
    dedupedAliases.push(trimmedAlias);
    aliasNorms.push(aliasNorm);
  }

  return { dedupedAliases, aliasNorms };
}

function assertNoExactVendorConflicts(
  displayName: string,
  normalizedName: string,
  aliasNorms: ReadonlyArray<string>,
  taxIdNorm: string | null,
  existingVendors: ReadonlyArray<Vendor>,
): void {
  const nameConflict = findExactNameOrAliasConflict(normalizedName, existingVendors, 'name');
  if (nameConflict) {
    throw new VendorRegistrationError(
      409,
      'VENDOR_CONFLICT',
      `A vendor matching "${displayName}" already exists (${nameConflict.conflicting_vendor_name})`,
      nameConflict,
    );
  }

  for (const aliasNorm of aliasNorms) {
    const aliasConflict = findExactNameOrAliasConflict(aliasNorm, existingVendors, 'aliases');
    if (aliasConflict) {
      throw new VendorRegistrationError(
        409,
        'VENDOR_CONFLICT',
        `An alias conflicts with existing vendor ${aliasConflict.conflicting_vendor_name} (${aliasConflict.conflicting_vendor_id})`,
        aliasConflict,
      );
    }
  }

  if (taxIdNorm !== null) {
    const taxConflictVendor = existingVendors.find(
      (v) => v.tax_id !== null && canonicalAlnum(v.tax_id) === taxIdNorm,
    );
    if (taxConflictVendor) {
      const details: VendorConflictDetails = {
        field: 'tax_id',
        conflicting_vendor_id: taxConflictVendor.id,
        conflicting_vendor_name: taxConflictVendor.name,
      };
      throw new VendorRegistrationError(
        409,
        'VENDOR_CONFLICT',
        `Tax ID "${taxIdNorm}" is already assigned to ${taxConflictVendor.name} (${taxConflictVendor.id})`,
        details,
      );
    }
  }
}

/**
 * Validate, normalize, check conflicts/similarity, and persist a new vendor transactionally.
 */
export function registerVendor(
  db: SqliteDb,
  rawPayload: unknown,
  options: { now?: () => string } = {},
): Vendor {
  const parsed = CreateVendorRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new VendorRegistrationError(
      400,
      'INVALID_VENDOR_INPUT',
      parsed.error.issues[0]?.message ?? 'Invalid vendor details',
      parsed.error.issues,
    );
  }

  const input = parsed.data;
  const trimmedName = input.name.trim();
  const normalizedName = normalizeVendorName(trimmedName);
  if (normalizedName.length === 0) {
    throw new VendorRegistrationError(
      400,
      'INVALID_VENDOR_INPUT',
      'Vendor name must contain alphanumeric characters',
    );
  }

  const taxIdNorm = normalizeVendorTaxId(input.tax_id);
  if (input.status === 'approved' && taxIdNorm === null) {
    throw new VendorRegistrationError(
      400,
      'TAX_ID_REQUIRED',
      'Tax ID is required for approved vendors',
    );
  }
  if (taxIdNorm !== null && (taxIdNorm.length < 5 || taxIdNorm.length > 20)) {
    throw new VendorRegistrationError(
      400,
      'INVALID_TAX_ID',
      'Normalized tax ID must be between 5 and 20 alphanumeric characters',
    );
  }

  const { dedupedAliases, aliasNorms } = normalizeVendorAliases(
    input.aliases,
    normalizedName,
    'INVALID_ALIAS',
  );

  const nowFn = options.now ?? (() => new Date().toISOString());

  return createVendorTransactionally(db, (nextId, existingVendors) => {
    // 1. Exact conflicts (cannot be bypassed by confirm_similar)
    assertNoExactVendorConflicts(
      trimmedName,
      normalizedName,
      aliasNorms,
      taxIdNorm,
      existingVendors,
    );

    // 2. Fuzzy similarity check (both approved and blocked vendors)
    const threshold = getAllSettings(db).vendor_match_probable_threshold;
    let highestHit: VendorSimilarityHit | null = findClosestVendorMatch(
      normalizedName,
      existingVendors,
    );
    for (const aliasNorm of aliasNorms) {
      const hit = findClosestVendorMatch(aliasNorm, existingVendors);
      if (hit && (!highestHit || hit.score > highestHit.score)) {
        highestHit = hit;
      }
    }

    if (highestHit && highestHit.score > threshold && !input.confirm_similar) {
      const details: SimilarVendorConflictDetails = {
        closest_vendor: {
          id: highestHit.vendor.id,
          name: highestHit.vendor.name,
          status: highestHit.vendor.status,
        },
        score: highestHit.score,
        matched_via: highestHit.matchedVia,
      };
      throw new VendorRegistrationError(
        409,
        'SIMILAR_VENDOR',
        `A similar vendor already exists: ${highestHit.vendor.name} (${String(Math.round(highestHit.score * 100))}% similarity)`,
        details,
      );
    }

    return {
      id: nextId,
      name: trimmedName,
      normalized_name: normalizedName,
      aliases: dedupedAliases,
      tax_id: taxIdNorm,
      status: input.status,
      created_at: nowFn(),
    };
  });
}

/**
 * Validate partial updates, enforce tax ID & exact-conflict invariants, and update an existing vendor.
 */
export function updateVendor(
  db: SqliteDb,
  vendorId: string,
  rawPayload: unknown,
): Vendor {
  const parsed = UpdateVendorRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new VendorRegistrationError(
      400,
      'INVALID_REQUEST',
      parsed.error.issues[0]?.message ?? 'Invalid vendor update payload',
      parsed.error.issues,
    );
  }

  const input = parsed.data;
  const updated = updateVendorTransactionally(db, vendorId, (existing, otherVendors) => {
    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    const normalizedName = normalizeVendorName(nextName);
    if (normalizedName.length === 0) {
      throw new VendorRegistrationError(
        400,
        'INVALID_REQUEST',
        'Vendor name must contain alphanumeric characters',
      );
    }

    const nextTaxId =
      input.tax_id !== undefined
        ? normalizeVendorTaxId(input.tax_id)
        : normalizeVendorTaxId(existing.tax_id);
    const nextStatus = input.status ?? existing.status;

    if (nextTaxId !== null && (nextTaxId.length < 5 || nextTaxId.length > 20)) {
      throw new VendorRegistrationError(
        400,
        'INVALID_REQUEST',
        'Normalized tax ID must be between 5 and 20 alphanumeric characters',
      );
    }
    if (nextStatus === 'approved' && nextTaxId === null) {
      throw new VendorRegistrationError(
        400,
        'INVALID_REQUEST',
        'Approved vendors require a valid Tax ID (5 to 20 alphanumeric characters)',
      );
    }

    const rawAliases = input.aliases !== undefined ? input.aliases : existing.aliases;
    const { dedupedAliases, aliasNorms } = normalizeVendorAliases(
      rawAliases,
      normalizedName,
      'INVALID_REQUEST',
    );

    assertNoExactVendorConflicts(
      nextName,
      normalizedName,
      aliasNorms,
      nextTaxId,
      otherVendors,
    );

    return {
      ...existing,
      name: nextName,
      normalized_name: normalizedName,
      aliases: dedupedAliases,
      tax_id: nextTaxId,
      status: nextStatus,
    };
  });

  if (!updated) {
    throw new VendorRegistrationError(
      404,
      'VENDOR_NOT_FOUND',
      `Vendor "${vendorId}" was not found`,
    );
  }

  return updated;
}

/**
 * Remove a vendor only if it has no linked purchase orders or processed runs.
 * Rejects referenced vendors with 409 VENDOR_IN_USE so audit history stays intact.
 */
export function removeVendor(db: SqliteDb, vendorId: string): { ok: true; id: string } {
  const trimmedId = vendorId.trim();
  if (!trimmedId) {
    throw new VendorRegistrationError(400, 'INVALID_REQUEST', 'Vendor ID is required');
  }

  const outcome = deleteVendorById(db, trimmedId);
  if (!outcome.deleted && outcome.reason === 'not_found') {
    throw new VendorRegistrationError(
      404,
      'VENDOR_NOT_FOUND',
      `Vendor "${trimmedId}" was not found`,
    );
  }

  if (!outcome.deleted && outcome.reason === 'in_use') {
    throw new VendorRegistrationError(
      409,
      'VENDOR_IN_USE',
      'Cannot remove vendor because it is linked to existing purchase orders or invoice runs; block the vendor instead',
      {
        vendor_id: outcome.vendor.id,
        purchase_order_count: outcome.purchaseOrderCount,
        run_count: outcome.runCount,
      },
    );
  }

  return { ok: true, id: outcome.id };
}
