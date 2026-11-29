import type { RunRecord } from '@paypilot/shared';
import type { SqliteDb } from '../../db/connection.js';
import { updateRun } from '../../db/runs.repo.js';
import {
  validateAndHashPdf,
  type AllowedPdfRoots,
  type ValidatedPdfIntake,
} from '../../services/intake-files.js';

export interface IntakeStageResult {
  validated: ValidatedPdfIntake;
  outputSnapshot: Record<string, unknown>;
}

/**
 * Stage 1 (intake): validate PDF bytes/magic header/encryption/page limits,
 * compute SHA-256, and persist runs.file_hash.
 */
export async function runIntakeStage(
  db: SqliteDb,
  run: RunRecord,
  roots: AllowedPdfRoots,
): Promise<IntakeStageResult> {
  const validated = await validateAndHashPdf(run.file_path, {
    roots,
    maxUploadSizeMb: run.settings_snapshot.max_upload_size_mb,
    maxPages: run.settings_snapshot.max_pages,
  });

  updateRun(db, run.id, { file_hash: validated.sha256 });

  return {
    validated,
    outputSnapshot: {
      file_name: run.file_name,
      origin: run.origin,
      byte_size: validated.byteSize,
      page_count: validated.pageCount,
      sha256: validated.sha256,
    },
  };
}
