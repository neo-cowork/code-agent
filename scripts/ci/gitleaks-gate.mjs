#!/usr/bin/env node
/**
 * Fail-closed commit & PR secret + sensitivity-marker gate backed by gitleaks.
 *
 * Invariants:
 * - Credential detection delegates exclusively to gitleaks (no hand-written secret regexes).
 * - Explicit sensitivity markers remain enforced.
 * - Only findings intersecting newly added (+) lines block commits/PRs, so cleanup commits
 *   that delete or replace pre-existing secrets/markers are never blocked.
 * - Hunk line counts are tracked strictly so body lines like `+++ ...` are never dropped.
 * - `a/` / `b/` diff prefixes are stripped exactly once so `a/key.txt` and `key.txt` never collide.
 * - Trusted allowlists (.gitleaks.toml / .gitleaksignore) are loaded strictly from the
 *   trusted base git ref, never from the candidate working tree, index, or PR head.
 * - Staged/diff dotfiles (.gitleaks.toml / .gitleaksignore / gitleaks.toml, case-insensitive)
 *   are renamed in the temp scan directory so gitleaks never auto-loads candidate allowlists.
 * - Inline `gitleaks:allow` comments are ignored (--ignore-gitleaks-allow).
 * - Blocked output prints ONLY `RuleID File:Line`, never secret plaintext.
 * - Fail-closed (exit 2) if gitleaks is missing, unreadable, or exits with a tool error.
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync, spawnSync } from 'node:child_process';

const SENSITIVE_MARKERS = [
  '\u516c\u53f8\u673a\u5bc6',
  '\u5ba2\u6237\u9690\u79c1',
  '\u4e25\u7981\u5916\u4f20',
];
const GITLEAKS_CONFIG_NAMES = new Set(['.gitleaks.toml', '.gitleaksignore', 'gitleaks.toml']);
const DIFF_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export class ScanUnavailableError extends Error {}

export function findGitleaks(env = process.env) {
  const explicit = env.GITLEAKS_BIN || env.SHIP_GITLEAKS_BIN || '';
  if (explicit) {
    if (isExecutable(explicit)) return explicit;
    throw new ScanUnavailableError('configured GITLEAKS_BIN is not executable');
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local/bin/gitleaks'),
    '/opt/homebrew/bin/gitleaks',
    '/usr/local/bin/gitleaks',
  ];
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, 'gitleaks'));
  }
  for (const cand of candidates) {
    if (isExecutable(cand)) return cand;
  }
  throw new ScanUnavailableError('gitleaks binary not found');
}

function isExecutable(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function safeRelPath(raw) {
  const cleaned = String(raw || '').trim();
  const parts = cleaned.split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..');
  return parts.length ? parts.join('/') : 'unknown';
}

function stripDiffPrefix(raw, prefix) {
  let cleaned = String(raw || '').trim();
  if (cleaned.startsWith(prefix)) cleaned = cleaned.slice(prefix.length);
  return safeRelPath(cleaned);
}

function stageRelPath(logicalRel) {
  return logicalRel
    .split('/')
    .map((seg) => (GITLEAKS_CONFIG_NAMES.has(seg.toLowerCase()) ? `__glcfg__${seg}` : seg))
    .join('/');
}

export function parseUnifiedDiff(diffText) {
  /** @type {Map<string, Map<number, string>>} */
  const files = new Map();
  /** @type {Map<string, Set<number>>} */
  const addedLines = new Map();
  let curNew = null;
  let newLine = 0;
  let oldRem = 0;
  let newRem = 0;
  let inHunk = false;

  const setLine = (rel, lineno, text, isAdded) => {
    let map = files.get(rel);
    if (!map) {
      map = new Map();
      files.set(rel, map);
    }
    map.set(lineno, text);
    if (isAdded) {
      let set = addedLines.get(rel);
      if (!set) {
        set = new Set();
        addedLines.set(rel, set);
      }
      set.add(lineno);
    }
  };

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (inHunk) {
      if (rawLine.startsWith('+') && newRem > 0) {
        if (curNew) setLine(curNew, newLine, rawLine.slice(1), true);
        newLine += 1;
        newRem -= 1;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (rawLine.startsWith('-') && oldRem > 0) {
        oldRem -= 1;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (rawLine.startsWith(' ') && oldRem > 0 && newRem > 0) {
        if (curNew) setLine(curNew, newLine, rawLine.slice(1), false);
        oldRem -= 1;
        newRem -= 1;
        newLine += 1;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (rawLine.startsWith('\\')) continue;
      inHunk = false;
    }

    const hdr = DIFF_HEADER_RE.exec(rawLine);
    if (hdr) {
      curNew = safeRelPath(hdr[2]);
      inHunk = false;
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim();
      curNew = target === '/dev/null' ? null : stripDiffPrefix(target, 'b/');
      continue;
    }
    if (rawLine.startsWith('--- ')) {
      continue;
    }
    const hunk = HUNK_RE.exec(rawLine);
    if (hunk) {
      oldRem = hunk[2] !== undefined ? Number.parseInt(hunk[2], 10) : 1;
      newLine = Number.parseInt(hunk[3], 10);
      newRem = hunk[4] !== undefined ? Number.parseInt(hunk[4], 10) : 1;
      inHunk = oldRem > 0 || newRem > 0;
      continue;
    }
  }
  return { files, addedLines };
}

function materializeLines(lineMap) {
  if (!lineMap.size) return '';
  let maxLn = 0;
  for (const ln of lineMap.keys()) {
    if (ln > maxLn) maxLn = ln;
  }
  const buf = new Array(maxLn).fill('');
  for (const [ln, txt] of lineMap.entries()) {
    if (ln >= 1) buf[ln - 1] = txt;
  }
  return `${buf.join('\n')}\n`;
}

function readTrustedBlob(repo, trustedRef, relPath) {
  const ls = spawnSync(
    'git',
    ['-C', repo, '--literal-pathspecs', 'ls-tree', '-z', trustedRef, '--', relPath],
    { timeout: 15000 },
  );
  if (ls.error) throw new ScanUnavailableError(`git ls-tree failed for ${relPath}: ${ls.error.message}`);
  if (ls.status !== 0 || !ls.stdout || ls.stdout.length === 0) return null;
  const header = ls.stdout.subarray(0, 12).toString('utf8');
  if (!header.startsWith('100644 blob ') && !header.startsWith('100755 blob ')) {
    throw new ScanUnavailableError(`untrusted non-regular ${relPath} on ${trustedRef}`);
  }
  const blob = spawnSync(
    'git',
    ['-C', repo, 'cat-file', 'blob', `${trustedRef}:${relPath}`],
    { timeout: 15000, maxBuffer: 10 * 1024 * 1024 },
  );
  if (blob.error || blob.status !== 0) {
    throw new ScanUnavailableError(`failed reading ${trustedRef}:${relPath}`);
  }
  return blob.stdout;
}

function intersectsAdded(addedLines, file, startLine, endLine) {
  const set = addedLines.get(file);
  if (!set || set.size === 0) return false;
  const hi = Math.max(startLine, endLine || startLine);
  for (let ln = startLine; ln <= hi; ln += 1) {
    if (set.has(ln)) return true;
  }
  return false;
}

function checkMarkers(items, addedLines) {
  const hits = [];
  for (const [rel, text] of items.entries()) {
    const added = addedLines.get(rel);
    if (!added || added.size === 0) continue;
    const lines = text.split('\n');
    for (const ln of added) {
      const line = lines[ln - 1] ?? '';
      if (SENSITIVE_MARKERS.some((mark) => line.includes(mark))) {
        hits.push({ rule: 'sensitive-marker', file: rel, line: ln });
      }
    }
  }
  return hits;
}

export function formatFindings(findings, limit = 10) {
  const dedup = new Map();
  for (const f of findings) {
    const key = `${f.rule}\0${f.file}\0${f.line}`;
    if (!dedup.has(key)) dedup.set(key, f);
  }
  const sorted = [...dedup.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
  );
  const shown = sorted.slice(0, limit).map((f) => `${f.rule} ${f.file}:${f.line}`);
  const tail = sorted.length > limit ? ` (+${sorted.length - limit} more)` : '';
  return `sensitive-scan-blocked: ${shown.join('; ')}${tail}`;
}

export function scanDiff({ repo, diffText, trustedRef, env = process.env }) {
  const { files, addedLines } = parseUnifiedDiff(diffText);
  // Check trusted allowlists and gitleaks binary availability fail-closed even on pure deletions.
  const cfgBytes = trustedRef ? readTrustedBlob(repo, trustedRef, '.gitleaks.toml') : null;
  const ignBytes = trustedRef ? readTrustedBlob(repo, trustedRef, '.gitleaksignore') : null;
  const gitleaksBin = findGitleaks(env);

  const items = new Map();
  for (const [rel, lineMap] of files.entries()) {
    if (!addedLines.get(rel)?.size) continue;
    items.set(rel, materializeLines(lineMap));
  }
  if (items.size === 0) return [];
  const markerHits = checkMarkers(items, addedLines);

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-gl-stage-'));
  const metaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-gl-meta-'));
  try {
    fs.chmodSync(stageDir, 0o700);
    fs.chmodSync(metaDir, 0o700);
    const stagedToLogical = new Map();
    for (const [rel, content] of items.entries()) {
      if (!content) continue;
      const logical = safeRelPath(rel);
      const staged = stageRelPath(logical);
      stagedToLogical.set(staged, logical);
      const dest = path.join(stageDir, staged);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, 'utf8');
    }

    const cfgFile = path.join(metaDir, '.gitleaks.toml');
    const ignFile = path.join(metaDir, '.gitleaksignore');
    const reportPath = path.join(metaDir, 'report.json');
    fs.writeFileSync(cfgFile, cfgBytes ?? Buffer.from('[extend]\nuseDefault = true\n', 'utf8'));
    fs.writeFileSync(ignFile, ignBytes ?? Buffer.alloc(0));

    const proc = spawnSync(
      gitleaksBin,
      [
        'dir',
        '--no-banner',
        '--ignore-gitleaks-allow',
        '--report-format', 'json',
        '--report-path', reportPath,
        '--redact',
        '--exit-code', '1',
        '--config', cfgFile,
        '--gitleaks-ignore-path', ignFile,
        '.',
      ],
      { cwd: stageDir, encoding: 'utf8', timeout: 120000 },
    );
    if (proc.error) throw new ScanUnavailableError(`gitleaks execution failed: ${proc.error.message}`);
    if (proc.status !== 0 && proc.status !== 1) {
      throw new ScanUnavailableError(`gitleaks exited with code ${proc.status}`);
    }

    const glHits = [];
    if (proc.status === 1) {
      if (!fs.existsSync(reportPath)) {
        throw new ScanUnavailableError('gitleaks reported leaks without json report');
      }
      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      } catch (err) {
        throw new ScanUnavailableError(`invalid gitleaks json report: ${err.message}`);
      }
      if (!Array.isArray(raw) || raw.length === 0) {
        throw new ScanUnavailableError('empty gitleaks report on exit code 1');
      }
      for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const rule = String(entry.RuleID || 'gitleaks-unknown');
        const stagedPath = String(entry.File || 'unknown').replace(/^\.\//, '');
        const fpath = stagedToLogical.get(stagedPath) || stagedPath;
        const startLine = Number.parseInt(String(entry.StartLine || 1), 10) || 1;
        const endLine = Number.parseInt(String(entry.EndLine || startLine), 10) || startLine;
        if (!intersectsAdded(addedLines, fpath, startLine, endLine)) continue;
        glHits.push({ rule, file: fpath, line: startLine });
      }
    }
    return [...markerHits, ...glHits];
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.rmSync(metaDir, { recursive: true, force: true });
  }
}

function resolveDefaultTrustedRef(repo, fallback) {
  for (const cand of [fallback, 'origin/main', 'HEAD'].filter(Boolean)) {
    const check = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', `${cand}^{commit}`], { timeout: 5000 });
    if (check.status === 0) return cand;
  }
  return null;
}

function parseArgs(argv) {
  const opts = { repo: process.cwd(), staged: false, base: null, head: 'HEAD', diff: null, trustedRef: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--staged') opts.staged = true;
    else if (arg === '--repo') opts.repo = path.resolve(argv[++i]);
    else if (arg === '--base') opts.base = argv[++i];
    else if (arg === '--head') opts.head = argv[++i];
    else if (arg === '--diff') opts.diff = argv[++i];
    else if (arg === '--trusted-ref') opts.trustedRef = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`sensitive-scan-error: ${err.message}`);
    process.exit(2);
  }
  try {
    let diffText = '';
    let trustedRef = opts.trustedRef;
    if (opts.staged) {
      diffText = execFileSync(
        'git',
        ['-C', opts.repo, 'diff', '--cached', '--no-ext-diff', '--no-textconv'],
        { encoding: 'utf8', timeout: 60000, maxBuffer: 50 * 1024 * 1024 },
      );
      if (!trustedRef) trustedRef = resolveDefaultTrustedRef(opts.repo, 'origin/main');
    } else if (opts.diff || opts.base) {
      const span = opts.diff || `${opts.base}...${opts.head}`;
      diffText = execFileSync(
        'git',
        ['-C', opts.repo, 'diff', '--no-ext-diff', '--no-textconv', span],
        { encoding: 'utf8', timeout: 60000, maxBuffer: 50 * 1024 * 1024 },
      );
      if (!trustedRef) {
        const inferredBase = opts.base || (opts.diff.includes('...') ? opts.diff.split('...')[0] : null);
        trustedRef = resolveDefaultTrustedRef(opts.repo, inferredBase);
      }
    } else {
      throw new ScanUnavailableError('specify --staged, --diff <span...>, or --base <ref>');
    }
    const findings = scanDiff({ repo: opts.repo, diffText, trustedRef });
    if (findings.length > 0) {
      console.error(formatFindings(findings));
      process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    console.error(`sensitive-scan-error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
