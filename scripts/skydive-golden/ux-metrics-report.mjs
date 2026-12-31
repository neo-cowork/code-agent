#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertAllowedArgs,
  getBooleanFlag,
  getSingleStringArg,
  parseRepeatedArgs,
  toPortablePath,
} from '../visual-review/visual-review-core.mjs';
import {
  computeUxMetrics,
  parseDefectsJsonl,
  renderUxMetricsMarkdown,
  sanitizeErrorMessage,
} from './skydive-golden-core.mjs';

const ALLOWED_ARGS = Object.freeze([
  'help',
  'receipts-dir',
  'defects-jsonl',
  'out-json',
  'out-md',
  'now',
  'format',
]);

function usage() {
  console.log(`Real-Device UX Metrics Dashboard Generator (Skydive Golden)

Usage:
  node scripts/skydive-golden/ux-metrics-report.mjs \\
    --receipts-dir <directory> [--defects-jsonl <path>] \\
    [--out-json <path>] [--out-md <path>] [--format markdown|json]

Options:
  --receipts-dir <dir>    Required directory containing skydive-golden-receipt*.json and optional *.jsonl defect logs.
  --defects-jsonl <path>  Optional explicit real-device defects JSONL file (overrides auto-discovery).
  --out-json <path>       Optional JSON dashboard output path.
  --out-md <path>         Optional Markdown dashboard output path.
  --now <iso-timestamp>   Optional reference timestamp for deterministic 48h SLA calculation.
  --format <markdown|json>
                          Stdout output format. Default: markdown.
  --help                  Show help.

Reads strictly real receipt and defect files. Empty directories honestly report "no data" / "N/A".`);
}

async function collectFilesWithinDir(rootDir, maxDepth = 2) {
  const realRoot = await fs.realpath(rootDir);
  const files = [];

  const walk = async (currentDir, depth) => {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const stat = await fs.lstat(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to read symbolic link inside receipts directory: ${entry.name}`);
      }
      const realFull = await fs.realpath(fullPath);
      const rel = path.relative(realRoot, realFull);
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(`File escapes receipts directory: ${entry.name}`);
      }
      if (stat.isDirectory()) {
        if (depth < maxDepth) await walk(fullPath, depth + 1);
      } else if (stat.isFile()) {
        files.push(fullPath);
      }
    }
  };

  await walk(rootDir, 0);
  return files.sort();
}

async function main() {
  const args = parseRepeatedArgs(process.argv.slice(2));
  assertAllowedArgs(args, ALLOWED_ARGS);
  if (getBooleanFlag(args, 'help', false)) {
    usage();
    return;
  }

  const receiptsDirArg = getSingleStringArg(args, 'receipts-dir');
  if (!receiptsDirArg) {
    throw new Error('--receipts-dir is required');
  }
  const format = (getSingleStringArg(args, 'format') ?? 'markdown').toLowerCase();
  if (format !== 'markdown' && format !== 'json') {
    throw new Error('--format must be markdown or json');
  }

  const receiptsDir = path.resolve(receiptsDirArg);
  const dirStat = await fs.lstat(receiptsDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`--receipts-dir must be an existing non-symlink directory: ${path.basename(receiptsDir)}`);
  }

  const discoveredFiles = await collectFilesWithinDir(receiptsDir, 2);
  const receiptFiles = discoveredFiles.filter((file) => {
    const base = path.basename(file);
    return base.startsWith('skydive-golden-receipt') && base.endsWith('.json');
  });

  const defectsJsonlArg = getSingleStringArg(args, 'defects-jsonl');
  const defectFiles = [];
  if (defectsJsonlArg) {
    const resolvedDefects = path.resolve(defectsJsonlArg);
    const stat = await fs.lstat(resolvedDefects);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`--defects-jsonl must be a regular non-symlink file: ${path.basename(resolvedDefects)}`);
    }
    defectFiles.push(resolvedDefects);
  } else {
    for (const file of discoveredFiles) {
      if (file.endsWith('.jsonl')) defectFiles.push(file);
    }
  }

  const receipts = [];
  for (const file of receiptFiles) {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    receipts.push(parsed);
  }

  const defects = [];
  for (const file of defectFiles) {
    const raw = await fs.readFile(file, 'utf8');
    defects.push(...parseDefectsJsonl(raw, path.basename(file)));
  }

  const nowIso = getSingleStringArg(args, 'now') ?? new Date().toISOString();
  const metrics = {
    ...computeUxMetrics({ receipts, defects, nowIso }),
    sources: {
      receiptsDir: toPortablePath(receiptsDir),
      receiptFiles: receiptFiles.map((file) => toPortablePath(file)),
      defectFiles: defectFiles.map((file) => toPortablePath(file)),
    },
  };

  const markdown = renderUxMetricsMarkdown(metrics);
  const outJsonArg = getSingleStringArg(args, 'out-json');
  if (outJsonArg) {
    const outJsonPath = path.resolve(outJsonArg);
    await fs.mkdir(path.dirname(outJsonPath), { recursive: true });
    await fs.writeFile(outJsonPath, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  }
  const outMdArg = getSingleStringArg(args, 'out-md');
  if (outMdArg) {
    const outMdPath = path.resolve(outMdArg);
    await fs.mkdir(path.dirname(outMdPath), { recursive: true });
    await fs.writeFile(outMdPath, markdown, 'utf8');
  }

  if (format === 'json') {
    console.log(JSON.stringify(metrics, null, 2));
  } else {
    process.stdout.write(markdown);
  }
}

main().catch((error) => {
  console.error(sanitizeErrorMessage(error));
  process.exitCode = 1;
});
