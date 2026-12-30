import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateCalibrationGallery } from '../../scripts/visual-review/calibration-examples/validate-calibration-examples.mjs';

const require = createRequire(import.meta.url);
const { PNG } = require('playwright-core/lib/utilsBundle');

const repoRoot = path.resolve(import.meta.dirname, '../..');
const galleryDir = path.join(repoRoot, 'scripts/visual-review/calibration-examples');
const rubricPath = path.join(repoRoot, 'scripts/visual-review/rubric.json');

describe('visual review calibration examples gallery', () => {
  it('passes manifest, file existence, byte budget, full-pixel #FF00FF mask, and rubric ID checks', async () => {
    const result = await validateCalibrationGallery({ galleryDir, rubricPath });

    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.antiExampleCount).toBe(10);
    expect(result.positiveControlCount).toBe(1);
    expect(result.totalBytes).toBeLessThan(Math.floor(1.8 * 1024 * 1024));
    for (const stat of result.fileStats) {
      expect(stat.bytes).toBeLessThanOrEqual(220 * 1024);
      expect(stat.maskedPixels).toBeGreaterThan(0);
    }
  });

  it('rejects dangling PNG files, unknown rubric IDs, and corrupted interior mask pixels', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'calib-gallery-test-'));
    try {
      const manifestRaw = await fs.readFile(path.join(galleryDir, 'calibration-manifest.json'), 'utf8');
      const manifest = JSON.parse(manifestRaw);
      for (const example of manifest.examples) {
        await fs.copyFile(path.join(galleryDir, example.file), path.join(tmpDir, example.file));
      }
      // 1) Inject an unreferenced PNG
      await fs.copyFile(
        path.join(galleryDir, manifest.examples[0].file),
        path.join(tmpDir, '99-dangling-orphan.png'),
      );
      // 2) Inject an invalid rubric ID
      manifest.examples[1].mustRedRubricIds = ['VR-99'];
      // 3) Corrupt a single non-corner, non-center interior pixel inside mask rect
      const targetExample = manifest.examples[0];
      const targetPath = path.join(tmpDir, targetExample.file);
      const png = PNG.sync.read(await fs.readFile(targetPath));
      const rect = targetExample.masks[0];
      const badX = rect.x + 3;
      const badY = rect.y + 3;
      const offset = (badY * png.width + badX) * 4;
      png.data[offset] = 254;
      png.data[offset + 1] = 1;
      png.data[offset + 2] = 254;
      await fs.writeFile(targetPath, PNG.sync.write(png));

      const mutatedManifestPath = path.join(tmpDir, 'calibration-manifest.json');
      await fs.writeFile(mutatedManifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      const result = await validateCalibrationGallery({
        galleryDir: tmpDir,
        manifestPath: mutatedManifestPath,
        rubricPath,
      });

      expect(result.ok).toBe(false);
      expect(result.errors.some((e: string) => e.includes('99-dangling-orphan.png'))).toBe(true);
      expect(result.errors.some((e: string) => e.includes('VR-99'))).toBe(true);
      expect(result.errors.some((e: string) => e.includes(`(${badX},${badY})`))).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
