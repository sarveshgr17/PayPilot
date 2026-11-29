import {
  ExtractionCacheEntrySchema,
  ExtractedInvoiceSchema,
  type ExtractionCacheEntry,
} from '@paypilot/shared';
import type { SqliteDb } from './connection.js';

interface ExtractionCacheRow {
  file_hash: string;
  extraction_version: string;
  model: string;
  extracted_json: string;
  created_at: string;
}

/**
 * Look up a cached Gemini extraction by (file_hash, extraction_version).
 */
export function getCachedExtraction(
  db: SqliteDb,
  fileHash: string,
  extractionVersion: string,
): ExtractionCacheEntry | null {
  const row = db
    .prepare(
      `SELECT file_hash, extraction_version, model, extracted_json, created_at
       FROM extraction_cache
       WHERE file_hash = ? AND extraction_version = ?`,
    )
    .get(fileHash, extractionVersion) as ExtractionCacheRow | undefined;

  if (!row) {
    return null;
  }

  const extractedParsed = ExtractedInvoiceSchema.parse(
    JSON.parse(row.extracted_json),
  );

  return ExtractionCacheEntrySchema.parse({
    file_hash: row.file_hash,
    extraction_version: row.extraction_version,
    model: row.model,
    extracted_json: extractedParsed,
    created_at: row.created_at,
  });
}

/**
 * Persist or overwrite an extraction cache entry keyed by (file_hash, extraction_version).
 */
export function putCachedExtraction(
  db: SqliteDb,
  entry: ExtractionCacheEntry,
): void {
  const validated = ExtractionCacheEntrySchema.parse(entry);
  db.prepare(
    `INSERT OR REPLACE INTO extraction_cache (
       file_hash,
       extraction_version,
       model,
       extracted_json,
       created_at
     ) VALUES (?, ?, ?, ?, ?)`,
  ).run(
    validated.file_hash,
    validated.extraction_version,
    validated.model,
    JSON.stringify(validated.extracted_json),
    validated.created_at,
  );
}
