import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer, { MulterError } from 'multer';
import { PDFDocument } from 'pdf-lib';
import {
  MAX_BATCH_UPLOAD_FILES,
  ScenarioManifestEntrySchema,
  type ScenarioManifestEntry,
} from '@volt/shared';
import { REPO_ROOT } from '../config/env.js';

export const DEFAULT_TEST_INVOICES_DIR = path.join(REPO_ROOT, 'server', 'test-invoices');

const ALLOWED_PDF_MIMES = new Set(['application/pdf', 'application/x-pdf']);
const finalizedUploadRequests = new WeakSet<Request>();

/**
 * Mark a multipart upload request as finalized so close-handler cleanup never touches it.
 */
export function markUploadFinalized(req: Request): void {
  finalizedUploadRequests.add(req);
}

export class IntakeError extends Error {
  readonly code: string;

  constructor(message: string, code = 'INTAKE_FAILED') {
    super(message);
    this.name = 'IntakeError';
    this.code = code;
  }
}

export class UploadRejectedError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'UploadRejectedError';
    this.status = status;
    this.code = code;
  }
}

export interface AllowedPdfRoots {
  uploadDir: string;
  testInvoicesDir?: string;
}

export interface ValidatedPdfIntake {
  resolvedPath: string;
  byteSize: number;
  pageCount: number;
  sha256: string;
  buffer: Buffer;
}

function isWithinDir(targetPath: string, rootDir: string): boolean {
  const normalizedTarget = path.resolve(targetPath);
  const normalizedRoot = path.resolve(rootDir);
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedTarget.startsWith(rootWithSep);
}

/**
 * Strip path traversal components and unsafe header characters for display/Content-Disposition.
 */
export function sanitizeDisplayFilename(rawName: string, fallback = 'invoice.pdf'): string {
  const base = path.basename(rawName.trim());
  const cleaned = base
    .replace(/[\r\n\0"\\/]+/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .trim();
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned.slice(0, 180);
}

/**
 * Resolve a stored invoice PDF path strictly inside env.uploadDir or server/test-invoices.
 * Never grants access to the broader server/data directory.
 */
export function resolveAllowedPdfPath(
  storedPath: string,
  roots: AllowedPdfRoots,
): string {
  const trimmed = storedPath.trim();
  if (trimmed.length === 0) {
    throw new IntakeError('Stored file path is empty', 'INVALID_FILE_PATH');
  }

  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(REPO_ROOT, trimmed);

  if (!candidate.toLowerCase().endsWith('.pdf')) {
    throw new IntakeError('Only .pdf files may be accessed', 'INVALID_FILE_TYPE');
  }

  const resolvedUploadDir = path.resolve(roots.uploadDir);
  const resolvedTestInvoicesDir = path.resolve(
    roots.testInvoicesDir ?? DEFAULT_TEST_INVOICES_DIR,
  );

  const lexicallyAllowed =
    isWithinDir(candidate, resolvedUploadDir) ||
    isWithinDir(candidate, resolvedTestInvoicesDir);

  if (!lexicallyAllowed) {
    throw new IntakeError(
      'File path resolves outside permitted PDF roots',
      'PATH_OUTSIDE_SANDBOX',
    );
  }

  if (!existsSync(candidate)) {
    throw new IntakeError('Invoice PDF file not found on disk', 'PDF_NOT_FOUND');
  }

  const realCandidate = realpathSync(candidate);
  const realUploadDir = existsSync(resolvedUploadDir)
    ? realpathSync(resolvedUploadDir)
    : resolvedUploadDir;
  const realTestInvoicesDir = existsSync(resolvedTestInvoicesDir)
    ? realpathSync(resolvedTestInvoicesDir)
    : resolvedTestInvoicesDir;

  const reallyAllowed =
    isWithinDir(realCandidate, realUploadDir) ||
    isWithinDir(realCandidate, realTestInvoicesDir);

  if (!reallyAllowed || !realCandidate.toLowerCase().endsWith('.pdf')) {
    throw new IntakeError(
      'Real file target resolves outside permitted PDF roots',
      'PATH_OUTSIDE_SANDBOX',
    );
  }

  return realCandidate;
}

/**
 * Validate a persisted PDF during Stage 1 (intake):
 * non-empty, <= max_upload_size_mb, %PDF- magic bytes, valid/non-encrypted PDF, <= max_pages, SHA-256.
 */
export async function validatePdfBuffer(
  buffer: Buffer,
  options: {
    maxUploadSizeMb: number;
    maxPages: number;
    resolvedPath?: string;
  },
): Promise<ValidatedPdfIntake> {
  if (buffer.byteLength === 0) {
    throw new IntakeError('PDF file is empty (0 bytes)', 'EMPTY_PDF');
  }

  const maxBytes = options.maxUploadSizeMb * 1024 * 1024;
  if (buffer.byteLength > maxBytes) {
    throw new IntakeError(
      `PDF exceeds max_upload_size_mb (${String(options.maxUploadSizeMb)} MB)`,
      'FILE_TOO_LARGE',
    );
  }

  if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new IntakeError(
      'File does not start with valid %PDF- magic bytes',
      'INVALID_PDF_MAGIC',
    );
  }

  let pageCount: number;
  try {
    const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: false });
    pageCount = pdfDoc.getPageCount();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to parse PDF structure';
    const isEncrypted = /encrypt/i.test(msg);
    throw new IntakeError(
      isEncrypted
        ? 'Encrypted or password-protected PDFs are not supported'
        : `Corrupt or unreadable PDF structure: ${msg}`,
      isEncrypted ? 'ENCRYPTED_PDF' : 'CORRUPT_PDF',
    );
  }

  if (pageCount < 1 || pageCount > options.maxPages) {
    throw new IntakeError(
      `PDF has ${String(pageCount)} page(s), exceeding max_pages (${String(options.maxPages)})`,
      'PAGE_LIMIT_EXCEEDED',
    );
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex');

  return {
    resolvedPath: options.resolvedPath ?? '',
    byteSize: buffer.byteLength,
    pageCount,
    sha256,
    buffer,
  };
}

export async function validateAndHashPdf(
  storedPath: string,
  options: {
    roots: AllowedPdfRoots;
    maxUploadSizeMb: number;
    maxPages: number;
  },
): Promise<ValidatedPdfIntake> {
  const resolvedPath = resolveAllowedPdfPath(storedPath, options.roots);
  const stats = await stat(resolvedPath);
  if (!stats.isFile() || stats.size <= 0) {
    throw new IntakeError('PDF file is empty (0 bytes)', 'EMPTY_PDF');
  }

  const maxBytes = options.maxUploadSizeMb * 1024 * 1024;
  if (stats.size > maxBytes) {
    throw new IntakeError(
      `PDF exceeds max_upload_size_mb (${String(options.maxUploadSizeMb)} MB)`,
      'FILE_TOO_LARGE',
    );
  }

  const buffer = await readFile(resolvedPath);
  return validatePdfBuffer(buffer, {
    maxUploadSizeMb: options.maxUploadSizeMb,
    maxPages: options.maxPages,
    resolvedPath,
  });
}

export function safeUnlink(filePath: string | undefined): void {
  if (!filePath) return;
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup of temp/uploaded files
  }
}

function isPdfMimeAndExtension(file: Express.Multer.File): boolean {
  const ext = path.extname(path.basename(file.originalname)).toLowerCase();
  const mime = file.mimetype.split(';')[0]?.trim().toLowerCase() ?? '';
  return ext === '.pdf' && ALLOWED_PDF_MIMES.has(mime);
}

/**
 * Disk-backed single-PDF Multer middleware enforcing file size before full buffering
 * and rejecting non-PDF extensions/MIME types with HTTP 400.
 */
export function createPdfUploadMiddleware(options: {
  uploadDir: string;
  getMaxUploadSizeMb: () => number;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const resolvedUploadDir = path.resolve(options.uploadDir);
    mkdirSync(resolvedUploadDir, { recursive: true });

    const maxBytes = options.getMaxUploadSizeMb() * 1024 * 1024;
    let allocatedTempPath: string | undefined;

    const cleanupUnfinalizedTemp = (): void => {
      if (!finalizedUploadRequests.has(req)) {
        safeUnlink(allocatedTempPath);
      }
    };

    req.once('aborted', cleanupUnfinalizedTemp);
    req.once('close', () => {
      if (!req.complete) {
        cleanupUnfinalizedTemp();
      }
    });
    res.once('close', cleanupUnfinalizedTemp);

    const storage = multer.diskStorage({
      destination: (_req, _file, cb) => {
        cb(null, resolvedUploadDir);
      },
      filename: (_req, _file, cb) => {
        const tempName = `.upload-${randomUUID()}.part`;
        allocatedTempPath = path.join(resolvedUploadDir, tempName);
        cb(null, tempName);
      },
    });

    const upload = multer({
      storage,
      limits: {
        fileSize: maxBytes,
        files: 1,
        fields: 5,
        fieldSize: 16 * 1024,
        parts: 6,
      },
      fileFilter: (_req, file, cb) => {
        if (!isPdfMimeAndExtension(file)) {
          cb(
            new UploadRejectedError(
              400,
              'INVALID_FILE_TYPE',
              'Only PDF uploads (.pdf with application/pdf MIME type) are accepted',
            ),
          );
          return;
        }
        cb(null, true);
      },
    }).single('file');

    upload(req, res, (err: unknown) => {
      if (err) {
        safeUnlink(allocatedTempPath);
        safeUnlink(req.file?.path);

        if (err instanceof MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            next(
              new UploadRejectedError(
                413,
                'FILE_TOO_LARGE',
                `Uploaded file exceeds the ${String(options.getMaxUploadSizeMb())} MB limit`,
              ),
            );
            return;
          }
          next(new UploadRejectedError(400, 'INVALID_UPLOAD', err.message));
          return;
        }
        next(err);
        return;
      }

      next();
    });
  };
}

/**
 * Disk-backed batch PDF Multer middleware for POST /api/runs/batch supporting
 * up to MAX_BATCH_UPLOAD_FILES under field "files", with automatic temp cleanup on any failure.
 */
export function createBatchPdfUploadMiddleware(options: {
  uploadDir: string;
  getMaxUploadSizeMb: () => number;
  maxFiles?: number;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const resolvedUploadDir = path.resolve(options.uploadDir);
    mkdirSync(resolvedUploadDir, { recursive: true });

    const maxBytes = options.getMaxUploadSizeMb() * 1024 * 1024;
    const maxFiles = options.maxFiles ?? MAX_BATCH_UPLOAD_FILES;
    const allocatedTempPaths: string[] = [];

    const cleanupUnfinalizedTemps = (): void => {
      if (finalizedUploadRequests.has(req)) {
        return;
      }
      for (const tempPath of allocatedTempPaths) {
        safeUnlink(tempPath);
      }
      if (Array.isArray(req.files)) {
        for (const file of req.files) {
          safeUnlink(file.path);
        }
      }
    };

    req.once('aborted', cleanupUnfinalizedTemps);
    req.once('close', () => {
      if (!req.complete) {
        cleanupUnfinalizedTemps();
      }
    });
    res.once('close', cleanupUnfinalizedTemps);

    const storage = multer.diskStorage({
      destination: (_req, _file, cb) => {
        cb(null, resolvedUploadDir);
      },
      filename: (_req, _file, cb) => {
        const tempName = `.upload-${randomUUID()}.part`;
        const fullTempPath = path.join(resolvedUploadDir, tempName);
        allocatedTempPaths.push(fullTempPath);
        cb(null, tempName);
      },
    });

    const upload = multer({
      storage,
      limits: {
        fileSize: maxBytes,
        files: maxFiles,
        fields: 5,
        fieldSize: 16 * 1024,
        parts: maxFiles + 5,
      },
      fileFilter: (_req, file, cb) => {
        if (!isPdfMimeAndExtension(file)) {
          cb(
            new UploadRejectedError(
              400,
              'INVALID_FILE_TYPE',
              'Only PDF uploads (.pdf with application/pdf MIME type) are accepted',
            ),
          );
          return;
        }
        cb(null, true);
      },
    }).array('files', maxFiles);

    upload(req, res, (err: unknown) => {
      if (err) {
        cleanupUnfinalizedTemps();

        if (err instanceof MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            next(
              new UploadRejectedError(
                413,
                'FILE_TOO_LARGE',
                `One or more uploaded files exceed the ${String(options.getMaxUploadSizeMb())} MB limit`,
              ),
            );
            return;
          }
          if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
            next(
              new UploadRejectedError(
                400,
                'INVALID_REQUEST',
                `Batch upload supports at most ${String(maxFiles)} PDF files under field "files"`,
              ),
            );
            return;
          }
          next(new UploadRejectedError(400, 'INVALID_REQUEST', err.message));
          return;
        }

        next(err);
        return;
      }

      next();
    });
  };
}

/**
 * In-memory single-PDF Multer middleware for transient PO extraction (writes nothing to disk).
 */
export function createInMemoryPdfUploadMiddleware(options: {
  getMaxUploadSizeMb: () => number;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const maxBytes = options.getMaxUploadSizeMb() * 1024 * 1024;
    const rawContentLength = req.headers['content-length'];
    if (typeof rawContentLength === 'string') {
      const declaredLength = Number.parseInt(rawContentLength, 10);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes + 1_048_576) {
        next(
          new UploadRejectedError(
            413,
            'FILE_TOO_LARGE',
            `Uploaded file exceeds the ${String(options.getMaxUploadSizeMb())} MB limit`,
          ),
        );
        return;
      }
    }

    const upload = multer({
      storage: multer.memoryStorage(),
      limits: {
        fileSize: maxBytes,
        files: 1,
        fields: 5,
        fieldSize: 16 * 1024,
        parts: 6,
      },
      fileFilter: (_req, file, cb) => {
        if (!isPdfMimeAndExtension(file)) {
          cb(
            new UploadRejectedError(
              400,
              'INVALID_FILE_TYPE',
              'Only PDF uploads (.pdf with application/pdf MIME type) are accepted',
            ),
          );
          return;
        }
        cb(null, true);
      },
    }).single('file');

    upload(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            next(
              new UploadRejectedError(
                413,
                'FILE_TOO_LARGE',
                `Uploaded file exceeds the ${String(options.getMaxUploadSizeMb())} MB limit`,
              ),
            );
            return;
          }
          next(new UploadRejectedError(400, 'INVALID_UPLOAD', err.message));
          return;
        }
        next(err);
        return;
      }
      next();
    });
  };
}

/**
 * Promote a streamed .part upload file into a final server-generated UUID .pdf inside uploadDir.
 */
export function finalizeUploadedPdfPath(
  tempPath: string,
  uploadDir: string,
  runId: string,
): string {
  const resolvedUploadDir = path.resolve(uploadDir);
  mkdirSync(resolvedUploadDir, { recursive: true });

  const finalFilename = `${runId}-${randomUUID()}.pdf`;
  const finalPath = path.join(resolvedUploadDir, finalFilename);

  const realUploadDir = realpathSync(resolvedUploadDir);
  const realTempParent = realpathSync(path.dirname(tempPath));
  if (realTempParent !== realUploadDir) {
    safeUnlink(tempPath);
    throw new UploadRejectedError(400, 'INVALID_UPLOAD_PATH', 'Invalid temporary upload location');
  }

  renameSync(tempPath, finalPath);
  return finalPath;
}

/**
 * Load and validate the bundled scenario manifest from server/test-invoices/scenarios.json.
 */
export function loadSampleManifest(
  testInvoicesDir: string = DEFAULT_TEST_INVOICES_DIR,
): ScenarioManifestEntry[] {
  const manifestPath = path.join(testInvoicesDir, 'scenarios.json');
  if (!existsSync(manifestPath)) {
    return [];
  }
  const raw = readFileSync(manifestPath, 'utf8');
  return ScenarioManifestEntrySchema.array().parse(JSON.parse(raw));
}

/**
 * Look up a bundled sample entry by scenario_id (e.g. "1") or file_name (e.g. "scenario-1.pdf").
 */
export function resolveSampleEntry(
  sampleKey: string,
  testInvoicesDir: string = DEFAULT_TEST_INVOICES_DIR,
): { entry: ScenarioManifestEntry; relativePath: string } | null {
  const trimmed = sampleKey.trim();
  const entries = loadSampleManifest(testInvoicesDir);
  const found = entries.find(
    (item) => item.scenario_id === trimmed || item.file_name === trimmed,
  );
  if (!found) {
    return null;
  }

  const candidatePath = path.resolve(testInvoicesDir, found.file_name);
  if (!isWithinDir(candidatePath, testInvoicesDir) || !existsSync(candidatePath)) {
    return null;
  }

  return {
    entry: found,
    relativePath: path.relative(REPO_ROOT, candidatePath),
  };
}

/**
 * Remove upload-origin files inside env.uploadDir during demo reset.
 * Never deletes bundled sample or seed PDFs outside uploadDir.
 */
export function purgeUploadedFiles(uploadDir: string): number {
  const resolvedUploadDir = path.resolve(uploadDir);
  if (!existsSync(resolvedUploadDir)) {
    return 0;
  }

  const realUploadDir = realpathSync(resolvedUploadDir);
  let deleted = 0;

  for (const name of readdirSync(realUploadDir)) {
    if (name.startsWith('.')) {
      continue;
    }
    const target = path.join(realUploadDir, name);
    try {
      const st = statSync(target);
      if (st.isFile() && isWithinDir(target, realUploadDir)) {
        unlinkSync(target);
        deleted += 1;
      }
    } catch {
      // Ignore individual file removal failures during reset sweep
    }
  }

  return deleted;
}

/**
 * Sweep orphaned `.upload-*.part` temporary upload files inside uploadDir on startup recovery
 * and demo reset. Never deletes finalized PDFs, .gitkeep, or bundled sample/seed files.
 */
export function purgeOrphanedUploadParts(uploadDir: string): number {
  const resolvedUploadDir = path.resolve(uploadDir);
  if (!existsSync(resolvedUploadDir)) {
    return 0;
  }

  const realUploadDir = realpathSync(resolvedUploadDir);
  let deleted = 0;

  for (const name of readdirSync(realUploadDir)) {
    if (!name.startsWith('.upload-') || !name.endsWith('.part')) {
      continue;
    }
    const target = path.join(realUploadDir, name);
    try {
      const st = statSync(target);
      if (st.isFile() && isWithinDir(target, realUploadDir)) {
        unlinkSync(target);
        deleted += 1;
      }
    } catch {
      // Ignore individual temp-file removal failures during sweep
    }
  }

  return deleted;
}
