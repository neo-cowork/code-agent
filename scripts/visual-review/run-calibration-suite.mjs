#!/usr/bin/env node

import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  assertAllowedArgs,
  assertCompliantEnvironment,
  assertCompliantReviewerModel,
  getBooleanFlag,
  getSingleStringArg,
  parseRepeatedArgs,
  readRubric,
  sha256File,
  summarizeCalibrationResults,
  toPortablePath,
} from './visual-review-core.mjs';

const VALID_EXAMPLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ALLOWED_ARGS = Object.freeze([
  'help',
  'manifest',
  'rubric',
  'schema',
  'prompt',
  'out-dir',
  'model',
  'author-family',
  'binary',
  'timeout-ms',
  'min-recall',
  'require-extension-hits',
  'blind-copy',
  'dry-run',
]);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultManifestPath = path.join(scriptDir, 'calibration-examples', 'calibration-manifest.json');
const defaultRubricPath = path.join(scriptDir, 'rubric.json');
const defaultSchemaPath = path.join(scriptDir, 'vlm-review-output.schema.json');
const defaultPromptPath = path.join(scriptDir, 'vlm-review-prompt.md');
const reviewScriptPath = path.join(scriptDir, 'review-images-with-codex.mjs');

function usage() {
  console.log(`Run VLM visual review calibration suite against historical anti-examples & positive controls

Usage:
  # Offline manifest / rubric / schema / file-integrity verification:
  node scripts/visual-review/run-calibration-suite.mjs --dry-run \\
    [--manifest path/to/calibration-manifest.json]

  # Live batch run through review-images-with-codex.mjs:
  node scripts/visual-review/run-calibration-suite.mjs \\
    --out-dir /tmp/calib-run [--manifest path/to/calibration-manifest.json] \\
    --model gpt-5.4 --author-family google [--min-recall 0.7]

Options:
  --manifest <path>                       Default: scripts/visual-review/calibration-examples/calibration-manifest.json.
  --rubric <path>                         Default: scripts/visual-review/rubric.json.
  --schema <path>                         Default: scripts/visual-review/vlm-review-output.schema.json.
  --prompt <path>                         Default: scripts/visual-review/vlm-review-prompt.md.
  --out-dir <path>                        Output directory (required when not using --dry-run).
  --model <name>                          Codex model override (GLM forbidden).
  --author-family <google|openai|anthropic>
                                          Optional author family for cross-family check.
  --binary <path>                         Optional Codex binary override.
  --timeout-ms <number>                   Optional per-image timeout forwarded to reviewer.
  --min-recall <0..1>                     Optional minimum visually-detectable anti-example recall threshold.
  --no-require-extension-hits             Do not fail exit code if extension-required items miss VR-14/VR-15.
  --no-blind-copy                         Disable shuffled opaque blind paths (enabled by default).
  --dry-run                               Validate manifest, images, rubric/schema alignment without calling VLM.
  --help                                  Show help.`);
}

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

function shuffleItems(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function validateRubricAndSchemaAlignment(manifest, rubric, schema) {
  const rubricIds = rubric.items.map((item) => item.id);
  const rubricIdSet = new Set(rubricIds);
  const schemaEnum = schema?.properties?.items?.items?.properties?.rubricId?.enum;
  const schemaMin = schema?.properties?.items?.minItems;
  const schemaMax = schema?.properties?.items?.maxItems;

  if (!Array.isArray(schemaEnum)) {
    throw new Error('Schema missing items.items.properties.rubricId.enum');
  }
  if (schemaMin !== rubricIds.length || schemaMax !== rubricIds.length) {
    throw new Error(
      `Schema items min/max (${schemaMin}/${schemaMax}) does not match rubric length (${rubricIds.length})`,
    );
  }
  if (JSON.stringify(schemaEnum) !== JSON.stringify(rubricIds)) {
    throw new Error('Schema rubricId enum does not match rubric.json item IDs/order');
  }

  const positiveControls = manifest.examples.filter((example) => example.kind === 'positive-control');
  if (positiveControls.length < 1) {
    throw new Error('Calibration manifest must contain at least 1 positive-control example');
  }

  const missingIds = new Set();
  for (const example of manifest.examples) {
    for (const id of [
      ...(example.mustRedRubricIds ?? []),
      ...(example.suggestedExtensionRubricIds ?? []),
    ]) {
      if (!rubricIdSet.has(id)) {
        missingIds.add(id);
      }
    }
  }
  if (missingIds.size > 0) {
    throw new Error(
      `Manifest references rubric IDs absent from rubric.json: ${[...missingIds].sort().join(', ')}`,
    );
  }
  return { rubricIds };
}

async function resolveSafeContainedFile(rootDirReal, rootDir, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0') || path.isAbsolute(relPath)) {
    throw new Error(`Invalid calibration ${label}: "${String(relPath)}"`);
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`Calibration ${label} escapes manifest directory: "${relPath}"`);
  }
  const candidate = path.resolve(rootDir, normalized);
  const relBack = path.relative(rootDir, candidate);
  if (!relBack || relBack === '..' || relBack.startsWith(`..${path.sep}`) || path.isAbsolute(relBack)) {
    throw new Error(`Calibration ${label} escapes manifest directory: "${relPath}"`);
  }
  const stat = await fs.lstat(candidate);
  if (stat.isSymbolicLink()) {
    throw new Error(`Calibration ${label} must not be a symbolic link: "${relPath}"`);
  }
  const realCandidate = await fs.realpath(candidate);
  const realRel = path.relative(rootDirReal, realCandidate);
  if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
    throw new Error(`Calibration ${label} resolves outside manifest directory: "${relPath}"`);
  }
  if (!stat.isFile()) {
    throw new Error(`Calibration ${label} is not a regular file: "${relPath}"`);
  }
  return realCandidate;
}

function assertValidExampleId(id, seenIds) {
  if (typeof id !== 'string' || !VALID_EXAMPLE_ID_PATTERN.test(id) || id.includes('..')) {
    throw new Error(`Invalid calibration example id: "${String(id)}"`);
  }
  if (seenIds.has(id)) {
    throw new Error(`Duplicate calibration example id: "${id}"`);
  }
  seenIds.add(id);
}

async function main() {
  const args = parseRepeatedArgs(process.argv.slice(2));
  assertAllowedArgs(args, ALLOWED_ARGS);
  if (getBooleanFlag(args, 'help', false)) {
    usage();
    return;
  }

  const dryRun = getBooleanFlag(args, 'dry-run', false);
  const blindCopy = getBooleanFlag(args, 'blind-copy', true);
  const requireExtensionHits = getBooleanFlag(args, 'require-extension-hits', true);

  const manifestPath = path.resolve(getSingleStringArg(args, 'manifest') ?? defaultManifestPath);
  const rubricPath = path.resolve(getSingleStringArg(args, 'rubric') ?? defaultRubricPath);
  const schemaPath = path.resolve(getSingleStringArg(args, 'schema') ?? defaultSchemaPath);
  const promptPath = path.resolve(getSingleStringArg(args, 'prompt') ?? defaultPromptPath);
  const authorFamilyArg = getSingleStringArg(args, 'author-family');
  const modelArg = getSingleStringArg(args, 'model');
  const binaryArg = getSingleStringArg(args, 'binary');
  const timeoutArg = getSingleStringArg(args, 'timeout-ms');
  const outDirArg = getSingleStringArg(args, 'out-dir');
  const minRecallArg = getSingleStringArg(args, 'min-recall');

  const strictIdentity = authorFamilyArg !== null;
  assertCompliantEnvironment(process.env, {
    strictEndpoint: strictIdentity,
  });
  if (strictIdentity && !modelArg) {
    throw new Error(
      'Explicit CLI --model is required when --author-family is specified (environment variables cannot substitute for --model)',
    );
  }
  const requestedModel = modelArg ?? (process.env.VLM_REVIEW_MODEL || process.env.CODEX_MODEL || null);
  const compliance = assertCompliantReviewerModel({
    model: requestedModel,
    authorFamily: authorFamilyArg,
    gate: false,
    engine: 'codex',
    requireExplicitModel: strictIdentity,
  });

  const minRecall = minRecallArg === null ? null : Number(minRecallArg);
  if (minRecall !== null && (!Number.isFinite(minRecall) || minRecall < 0 || minRecall > 1)) {
    throw new Error('--min-recall must be a number between 0 and 1');
  }

  if (!dryRun && !outDirArg) {
    throw new Error('--out-dir is required unless --dry-run is specified');
  }

  const [manifestRaw, rubric, schemaRaw] = await Promise.all([
    fs.readFile(manifestPath, 'utf8'),
    readRubric(rubricPath),
    fs.readFile(schemaPath, 'utf8'),
  ]);
  const manifest = JSON.parse(manifestRaw);
  const schema = JSON.parse(schemaRaw);
  if (!Array.isArray(manifest.examples) || manifest.examples.length === 0) {
    throw new Error(`Calibration manifest has no examples: ${manifestPath}`);
  }

  const { rubricIds } = validateRubricAndSchemaAlignment(manifest, rubric, schema);
  const manifestDir = path.dirname(manifestPath);
  const manifestDirReal = await fs.realpath(manifestDir);
  const seenExampleIds = new Set();
  const verifiedExamples = [];
  for (const example of manifest.examples) {
    assertValidExampleId(example.id, seenExampleIds);
    const imagePath = await resolveSafeContainedFile(
      manifestDirReal,
      manifestDir,
      example.file,
      `example.file (${example.id})`,
    );
    const digest = await sha256File(imagePath);
    verifiedExamples.push({ example, imagePath, digest });
  }

  const portableManifestPath = toPortablePath(manifestPath);

  if (dryRun) {
    const dryRunReport = {
      dryRun: true,
      manifestPath: portableManifestPath,
      manifestVersion: manifest.version ?? null,
      rubricVersion: rubric.version ?? null,
      rubricItemCount: rubricIds.length,
      rubricIds,
      reviewerCompliance: compliance,
      totalExamples: verifiedExamples.length,
      countsByKind: verifiedExamples.reduce((acc, { example }) => {
        acc[example.kind] = (acc[example.kind] ?? 0) + 1;
        return acc;
      }, {}),
      examples: verifiedExamples.map(({ example, digest }) => ({
        id: example.id,
        kind: example.kind,
        file: example.file,
        sha256: digest.sha256,
        bytes: digest.bytes,
        mustRedRubricIds: example.mustRedRubricIds ?? [],
        mustRedMode: example.mustRedMode ?? 'none',
        suggestedExtensionRubricIds: example.suggestedExtensionRubricIds ?? [],
      })),
    };
    console.log(JSON.stringify(dryRunReport, null, 2));
    return;
  }

  const outDir = path.resolve(outDirArg);
  await fs.mkdir(outDir, { recursive: true });
  const blindDir = blindCopy
    ? await fs.mkdtemp(path.join(os.tmpdir(), 'vlm-eval-'))
    : null;

  const executionQueue = blindCopy ? shuffleItems(verifiedExamples) : verifiedExamples;
  const resultsById = new Map();
  const failures = [];
  try {
    for (let index = 0; index < executionQueue.length; index += 1) {
      const { example, imagePath } = executionQueue[index];
      const opaqueToken = `sample-${String(index + 1).padStart(2, '0')}-${crypto.randomBytes(4).toString('hex')}`;

      let targetImage = imagePath;
      let childOut = path.join(outDir, `${example.id}.json`);
      let childRawOut = path.join(outDir, `${example.id}.raw.jsonl`);

      if (blindDir) {
        // Keep ALL paths passed to child/Codex CLI completely opaque (image, out, raw-out, codex-last).
        targetImage = path.join(blindDir, `${opaqueToken}${path.extname(imagePath)}`);
        childOut = path.join(blindDir, `${opaqueToken}.json`);
        childRawOut = path.join(blindDir, `${opaqueToken}.raw.jsonl`);
        await fs.copyFile(imagePath, targetImage);
      }

      const childArgs = [
        reviewScriptPath,
        '--mode',
        example.mode ?? 'single',
        '--image',
        targetImage,
        '--out',
        childOut,
        '--raw-out',
        childRawOut,
        '--rubric',
        rubricPath,
        '--schema',
        schemaPath,
        '--prompt',
        promptPath,
        ...(compliance.explicitModel ? ['--model', compliance.explicitModel] : []),
        ...(compliance.authorFamily ? ['--author-family', compliance.authorFamily] : []),
        ...(binaryArg ? ['--binary', binaryArg] : []),
        ...(timeoutArg !== null ? ['--timeout-ms', timeoutArg] : []),
      ];

      const runResult = await runNode(childArgs);
      if (runResult.code !== 0) {
        failures.push({
          id: example.id,
          exitCode: runResult.code,
          error: (runResult.stderr || runResult.stdout).trim(),
        });
        continue;
      }

      const review = JSON.parse(await fs.readFile(childOut, 'utf8'));
      if (blindDir) {
        const finalOut = path.resolve(outDir, `${example.id}.json`);
        const finalRawOut = path.resolve(outDir, `${example.id}.raw.jsonl`);
        if (path.dirname(finalOut) !== outDir || path.dirname(finalRawOut) !== outDir) {
          throw new Error(`Refusing to write calibration output outside outDir for "${example.id}"`);
        }
        await fs.writeFile(finalOut, `${JSON.stringify(review, null, 2)}\n`, 'utf8');
        await fs.copyFile(childRawOut, finalRawOut);
      }
      resultsById.set(example.id, review);
    }
  } finally {
    if (blindDir) {
      await fs.rm(blindDir, { recursive: true, force: true });
    }
  }

  const summary = summarizeCalibrationResults(manifest, resultsById);
  const recallPassed = minRecall === null || summary.antiExamples.recall >= minRecall;
  const extensionGatePassed = !requireExtensionHits || summary.requiredExtensionPassed;
  const passed = failures.length === 0
    && summary.zeroFalsePositivePassed
    && recallPassed
    && extensionGatePassed;

  const report = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    manifestPath: portableManifestPath,
    rubricVersion: rubric.version ?? null,
    rubricItemCount: rubricIds.length,
    blindCopy,
    requireExtensionHits,
    reviewerCompliance: compliance,
    minRecall,
    passed,
    executionFailures: failures,
    ...summary,
  };

  const summaryPath = path.join(outDir, 'calibration-summary.json');
  await fs.writeFile(summaryPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`Calibration summary: ${summaryPath}`);
  console.log(
    `Visual anti-examples recall: ${summary.antiExamples.detected}/${summary.antiExamples.total} `
    + `(${(summary.antiExamples.recall * 100).toFixed(1)}%) | `
    + `All anti-examples (incl. boundary): ${summary.allAntiExamples.detected}/${summary.allAntiExamples.total} `
    + `(${(summary.allAntiExamples.recall * 100).toFixed(1)}%) | `
    + `Positive controls FP: ${summary.positiveControls.falsePositives}/${summary.positiveControls.total} | `
    + `VR-14/VR-15 hits: ${summary.extensionRubricCoverage.hit}/${summary.extensionRubricCoverage.targeted} `
    + `(required ${summary.extensionRubricCoverage.requiredHit}/${summary.extensionRubricCoverage.requiredTotal})`,
  );

  if (!passed) {
    if (failures.length > 0) {
      console.error(`[CALIBRATION] FAILED: ${failures.length} reviewer invocation(s) failed`);
    }
    if (!summary.positiveControls.present) {
      console.error('[CALIBRATION] FAILED: manifest has 0 positive-control examples');
    } else if (!summary.zeroFalsePositivePassed) {
      console.error(
        `[CALIBRATION] FAILED: positive control false positives=${summary.positiveControls.falsePositives} (must be 0)`,
      );
    }
    if (!extensionGatePassed) {
      console.error(
        `[CALIBRATION] FAILED: required extension rubrics (VR-14/VR-15) hit `
        + `${summary.extensionRubricCoverage.requiredHit}/${summary.extensionRubricCoverage.requiredTotal}`,
      );
    }
    if (!recallPassed) {
      console.error(
        `[CALIBRATION] FAILED: visual anti-example recall ${(summary.antiExamples.recall * 100).toFixed(1)}% < min ${(minRecall * 100).toFixed(1)}%`,
      );
    }
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
