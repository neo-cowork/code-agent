#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isMaskPixel, listPngFiles, readRubric } from '../visual-review-core.mjs';

const require = createRequire(import.meta.url);
const { PNG } = require('playwright-core/lib/utilsBundle');

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAX_FILE_BYTES = 220 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = Math.floor(1.8 * 1024 * 1024);

const ALLOWED_COVERAGE = new Set([
  'direct',
  'partial-or-extension-needed',
  'deterministic-gate-primary',
  'control-pass',
]);

const ALLOWED_MUST_RED_MODES = new Set([
  'any',
  'all',
  'extension-required',
  'deterministic-primary',
  'none',
]);

export async function validateCalibrationGallery({
  galleryDir = scriptDir,
  manifestPath = path.join(galleryDir, 'calibration-manifest.json'),
  rubricPath = path.join(galleryDir, '..', 'rubric.json'),
} = {}) {
  const [manifestRaw, rubric, actualPngPaths] = await Promise.all([
    fs.readFile(manifestPath, 'utf8'),
    readRubric(rubricPath),
    listPngFiles(galleryDir),
  ]);

  const manifest = JSON.parse(manifestRaw);
  const errors = [];

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('calibration-manifest.json must be a JSON object');
  }
  if (manifest.maskColorHex !== '#FF00FF') {
    errors.push(`maskColorHex must be "#FF00FF", got ${JSON.stringify(manifest.maskColorHex)}`);
  }
  if (!Array.isArray(manifest.examples) || manifest.examples.length !== 11) {
    errors.push(`Expected 11 calibration examples (10 anti-examples + 1 positive control), got ${manifest.examples?.length}`);
  }

  const maxFileBytes = manifest.limits?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = manifest.limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  if (maxFileBytes > DEFAULT_MAX_FILE_BYTES) {
    errors.push(`limits.maxFileBytes (${maxFileBytes}) exceeds 220 KB ceiling (${DEFAULT_MAX_FILE_BYTES})`);
  }
  if (maxTotalBytes > DEFAULT_MAX_TOTAL_BYTES) {
    errors.push(`limits.maxTotalBytes (${maxTotalBytes}) exceeds 1.8 MB ceiling (${DEFAULT_MAX_TOTAL_BYTES})`);
  }

  const rubricIds = new Set(rubric.items.map((item) => item.id));
  const manifestFiles = new Set();
  const seenIds = new Set();
  let totalBytes = 0;
  let antiExampleCount = 0;
  let positiveControlCount = 0;
  const fileStats = [];

  for (const example of manifest.examples ?? []) {
    if (!example.id || typeof example.id !== 'string') {
      errors.push('Example is missing string id');
      continue;
    }
    if (seenIds.has(example.id)) {
      errors.push(`Duplicate example id: ${example.id}`);
    }
    seenIds.add(example.id);

    if (!example.file || typeof example.file !== 'string' || !example.file.endsWith('.png')) {
      errors.push(`${example.id}: invalid PNG filename`);
      continue;
    }
    if (manifestFiles.has(example.file)) {
      errors.push(`Duplicate example file: ${example.file}`);
    }
    manifestFiles.add(example.file);

    if (example.mode !== 'single' && example.mode !== 'triptych') {
      errors.push(`${example.id}: invalid mode ${JSON.stringify(example.mode)}`);
    }
    if (example.expectedVerdict !== 'FAIL' && example.expectedVerdict !== 'PASS') {
      errors.push(`${example.id}: expectedVerdict must be FAIL or PASS`);
    }
    if (typeof example.expectedRecommendHumanOpen !== 'boolean') {
      errors.push(`${example.id}: expectedRecommendHumanOpen must be boolean`);
    }
    if ((example.expectedVerdict === 'FAIL') !== example.expectedRecommendHumanOpen) {
      errors.push(`${example.id}: expectedVerdict (${example.expectedVerdict}) disagrees with expectedRecommendHumanOpen (${example.expectedRecommendHumanOpen})`);
    }
    if (example.expectedVerdict === 'FAIL') antiExampleCount += 1;
    else positiveControlCount += 1;

    if (!ALLOWED_COVERAGE.has(example.rubric20260901Coverage)) {
      errors.push(`${example.id}: invalid rubric20260901Coverage ${JSON.stringify(example.rubric20260901Coverage)}`);
    }
    if (!ALLOWED_MUST_RED_MODES.has(example.mustRedMode)) {
      errors.push(`${example.id}: invalid mustRedMode ${JSON.stringify(example.mustRedMode)}`);
    }

    if (!Array.isArray(example.mustRedRubricIds)) {
      errors.push(`${example.id}: mustRedRubricIds must be an array`);
    } else {
      if (example.rubric20260901Coverage === 'direct' && example.mustRedRubricIds.length === 0) {
        errors.push(`${example.id}: direct-coverage FAIL example must specify at least one mustRedRubricIds`);
      }
      if (example.expectedVerdict === 'PASS' && example.mustRedRubricIds.length !== 0) {
        errors.push(`${example.id}: PASS control must have empty mustRedRubricIds`);
      }
      for (const id of example.mustRedRubricIds) {
        if (!rubricIds.has(id)) {
          errors.push(`${example.id}: mustRedRubricId ${id} does not exist in rubric.json`);
        }
      }
    }

    const gates = example.deterministicGates;
    if (
      !gates || typeof gates !== 'object' || Array.isArray(gates)
      || !Array.isArray(gates.existing) || !Array.isArray(gates.planned)
      || (gates.existing.length + gates.planned.length === 0)
    ) {
      errors.push(`${example.id}: deterministicGates must have { existing: string[], planned: string[] } with at least one entry`);
    }
    if (!example.sourceRelPath || typeof example.sourceRelPath !== 'string') {
      errors.push(`${example.id}: missing sourceRelPath`);
    }

    const filePath = path.join(galleryDir, example.file);
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      errors.push(`${example.id}: missing PNG file ${example.file}`);
      continue;
    }

    totalBytes += stat.size;
    if (stat.size > maxFileBytes) {
      errors.push(`${example.file}: size ${stat.size} bytes exceeds limit ${maxFileBytes} bytes`);
    }

    const buffer = await fs.readFile(filePath);
    const png = PNG.sync.read(buffer);

    if (example.crop) {
      if (png.width !== example.crop.width || png.height !== example.crop.height) {
        errors.push(
          `${example.file}: dimensions ${png.width}x${png.height} do not match manifest crop ${example.crop.width}x${example.crop.height}`,
        );
      }
    }

    let maskedPixels = 0;
    if (!Array.isArray(example.masks) || example.masks.length === 0) {
      errors.push(`${example.id}: expected at least one #FF00FF mask rect`);
    } else {
      for (const rect of example.masks) {
        if (
          !rect
          || !Number.isInteger(rect.x)
          || !Number.isInteger(rect.y)
          || !Number.isInteger(rect.width)
          || !Number.isInteger(rect.height)
          || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
          || rect.x + rect.width > png.width || rect.y + rect.height > png.height
        ) {
          errors.push(`${example.file}: mask rect out of bounds ${JSON.stringify(rect)}`);
          continue;
        }
        // Scan 100% of pixels inside the mask rect to guarantee bit-exact #FF00FF
        let badPixel = null;
        for (let y = rect.y; y < rect.y + rect.height && !badPixel; y += 1) {
          const rowOffset = y * png.width * 4;
          for (let x = rect.x; x < rect.x + rect.width; x += 1) {
            const offset = rowOffset + x * 4;
            if (!isMaskPixel(png.data, offset)) {
              badPixel = {
                x,
                y,
                r: png.data[offset],
                g: png.data[offset + 1],
                b: png.data[offset + 2],
              };
              break;
            }
            maskedPixels += 1;
          }
        }
        if (badPixel) {
          errors.push(
            `${example.file}: pixel (${badPixel.x},${badPixel.y}) inside mask rect is not exact #FF00FF (got rgb(${badPixel.r},${badPixel.g},${badPixel.b}))`,
          );
        }
      }
    }

    fileStats.push({
      file: example.file,
      bytes: stat.size,
      width: png.width,
      height: png.height,
      maskedPixels,
    });
  }

  if (antiExampleCount !== 10 || positiveControlCount !== 1) {
    errors.push(`Expected 10 FAIL anti-examples and 1 PASS control, got ${antiExampleCount} FAIL / ${positiveControlCount} PASS`);
  }
  if (totalBytes > maxTotalBytes) {
    errors.push(`Total PNG size ${totalBytes} bytes exceeds limit ${maxTotalBytes} bytes`);
  }

  const actualBasenames = new Set(actualPngPaths.map((filePath) => path.basename(filePath)));
  for (const actualFile of actualBasenames) {
    if (!manifestFiles.has(actualFile)) {
      errors.push(`Unreferenced PNG in gallery directory: ${actualFile}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    totalBytes,
    antiExampleCount,
    positiveControlCount,
    fileStats,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await validateCalibrationGallery();
  if (!result.ok) {
    console.error('[calibration-examples] FAIL');
    for (const error of result.errors) console.error(`  - ${error}`);
    process.exitCode = 1;
  } else {
    const totalMasked = result.fileStats.reduce((sum, item) => sum + item.maskedPixels, 0);
    console.log(
      `[calibration-examples] PASS (${result.antiExampleCount} anti-examples + ${result.positiveControlCount} control, total ${(result.totalBytes / 1024).toFixed(1)} KB, ${totalMasked.toLocaleString()} exact #FF00FF pixels)`,
    );
  }
}
