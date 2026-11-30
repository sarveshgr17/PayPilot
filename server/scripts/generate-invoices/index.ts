import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GroundTruthEntry, ScenarioManifestEntry } from '@paypilot/shared';
import { REPO_ROOT } from '../../src/config/env.js';
import { renderDigitalInvoicePdf, renderImageOnlyPdf } from './layouts.js';
import { renderScannedInvoicePng } from './scanned-renderer.js';
import {
  buildTestPackSpecs,
  toGroundTruthEntry,
  toScenarioManifestEntry,
} from './scenarios.js';
import { generateV11TestPack } from './po-pack.js';

export const DEFAULT_TEST_INVOICES_DIR = path.join(
  REPO_ROOT,
  'server',
  'test-invoices',
);

export interface GeneratedFileChecksum {
  file_name: string;
  sha256: string;
  bytes: number;
}

export interface GenerateTestPackResult {
  outputDir: string;
  files: GeneratedFileChecksum[];
  groundTruth: GroundTruthEntry[];
  scenarios: ScenarioManifestEntry[];
}

function sha256Hex(buffer: Buffer | string): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Generate all 10 deterministic test PDFs, ground_truth.json, and scenarios.json
 * into the target directory and return SHA-256 checksums for every artifact.
 */
export async function generateTestPack(
  outputDir: string = DEFAULT_TEST_INVOICES_DIR,
): Promise<GenerateTestPackResult> {
  mkdirSync(outputDir, { recursive: true });

  const specs = buildTestPackSpecs();
  const files: GeneratedFileChecksum[] = [];
  const groundTruth: GroundTruthEntry[] = [];
  const scenarios: ScenarioManifestEntry[] = [];

  for (const spec of specs) {
    const pdfBuffer =
      spec.layout === 'scanned_image_only'
        ? await renderImageOnlyPdf(renderScannedInvoicePng(spec))
        : await renderDigitalInvoicePdf(spec);

    const pdfPath = path.join(outputDir, spec.file_name);
    writeFileSync(pdfPath, pdfBuffer);

    files.push({
      file_name: spec.file_name,
      sha256: sha256Hex(pdfBuffer),
      bytes: pdfBuffer.length,
    });

    groundTruth.push(toGroundTruthEntry(spec));
    scenarios.push(toScenarioManifestEntry(spec));
  }

  const groundTruthJson = `${JSON.stringify(groundTruth, null, 2)}\n`;
  const groundTruthPath = path.join(outputDir, 'ground_truth.json');
  writeFileSync(groundTruthPath, groundTruthJson, 'utf8');
  files.push({
    file_name: 'ground_truth.json',
    sha256: sha256Hex(groundTruthJson),
    bytes: Buffer.byteLength(groundTruthJson, 'utf8'),
  });

  const scenariosJson = `${JSON.stringify(scenarios, null, 2)}\n`;
  const scenariosPath = path.join(outputDir, 'scenarios.json');
  writeFileSync(scenariosPath, scenariosJson, 'utf8');
  files.push({
    file_name: 'scenarios.json',
    sha256: sha256Hex(scenariosJson),
    bytes: Buffer.byteLength(scenariosJson, 'utf8'),
  });

  return {
    outputDir,
    files,
    groundTruth,
    scenarios,
  };
}

const isCliEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntry) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--v1_1')) {
    generateV11TestPack()
      .then((result) => {
        console.info(
          `[generate-invoices] Generated V1.1 artifacts in ${result.outputDir}`,
        );
        for (const file of result.files) {
          console.info(
            `  - ${file.file_name} (${String(file.bytes)} bytes, sha256=${file.sha256})`,
          );
        }
      })
      .catch((err: unknown) => {
        console.error('[generate-invoices] V1.1 generation failed:', err);
        process.exit(1);
      });
  } else {
    generateTestPack()
      .then((result) => {
        console.info(
          `[generate-invoices] Generated ${String(result.scenarios.length)} PDFs + manifests in ${result.outputDir}`,
        );
        for (const file of result.files) {
          console.info(
            `  - ${file.file_name} (${String(file.bytes)} bytes, sha256=${file.sha256})`,
          );
        }
      })
      .catch((err: unknown) => {
        console.error('[generate-invoices] Failed:', err);
        process.exit(1);
      });
  }
}
