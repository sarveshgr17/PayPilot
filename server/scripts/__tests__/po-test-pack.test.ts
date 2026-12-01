import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/config/env.js';
import { SEED_VENDORS } from '../../src/db/seed-data.js';
import {
  normalizeVendorName,
  tokenAwareLevenshteinSimilarity,
} from '../../src/services/vendor-similarity.js';
import {
  generateV11TestPack,
  V11_CLEAN_PO_SPEC,
  V11_INCOMPLETE_PO_SPEC,
} from '../generate-invoices/po-pack.js';

const EXPECTED_V1_HASHES: Record<string, string> = {
  'scenario-1.pdf': 'c71897c1e881a273355a7bf93a53d247d34bfbb8ede0cb6e89e19e022e266f2d',
  'scenario-2.pdf': 'a9782c91910300e9343093eba1aed39f055943176c5552dc0b35401d329def51',
  'scenario-3.pdf': 'b428ae75dd78cf91b8e885391a78f9b651bb84fbd37e0ac0ac21f78ec337a1b1',
  'scenario-4a.pdf': 'e086624dbfc35ae29760844e603dc931377ea90d20b167bd745f3d278a1688c7',
  'scenario-4b.pdf': '7324a19e6cfab45d0b644635bd0a13cd2956857f25d3296061d599bff219bc17',
  'scenario-4c.pdf': '08b39c75a30577a063be4c5aaf7b46aa4c118835170d1aa028936af9d297dae1',
  'scenario-5.pdf': '24d3da2843c073d4f7d8495e99141ca805f311f55bf581c9c5449a34aa9bd01f',
  'scenario-6.pdf': '6d4ad2381783cabe0ddd878c2cd3ca385d9caea24987e2cc927852d27668c134',
  'scenario-7.pdf': '4f2427ec93444cac73443d9a6251d02e6f2c8f9afab3076e3e3602515ef1690c',
  'scenario-8.pdf': '6cb9c4c83550a2b820e9154290fbdaf695d041bb76c334635f9522bb874c4c79',
  'scenarios.json': '813af1179257a5d6b02a00d9ee856785c2bdaaef0892e94ff70e51a8e9706ed6',
  'ground_truth.json': 'e7ab7da4762bc037fe1e7ac51b585cd77f57462704188de0a4459733dc8ef343',
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('V1.1 isolated PO test pack', () => {
  it('generates byte-for-byte deterministic V1.1 artifacts matching committed files without modifying V1 hashes', async () => {
    const v1Dir = path.join(REPO_ROOT, 'server', 'test-invoices');
    const v11Dir = path.join(v1Dir, 'v1_1');

    // Regenerate twice in temp directories and compare hashes with committed v1_1/ files
    const tmpA = mkdtempSync(path.join(tmpdir(), 'v11-pack-a-'));
    const tmpB = mkdtempSync(path.join(tmpdir(), 'v11-pack-b-'));
    tempDirs.push(tmpA, tmpB);

    const resA = await generateV11TestPack(tmpA);
    const resB = await generateV11TestPack(tmpB);
    expect(resA.files).toEqual(resB.files);

    for (const entry of resA.files) {
      const committedPath = path.join(v11Dir, entry.file_name);
      expect(existsSync(committedPath)).toBe(true);
      const committedHash = createHash('sha256')
        .update(readFileSync(committedPath))
        .digest('hex');
      expect(committedHash).toBe(entry.sha256);
    }

    // Confirm all 12 protected V1 fixture files retain exact baseline SHA-256 checksums
    for (const [fileName, expectedSha] of Object.entries(EXPECTED_V1_HASHES)) {
      const filePath = path.join(v1Dir, fileName);
      const actualSha = createHash('sha256').update(readFileSync(filePath)).digest('hex');
      expect(actualSha).toBe(expectedSha);
    }
  });

  it('uses fictional vendors distinct from all seeded vendors', () => {
    const candidateNames = [V11_CLEAN_PO_SPEC.vendor_name, V11_INCOMPLETE_PO_SPEC.vendor_name];
    for (const rawName of candidateNames) {
      const norm = normalizeVendorName(rawName);
      for (const seeded of SEED_VENDORS) {
        expect(tokenAwareLevenshteinSimilarity(norm, seeded.normalized_name)).toBeLessThan(0.65);
        for (const alias of seeded.aliases) {
          expect(
            tokenAwareLevenshteinSimilarity(norm, normalizeVendorName(alias)),
          ).toBeLessThan(0.65);
        }
      }
    }
  });
});
