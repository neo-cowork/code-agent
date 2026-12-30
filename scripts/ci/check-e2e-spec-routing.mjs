#!/usr/bin/env node
/**
 * E2E spec routing & zero-orphan gate.
 *
 * Enforces:
 * 1. 1:1 reconciliation between tracked `tests/**\/*.spec.ts` files and
 *    `tests/e2e/e2e-spec-manifest.json` (zero orphan specs, zero dangling entries).
 * 2. Strict `bucket <-> ciStatus` matrix and frozen legacy unwired baseline:
 *    no new spec may be added as `planned`, `quarantined`, `deprecated`, or
 *    unapproved `realrun-only` (including 1-for-1 replacement). New PR specs
 *    must be genuinely wired (`ciStatus: "wired"`).
 * 3. Every `ciStatus: "wired"` spec is genuinely executed by an actual `run:`
 *    step in its declared workflow job -> `package.json` `playwright test`
 *    command segment (`--config`, `--project`, explicit spec list) ->
 *    Playwright config (`testDir` containment + top-level and project-level
 *    `testMatch` / `testIgnore`).
 * 4. Every `tests/e2e/**\/*.spec.ts` imports `test` from `fixtures/axeTest`
 *    (never `@playwright/test`, `playwright/test`, or `new AxeBuilder`), except
 *    frozen historical `quarantine-fix` exemptions (no new exemptions or 1-for-1
 *    exemption transfers allowed).
 * 5. Repository-root boundary & regular-file enforcement on manifest-referenced
 *    config/workflow/spec paths (rejects `..` escapes and symlinks).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const ALLOWED_BUCKETS = new Set([
  'pr-required',
  'pr-ui-tiered',
  'pr-local-model',
  'realrun-only',
  'quarantine-fix',
  'deprecated-delete',
]);

export const PR_BUCKETS = new Set([
  'pr-required',
  'pr-ui-tiered',
  'pr-local-model',
]);

export const BUCKET_ALLOWED_CI_STATUS = {
  'pr-required': new Set(['wired', 'planned']),
  'pr-ui-tiered': new Set(['wired', 'planned']),
  'pr-local-model': new Set(['wired', 'planned']),
  'realrun-only': new Set(['opt-in']),
  'quarantine-fix': new Set(['quarantined']),
  'deprecated-delete': new Set(['deprecated']),
};

export const HARD_MAX_QUARANTINE = 5;
export const HARD_MAX_AXE_EXEMPT = 5;

/**
 * Frozen baseline of legacy specs that are not yet wired into PR CI on origin/main.
 * Entries may ONLY be removed as they are wired into CI or deleted; new specs
 * must never be added here.
 */
export const FROZEN_LEGACY_UNWIRED_SPECS = new Set([
  // pr-required (planned)
  'tests/e2e/app.spec.ts',
  'tests/e2e/approval-command-card.spec.ts',
  'tests/e2e/approval-compact-action-summary.spec.ts',
  'tests/e2e/delete-consequence-names.spec.ts',
  'tests/e2e/geometry-sensor.regressions.spec.ts',
  'tests/e2e/mcp-app-sandbox-isolation.spec.ts',
  'tests/e2e/new-session.e2e.spec.ts',
  'tests/e2e/run-lifecycle-stability.spec.ts',
  'tests/e2e/streaming-ux.spec.ts',
  // pr-ui-tiered (planned)
  'tests/e2e/chat-return-blank-log.spec.ts',
  'tests/e2e/chat-short-content-top-align.spec.ts',
  'tests/e2e/composer-plus-submenu-narrow.spec.ts',
  'tests/e2e/composer-popover-short-viewport.spec.ts',
  'tests/e2e/composer-shift-enter.spec.ts',
  'tests/e2e/cronBudgetEditorFields.spec.ts',
  'tests/e2e/cronDetailHeaderScroll.spec.ts',
  'tests/e2e/cronEditorFooterVisible.spec.ts',
  'tests/e2e/first-turn-feedback.spec.ts',
  'tests/e2e/folder-pdf-attachment.spec.ts',
  'tests/e2e/httpreq-connector-card.spec.ts',
  'tests/e2e/model-settings-master-detail.spec.ts',
  'tests/e2e/roles-tab-panel.spec.ts',
  'tests/e2e/roles-tab-proactivity.spec.ts',
  'tests/e2e/roles-tab-skill-history.spec.ts',
  'tests/e2e/roles-tab-wake-proposal.spec.ts',
  'tests/e2e/secondary-pages-layout.spec.ts',
  'tests/e2e/settings-ia-folding.spec.ts',
  'tests/e2e/swarm-discussion-stream.spec.ts',
  'tests/e2e/task-panel-session-tasks.spec.ts',
  'tests/e2e/tool-group-header-alignment.spec.ts',
  'tests/e2e/voice-projection.spec.ts',
  'tests/e2e/welcome-card-draft.spec.ts',
  'tests/share-link-panel-visual.spec.ts',
  'tests/turn-feedback-why-visual.spec.ts',
  'tests/wake-rationale-visual.spec.ts',
  // pr-local-model (planned)
  'tests/e2e/cross-tab-same-session-live-turn.spec.ts',
  'tests/e2e/foreign-run-card-mirror.spec.ts',
  'tests/e2e/member-input.spec.ts',
  'tests/e2e/recovery-matrix.spec.ts',
  'tests/e2e/stream-resume.spec.ts',
  'tests/e2e/turn-rail.spec.ts',
  // realrun-only (opt-in)
  'tests/e2e/goal-mode.spec.ts',
  'tests/e2e/slash-commands.spec.ts',
  // quarantine-fix (quarantined)
  'tests/e2e/cronGeometry/featuredHeader.spec.ts',
  'tests/e2e/design-canvas-interactions.spec.ts',
  'tests/e2e/model-strategy-recommendation.spec.ts',
  'tests/e2e/voice-prevgen-cut.spec.ts',
  'tests/e2e/voice-ux-display.spec.ts',
  // deprecated-delete (deprecated)
  'tests/channels/channelMessage.spec.ts',
  'tests/design-custom-image-model.spec.ts',
  'tests/design-undo-redo.spec.ts',
  'tests/e2e/capability-productization.spec.ts',
  'tests/ui.spec.ts',
]);

/**
 * Frozen historical axeExempt paths. Only deletion/migration off exemption is
 * permitted; adding new axeExempt paths or swapping exemptions onto existing
 * specs is strictly forbidden.
 */
export const FROZEN_LEGACY_AXE_EXEMPT_SPECS = new Set([
  'tests/e2e/cronGeometry/featuredHeader.spec.ts',
]);

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MANIFEST_REL_PATH = 'tests/e2e/e2e-spec-manifest.json';

function normalizePosix(filePath) {
  return filePath.split(path.sep).join('/');
}

/**
 * Strip JS/TS single-line and block comments while preserving string literals.
 */
function stripJsComments(source) {
  return source.replace(
    /(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match, quote) => (quote ? match : ''),
  );
}

/**
 * Find matching closing bracket (`]` or `}`) respecting JS string literals.
 */
function findMatchingBracket(text, openIndex, openChar, closeChar) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Split Playwright config source into `{ topLevelSource, projects }`, where
 * `topLevelSource` has any `projects: [...]` block stripped so project-scoped
 * `testMatch` / `testIgnore` fields do not masquerade as top-level settings.
 */
export function parsePlaywrightConfigScopes(configSource) {
  const cleaned = stripJsComments(configSource);
  let topLevelSource = cleaned;
  const projects = [];

  const projectsKeyRe = /\bprojects\s*:\s*\[/g;
  let m;
  while ((m = projectsKeyRe.exec(cleaned)) !== null) {
    const openIdx = cleaned.indexOf('[', m.index);
    const closeIdx = findMatchingBracket(cleaned, openIdx, '[', ']');
    if (closeIdx === -1) break;
    const arrayBody = cleaned.slice(openIdx + 1, closeIdx);
    topLevelSource = topLevelSource.replace(cleaned.slice(m.index, closeIdx + 1), '');

    let cursor = 0;
    while (cursor < arrayBody.length) {
      const objStart = arrayBody.indexOf('{', cursor);
      if (objStart === -1) break;
      const objEnd = findMatchingBracket(arrayBody, objStart, '{', '}');
      if (objEnd === -1) break;
      const objText = arrayBody.slice(objStart, objEnd + 1);
      const nameMatch = objText.match(/\bname\s*:\s*['"]([^'"]+)['"]/);
      if (nameMatch) {
        const projDirMatch = objText.match(/\btestDir\s*:\s*['"]([^'"]+)['"]/);
        projects.push({
          name: nameMatch[1],
          testDir: projDirMatch ? projDirMatch[1] : null,
          testMatch: extractRawStringList(objText, 'testMatch'),
          testIgnore: extractRawStringList(objText, 'testIgnore'),
        });
      }
      cursor = objEnd + 1;
    }
  }

  return { topLevelSource, projects };
}

function extractRawStringList(cleanedFragment, fieldName) {
  const arrayRe = new RegExp(`\\b${fieldName}\\s*:\\s*\\[([\\s\\S]*?)\\]`, 'm');
  const arrayMatch = cleanedFragment.match(arrayRe);
  if (arrayMatch) {
    const patterns = [];
    const itemRe = /['"]([^'"]+)['"]/g;
    let item;
    while ((item = itemRe.exec(arrayMatch[1])) !== null) {
      patterns.push(item[1]);
    }
    return patterns;
  }
  const strRe = new RegExp(`\\b${fieldName}\\s*:\\s*['"]([^'"]+)['"]`);
  const strMatch = cleanedFragment.match(strRe);
  if (strMatch) {
    return [strMatch[1]];
  }
  return null;
}

/**
 *Discover all `tests/**\/*.spec.ts` files.
 */
export function discoverSpecFiles(repoRoot) {
  try {
    const out = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'tests/*.spec.ts', 'tests/**\/*.spec.ts'],
      { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return [...new Set(out.split('\0').filter((f) => f.endsWith('.spec.ts') && fs.existsSync(path.join(repoRoot, f))))].sort();
  } catch {
    const testsDir = path.join(repoRoot, 'tests');
    if (!fs.existsSync(testsDir)) return [];
    const results = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.spec.ts')) {
          results.push(normalizePosix(path.relative(repoRoot, full)));
        }
      }
    }
    walk(testsDir);
    return results.sort();
  }
}

export function extractConfigStringList(configSource, fieldName) {
  const { topLevelSource } = parsePlaywrightConfigScopes(configSource);
  return extractRawStringList(topLevelSource, fieldName);
}

export function extractTestIgnorePatterns(configSource) {
  return extractConfigStringList(configSource, 'testIgnore') ?? [];
}

export function extractTestMatchPatterns(configSource) {
  return extractConfigStringList(configSource, 'testMatch');
}

export function extractTestDir(configSource) {
  const { topLevelSource } = parsePlaywrightConfigScopes(configSource);
  const match = topLevelSource.match(/\btestDir\s*:\s*['"]([^'"]+)['"]/);
  return match ? match[1] : '.';
}

/**
 * Simple glob matcher sufficient for Playwright `testIgnore` / `testMatch`
 * patterns such as `'e2e/**'`, `'**\/goal-mode.spec.ts'`, `'*.spec.ts'`.
 */
export function matchesGlobPattern(relPath, pattern) {
  const normalizedPath = normalizePosix(relPath).replace(/^\.\//, '');
  const normalizedPattern = normalizePosix(pattern).replace(/^\.\//, '');
  let regexStr = '^';
  let i = 0;
  while (i < normalizedPattern.length) {
    if (normalizedPattern.slice(i, i + 3) === '**/') {
      regexStr += '(?:.*/)?';
      i += 3;
    } else if (normalizedPattern.slice(i, i + 2) === '**') {
      regexStr += '.*';
      i += 2;
    } else if (normalizedPattern[i] === '*') {
      regexStr += '[^/]*';
      i += 1;
    } else if (normalizedPattern[i] === '?') {
      regexStr += '[^/]';
      i += 1;
    } else {
      regexStr += normalizedPattern[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr).test(normalizedPath);
}

function matchesPatternList(relFromTestDir, specRelPath, patterns) {
  return patterns.some((pattern) => (
    matchesGlobPattern(relFromTestDir, pattern)
    || matchesGlobPattern(specRelPath, pattern)
    || (!pattern.includes('/') && matchesGlobPattern(path.basename(specRelPath), pattern))
  ));
}

/**
 * Check `testDir` containment, top-level `testIgnore`/`testMatch`, and
 * `--project` project-level `testIgnore`/`testMatch` for a spec against its
 * Playwright config.
 */
export function validateConfigCoverage(repoRoot, configRelPath, specRelPath, configSource, selectedProjects = []) {
  const issues = [];
  const configDir = path.dirname(path.join(repoRoot, configRelPath));
  const testDirRel = extractTestDir(configSource);
  const effectiveTestDir = path.resolve(configDir, testDirRel);
  const specAbs = path.join(repoRoot, specRelPath);
  const relFromTestDir = normalizePosix(path.relative(effectiveTestDir, specAbs));

  const { topLevelSource, projects } = parsePlaywrightConfigScopes(configSource);
  const topIgnorePatterns = extractRawStringList(topLevelSource, 'testIgnore') ?? [];
  const topMatchPatterns = extractRawStringList(topLevelSource, 'testMatch');

  const computeRelFromDir = (dirRel) => {
    const effDir = path.resolve(configDir, dirRel);
    return normalizePosix(path.relative(effDir, specAbs));
  };
  const checkAgainstScope = (ignoreList, matchList, scopedRel = relFromTestDir) => {
    if (scopedRel.startsWith('..') || path.isAbsolute(scopedRel)) {
      return { ok: false, reason: 'outside project testDir' };
    }
    const ignored = ignoreList.find((pattern) => (
      matchesGlobPattern(scopedRel, pattern) || matchesGlobPattern(specRelPath, pattern)
    ));
    if (ignored) return { ok: false, reason: `ignored by pattern "${ignored}"` };
    if (matchList !== null && !matchesPatternList(scopedRel, specRelPath, matchList)) {
      return { ok: false, reason: `not matched by testMatch (${JSON.stringify(matchList)})` };
    }
    return { ok: true, reason: null };
  };

  if (projects.length === 0) {
    if (relFromTestDir.startsWith('..') || path.isAbsolute(relFromTestDir)) {
      issues.push(`${specRelPath}: lies outside ${configRelPath} testDir ("${testDirRel}")`);
      return issues;
    }
    for (const pattern of topIgnorePatterns) {
      if (matchesGlobPattern(relFromTestDir, pattern) || matchesGlobPattern(specRelPath, pattern)) {
        issues.push(`${specRelPath}: silently ignored by ${configRelPath} testIgnore pattern "${pattern}"`);
      }
    }
    if (topMatchPatterns !== null && !matchesPatternList(relFromTestDir, specRelPath, topMatchPatterns)) {
      issues.push(`${specRelPath}: not matched by ${configRelPath} testMatch (${JSON.stringify(topMatchPatterns)})`);
    }
    return issues;
  }

  if (selectedProjects.length === 0) {
    const anyEligible = projects.some((proj) => {
      const scopedRel = computeRelFromDir(proj.testDir ?? testDirRel);
      const effIgnore = proj.testIgnore ?? topIgnorePatterns;
      const effMatch = proj.testMatch ?? topMatchPatterns;
      return checkAgainstScope(effIgnore, effMatch, scopedRel).ok;
    });
    if (!anyEligible) {
      if (relFromTestDir.startsWith('..') || path.isAbsolute(relFromTestDir)) {
        issues.push(`${specRelPath}: lies outside ${configRelPath} testDir ("${testDirRel}")`);
      } else {
        for (const pattern of topIgnorePatterns) {
          if (matchesGlobPattern(relFromTestDir, pattern) || matchesGlobPattern(specRelPath, pattern)) {
            issues.push(`${specRelPath}: silently ignored by ${configRelPath} testIgnore pattern "${pattern}"`);
          }
        }
        if (topMatchPatterns !== null && !matchesPatternList(relFromTestDir, specRelPath, topMatchPatterns)) {
          issues.push(`${specRelPath}: not matched by ${configRelPath} testMatch (${JSON.stringify(topMatchPatterns)})`);
        }
        if (issues.length === 0) {
          issues.push(`${specRelPath}: excluded by every project in ${configRelPath}`);
        }
      }
    }
    return issues;
  }

  // Explicit `--project` flags provided in script
  const targetProjects = [];
  for (const projName of selectedProjects) {
    const found = projects.find((p) => p.name === projName);
    if (!found) {
      issues.push(`${specRelPath}: project "${projName}" not defined in ${configRelPath}`);
    } else {
      targetProjects.push(found);
    }
  }

  if (targetProjects.length > 0) {
    const results = targetProjects.map((proj) => {
      const scopedRel = computeRelFromDir(proj.testDir ?? testDirRel);
      const effIgnore = proj.testIgnore ?? topIgnorePatterns;
      const effMatch = proj.testMatch ?? topMatchPatterns;
      return { name: proj.name, ...checkAgainstScope(effIgnore, effMatch, scopedRel) };
    });
    if (!results.some((r) => r.ok)) {
      const detail = results.map((r) => `${r.name}: ${r.reason}`).join('; ');
      issues.push(`${specRelPath}: excluded by selected project(s) in ${configRelPath} (${detail})`);
    }
  }

  return issues;
}

/**
 * Extract `--project=<name>` or `--project <name>` values from a `playwright test` command segment.
 */
export function extractSelectedProjects(pwSegment) {
  const names = [];
  const re = /(?:^|\s)--project(?:=|\s+)['"]?([A-Za-z0-9_.-]+)['"]?/g;
  let m;
  while ((m = re.exec(pwSegment)) !== null) {
    names.push(m[1]);
  }
  return names;
}

/**
 * Validate the `playwright test` command segment inside a `package.json` script.
 */
export function validatePlaywrightScript(specPath, npmScript, scriptCmd, expectedConfig) {
  const issues = [];
  const segments = scriptCmd.split(/&&|\|\||;/).map((s) => s.trim()).filter(Boolean);
  const pwSegment = segments.find((seg) => /(?:^|\s)(?:npx\s+)?playwright\s+test(?:\s|$)/.test(seg));
  if (!pwSegment) {
    issues.push(`${specPath}: package.json script "${npmScript}" does not invoke "playwright test"`);
    return { issues, selectedProjects: [] };
  }

  const configMatch = pwSegment.match(/(?:^|\s)(?:--config|-c)(?:=|\s+)['"]?([^\s'"]+)['"]?/);
  const actualConfig = configMatch ? normalizePosix(configMatch[1]).replace(/^\.\//, '') : 'playwright.config.ts';
  if (expectedConfig) {
    const normalizedExpected = normalizePosix(expectedConfig).replace(/^\.\//, '');
    if (actualConfig !== normalizedExpected) {
      issues.push(
        `${specPath}: package.json script "${npmScript}" runs playwright test with config "${actualConfig}", expected "${normalizedExpected}"`,
      );
    }
  }

  const explicitSpecs = pwSegment.match(/tests\/[^\s'"]+\.spec\.ts/g);
  if (explicitSpecs && !explicitSpecs.includes(specPath)) {
    issues.push(`${specPath}: package.json script "${npmScript}" lists explicit specs in playwright test segment but omits "${specPath}"`);
  }

  return { issues, selectedProjects: extractSelectedProjects(pwSegment) };
}

/**
 * Extract the non-commented lines of a specific top-level job under `jobs:` in a
 * GitHub Actions workflow YAML file.
 */
export function extractWorkflowJobText(workflowSource, jobName) {
  const lines = workflowSource.split(/\r?\n/);
  let inJobs = false;
  let inTargetJob = false;
  const collected = [];

  for (const rawLine of lines) {
    if (/^\s*#/.test(rawLine)) continue;
    const stripped = rawLine.replace(/\s+#.*$/, '');
    if (!jobName) {
      collected.push(stripped);
      continue;
    }
    if (!inJobs) {
      if (/^jobs:\s*$/.test(stripped)) inJobs = true;
      continue;
    }
    if (/^[A-Za-z0-9_-]+:\s*/.test(stripped)) {
      if (inTargetJob) break;
      inJobs = false;
      continue;
    }
    const jobHeader = stripped.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (jobHeader) {
      if (inTargetJob) break;
      if (jobHeader[1] === jobName) {
        inTargetJob = true;
        collected.push(stripped);
      }
      continue;
    }
    if (inTargetJob) {
      collected.push(stripped);
    }
  }

  if (jobName && !inTargetJob) return null;
  return collected.join('\n');
}

/**
 * Extract executable shell subcommands ONLY from YAML `run:` steps inside a job,
 * excluding step `name:` strings and `echo` / `printf` print-only subcommands.
 */
export function extractWorkflowRunSubcommands(jobText) {
  const lines = jobText.split(/\r?\n/);
  const runBlocks = [];
  let blockIndent = -1;
  let currentBlock = [];

  for (const line of lines) {
    if (blockIndent >= 0) {
      if (!line.trim()) {
        currentBlock.push('');
        continue;
      }
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent > blockIndent) {
        currentBlock.push(line.trim());
        continue;
      }
      runBlocks.push(currentBlock.join('\n'));
      currentBlock = [];
      blockIndent = -1;
    }

    const runMatch = line.match(/^(\s*(?:-\s+)?)run:\s*(.*)$/);
    if (runMatch) {
      const keyIndent = line.match(/^(\s*)/)[1].length;
      const value = runMatch[2].trim();
      if (/^[|>][-+]?$/.test(value) || value === '') {
        blockIndent = keyIndent;
        currentBlock = [];
      } else {
        const unquoted = (
          (value.startsWith('"') && value.endsWith('"'))
          || (value.startsWith('\'') && value.endsWith('\''))
        )
          ? value.slice(1, -1)
          : value;
        runBlocks.push(unquoted);
      }
    }
  }
  if (blockIndent >= 0 && currentBlock.length > 0) {
    runBlocks.push(currentBlock.join('\n'));
  }

  function splitShellStatementsOutsideQuotes(text) {
    const parts = [];
    let cur = '';
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        cur += ch;
        if (ch === '\\' && quote === '"' && i + 1 < text.length) {
          cur += text[++i];
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '#') {
        while (i < text.length && text[i] !== '\n') i += 1;
        parts.push(cur);
        cur = '';
        continue;
      }
      if (ch === '\n' || ch === ';') {
        parts.push(cur);
        cur = '';
        continue;
      }
      if ((ch === '&' && text[i + 1] === '&') || (ch === '|' && text[i + 1] === '|')) {
        parts.push(cur);
        cur = '';
        i += 1;
        continue;
      }
      if (ch === '|') {
        parts.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur) parts.push(cur);
    return parts;
  }

  const subcommands = [];
  for (const block of runBlocks) {
    const normalized = block.replace(/\\\n/g, ' ');
    for (const stmt of splitShellStatementsOutsideQuotes(normalized)) {
      const trimmed = stmt.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (/^(?:echo|printf)\b/.test(trimmed)) continue;
      subcommands.push(trimmed);
    }
  }
  return subcommands;
}

/**
 * Check whether a `tests/e2e/**\/*.spec.ts` file properly wires `fixtures/axeTest`.
 */
export function checkAxeWiring(specRelPath, source) {
  const issues = [];
  const cleaned = stripJsComments(source);
  const axeTestImportRe = /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*['"](?:\.\.?\/)+fixtures\/axeTest['"]/s;
  const rawPlaywrightImportRe = /from\s*['"]@?playwright\/test['"]/;
  if (!axeTestImportRe.test(cleaned)) {
    issues.push(`${specRelPath}: must import { test } from fixtures/axeTest`);
  }
  if (rawPlaywrightImportRe.test(cleaned)) {
    issues.push(`${specRelPath}: must not import directly from '@playwright/test' or 'playwright/test'`);
  }
  if (cleaned.includes('new AxeBuilder')) {
    issues.push(`${specRelPath}: must not construct 'new AxeBuilder' directly (use automatic axeTest fixture)`);
  }
  return issues;
}

/**
 * Safely read a repository-contained regular file (rejecting `..` escapes,
 * absolute paths, non-regular files, and symlinks).
 */
function readRepoRegularFile(resolvedRoot, realRepoRoot, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    return { source: null, error: `invalid empty path "${String(relPath)}"` };
  }
  if (path.isAbsolute(relPath)) {
    return { source: null, error: `path "${relPath}" must be relative to repository root` };
  }
  const abs = path.resolve(resolvedRoot, relPath);
  const relCheck = path.relative(resolvedRoot, abs);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    return { source: null, error: `path "${relPath}" escapes repository root` };
  }
  if (!fs.existsSync(abs)) {
    return { source: null, error: null };
  }
  let lstat;
  try {
    lstat = fs.lstatSync(abs);
  } catch (err) {
    return { source: null, error: `unable to stat "${relPath}": ${err instanceof Error ? err.message : String(err)}` };
  }
  if (lstat.isSymbolicLink()) {
    return { source: null, error: `path "${relPath}" must be a regular file inside repository, not a symlink` };
  }
  if (!lstat.isFile()) {
    return { source: null, error: `path "${relPath}" is not a regular file` };
  }
  const realAbs = fs.realpathSync(abs);
  const realRel = path.relative(realRepoRoot, realAbs);
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return { source: null, error: `real path of "${relPath}" escapes repository root` };
  }
  return { source: fs.readFileSync(realAbs, 'utf8'), error: null };
}

/**
 * Validate manifest and repository state. Returns `{ ok, errors, summary }`.
 */
export function validateE2eSpecRouting(repoRoot, options = {}) {
  const errors = [];
  const resolvedRoot = path.resolve(repoRoot);
  if (!fs.existsSync(resolvedRoot)) {
    return { ok: false, errors: [`Repository root does not exist: ${resolvedRoot}`], summary: null };
  }
  const realRepoRoot = fs.realpathSync(resolvedRoot);
  const manifestRel = options.manifestPath || MANIFEST_REL_PATH;

  const manifestRead = readRepoRegularFile(resolvedRoot, realRepoRoot, manifestRel);
  if (manifestRead.error) {
    return { ok: false, errors: [`Invalid manifest path (${manifestRel}): ${manifestRead.error}`], summary: null };
  }
  if (manifestRead.source === null) {
    return { ok: false, errors: [`Missing manifest: ${manifestRel}`], summary: null };
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestRead.source);
  } catch (err) {
    return {
      ok: false,
      errors: [`Failed to parse ${manifestRel}: ${err instanceof Error ? err.message : String(err)}`],
      summary: null,
    };
  }

  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.specs)) {
    return {
      ok: false,
      errors: [`Invalid ${manifestRel}: expected schemaVersion=1 and specs[] array`],
      summary: null,
    };
  }

  const isRealRepo = realRepoRoot === fs.realpathSync(DEFAULT_REPO_ROOT);

  let allowedUnwiredSet;
  if (options.frozenLegacyUnwired) {
    allowedUnwiredSet = new Set(options.frozenLegacyUnwired);
  } else if (isRealRepo) {
    allowedUnwiredSet = FROZEN_LEGACY_UNWIRED_SPECS;
    if (Array.isArray(manifest.legacyUnwiredBaseline)) {
      for (const p of manifest.legacyUnwiredBaseline) {
        if (!FROZEN_LEGACY_UNWIRED_SPECS.has(p)) {
          errors.push(`manifest.legacyUnwiredBaseline contains unauthorized non-frozen path: ${p}`);
        }
      }
    }
  } else if (Array.isArray(manifest.legacyUnwiredBaseline)) {
    allowedUnwiredSet = new Set(manifest.legacyUnwiredBaseline);
  } else {
    allowedUnwiredSet = new Set();
  }

  let allowedAxeExemptSet;
  if (options.frozenLegacyAxeExempt) {
    allowedAxeExemptSet = new Set(options.frozenLegacyAxeExempt);
  } else if (isRealRepo) {
    allowedAxeExemptSet = FROZEN_LEGACY_AXE_EXEMPT_SPECS;
    if (Array.isArray(manifest.legacyAxeExemptBaseline)) {
      for (const p of manifest.legacyAxeExemptBaseline) {
        if (!FROZEN_LEGACY_AXE_EXEMPT_SPECS.has(p)) {
          errors.push(`manifest.legacyAxeExemptBaseline contains unauthorized non-frozen path: ${p}`);
        }
      }
    }
  } else if (Array.isArray(manifest.legacyAxeExemptBaseline)) {
    allowedAxeExemptSet = new Set(manifest.legacyAxeExemptBaseline);
  } else {
    allowedAxeExemptSet = FROZEN_LEGACY_AXE_EXEMPT_SPECS;
  }

  const pkgRead = readRepoRegularFile(resolvedRoot, realRepoRoot, 'package.json');
  const pkgScripts = pkgRead.source !== null
    ? (JSON.parse(pkgRead.source).scripts ?? {})
    : {};

  const discovered = options.specFiles ?? discoverSpecFiles(resolvedRoot);
  if (discovered.length === 0) {
    errors.push('Discovered 0 spec files under tests/ — refusing empty-scan false green');
  }

  const discoveredSet = new Set(discovered);
  const manifestByPath = new Map();

  for (const entry of manifest.specs) {
    if (!entry || typeof entry.path !== 'string' || !entry.path.endsWith('.spec.ts')) {
      errors.push(`Invalid manifest spec entry: ${JSON.stringify(entry)}`);
      continue;
    }
    if (manifestByPath.has(entry.path)) {
      errors.push(`Duplicate manifest entry for ${entry.path}`);
      continue;
    }
    manifestByPath.set(entry.path, entry);
  }

  // 1. 1:1 reconciliation (zero orphans, zero dangling entries)
  for (const specPath of discovered) {
    if (!manifestByPath.has(specPath)) {
      errors.push(`Orphan spec not registered in ${manifestRel}: ${specPath}`);
    }
  }
  for (const specPath of manifestByPath.keys()) {
    if (!discoveredSet.has(specPath)) {
      errors.push(`Dangling manifest entry (file does not exist): ${specPath}`);
    }
  }

  const fileCache = new Map();
  function readCached(relPath) {
    if (!fileCache.has(relPath)) {
      fileCache.set(relPath, readRepoRegularFile(resolvedRoot, realRepoRoot, relPath));
    }
    return fileCache.get(relPath);
  }

  const bucketCounts = Object.fromEntries([...ALLOWED_BUCKETS].map((b) => [b, 0]));
  let wiredCount = 0;
  let axeCoveredE2eCount = 0;
  let axeExemptE2eCount = 0;
  const e2eSpecs = [];

  for (const [specPath, item] of manifestByPath.entries()) {
    if (!ALLOWED_BUCKETS.has(item.bucket)) {
      errors.push(`${specPath}: unknown bucket "${item.bucket}"`);
      continue;
    }
    bucketCounts[item.bucket] += 1;

    // 2. Strict bucket <-> ciStatus matrix
    const allowedStatuses = BUCKET_ALLOWED_CI_STATUS[item.bucket];
    if (!item.ciStatus || !allowedStatuses.has(item.ciStatus)) {
      errors.push(
        `${specPath}: invalid ciStatus "${String(item.ciStatus)}" for bucket "${item.bucket}" (allowed: ${[...allowedStatuses].join(', ')})`,
      );
      continue;
    }

    if (item.ciStatus !== 'wired' && !allowedUnwiredSet.has(specPath)) {
      errors.push(
        `${specPath}: new unwired spec (bucket="${item.bucket}", ciStatus="${item.ciStatus}") is forbidden — new specs must be wired into CI (ciStatus="wired")`,
      );
    }

    if (item.bucket === 'quarantine-fix' && !item.brokenReason) {
      errors.push(`${specPath}: quarantine-fix entry requires non-empty brokenReason`);
    }
    if (item.bucket === 'realrun-only' && !item.envGuard) {
      errors.push(`${specPath}: realrun-only entry requires non-empty envGuard`);
    }
    if (item.bucket === 'deprecated-delete' && !item.reason) {
      errors.push(`${specPath}: deprecated-delete entry requires non-empty reason`);
    }

    // Optional npmScript validation (if declared) — run first so selectedProjects feed into config validation
    const configRel = item.entry?.config;
    const npmScript = item.entry?.npmScript;
    let selectedProjects = [];
    if (npmScript) {
      const scriptCmd = pkgScripts[npmScript];
      if (!scriptCmd) {
        errors.push(`${specPath}: declared entry.npmScript "${npmScript}" not found in package.json`);
      } else {
        const scriptResult = validatePlaywrightScript(specPath, npmScript, scriptCmd, configRel);
        errors.push(...scriptResult.issues);
        selectedProjects = scriptResult.selectedProjects;
      }
    }

    // 3. Config existence, repository-containment, testDir, testMatch, and testIgnore checks
    if (PR_BUCKETS.has(item.bucket) && !configRel) {
      errors.push(`${specPath}: PR bucket "${item.bucket}" requires entry.config`);
    }
    if (configRel) {
      const configRead = readCached(configRel);
      if (configRead.error) {
        errors.push(`${specPath}: invalid entry.config (${configRel}): ${configRead.error}`);
      } else if (configRead.source === null) {
        errors.push(`${specPath}: declared entry.config does not exist: ${configRel}`);
      } else if (PR_BUCKETS.has(item.bucket)) {
        errors.push(...validateConfigCoverage(resolvedRoot, configRel, specPath, configRead.source, selectedProjects));
      }
    }

    // Wired CI execution verification (anti-fake-gate: actual run: step subcommands only)
    if (item.ciStatus === 'wired') {
      wiredCount += 1;
      const workflowRel = item.entry?.workflow;
      if (!workflowRel) {
        errors.push(`${specPath}: ciStatus="wired" requires entry.workflow`);
      } else {
        const workflowRead = readCached(workflowRel);
        if (workflowRead.error) {
          errors.push(`${specPath}: invalid entry.workflow (${workflowRel}): ${workflowRead.error}`);
        } else if (workflowRead.source === null) {
          errors.push(`${specPath}: declared entry.workflow does not exist: ${workflowRel}`);
        } else {
          const jobText = extractWorkflowJobText(workflowRead.source, item.entry?.job);
          if (jobText === null) {
            errors.push(`${specPath}: workflow ${workflowRel} has no job named "${item.entry?.job}"`);
          } else {
            const runSubcommands = extractWorkflowRunSubcommands(jobText);
            const scopeLabel = item.entry?.job ? `job "${item.entry.job}" in ${workflowRel}` : workflowRel;
            if (npmScript) {
              const escaped = npmScript.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const npmRunRe = new RegExp(`^(?:[A-Za-z_][A-Za-z0-9_]*=[^\\s]+\\s+)*npm\\s+run\\s+${escaped}(?:\\s|$)`);
              if (!runSubcommands.some((cmd) => npmRunRe.test(cmd))) {
                errors.push(`${specPath}: ${scopeLabel} does not execute non-commented "npm run ${npmScript}" in an executable run: step`);
              }
            } else {
              const escapedSpec = specPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const directPwRe = new RegExp(`\\bplaywright\\s+test\\b[\\s\\S]*\\b${escapedSpec}(?:\\s|$)`);
              if (!runSubcommands.some((cmd) => directPwRe.test(cmd))) {
                errors.push(`${specPath}: ${scopeLabel} has no executable run: step invoking playwright test on ${specPath}`);
              }
            }
          }
        }
      }
      if (!npmScript && !item.entry?.workflow) {
        errors.push(`${specPath}: ciStatus="wired" requires entry.npmScript or direct workflow reference`);
      }
    }

    // 4. axeTest wiring enforcement for all tests/e2e/**\/*.spec.ts (with frozen exemption set)
    if (specPath.startsWith('tests/e2e/') && discoveredSet.has(specPath)) {
      e2eSpecs.push(specPath);
      if (item.axeExempt) {
        if (!allowedAxeExemptSet.has(specPath)) {
          errors.push(
            `${specPath}: axeExempt=true is frozen to historical exempt paths only (adding or transferring exemptions is forbidden)`,
          );
        }
        if (item.bucket !== 'quarantine-fix') {
          errors.push(`${specPath}: axeExempt=true is only allowed for quarantine-fix specs`);
        }
        if (!item.axeExemptReason) {
          errors.push(`${specPath}: axeExempt=true requires non-empty axeExemptReason`);
        }
        axeExemptE2eCount += 1;
      } else {
        const specRead = readCached(specPath);
        if (specRead.error) {
          errors.push(`${specPath}: invalid spec file: ${specRead.error}`);
        } else if (specRead.source === null) {
          errors.push(`${specPath}: unable to read spec source for axeTest check`);
        } else {
          const axeIssues = checkAxeWiring(specPath, specRead.source);
          if (axeIssues.length > 0) {
            errors.push(...axeIssues);
          } else {
            axeCoveredE2eCount += 1;
          }
        }
      }
    }
  }

  // 4b. Reverse parity check for wired npmScripts: no quarantined, planned, or axeExempt spec may sneak into a wired CI script
  const wiredScripts = new Set(
    [...manifestByPath.values()]
      .filter((it) => it.ciStatus === 'wired' && it.entry?.npmScript)
      .map((it) => it.entry.npmScript),
  );
  for (const scriptName of wiredScripts) {
    const scriptCmd = pkgScripts[scriptName];
    if (!scriptCmd) continue;
    const segments = scriptCmd.split(/&&|\|\||;/).map((s) => s.trim()).filter(Boolean);
    const pwSegment = segments.find((seg) => /(?:^|\s)(?:npx\s+)?playwright\s+test(?:\s|$)/.test(seg));
    if (!pwSegment) continue;
    const explicitSpecs = pwSegment.match(/tests\/[^\s'"]+\.spec\.ts/g) ?? [];
    for (const listedSpec of explicitSpecs) {
      const entry = manifestByPath.get(listedSpec);
      if (!entry) {
        errors.push(`${listedSpec}: executed by wired package.json script "${scriptName}" but missing from manifest`);
      } else if (entry.ciStatus !== 'wired' || entry.entry?.npmScript !== scriptName) {
        errors.push(
          `${listedSpec}: executed by wired package.json script "${scriptName}" without matching manifest authorization (ciStatus="${entry.ciStatus}", entry.npmScript="${entry.entry?.npmScript ?? ''}")`,
        );
      } else if (entry.axeExempt) {
        errors.push(`${listedSpec}: axeExempt spec must not be wired into required CI script "${scriptName}"`);
      }
    }
  }

  // 5. Ratchet checks
  const ratchets = manifest.ratchets ?? {};
  const maxQuarantine = typeof ratchets.maxQuarantineCount === 'number'
    ? Math.min(ratchets.maxQuarantineCount, HARD_MAX_QUARANTINE)
    : HARD_MAX_QUARANTINE;
  if (typeof ratchets.maxQuarantineCount === 'number' && ratchets.maxQuarantineCount > HARD_MAX_QUARANTINE) {
    errors.push(`ratchets.maxQuarantineCount (${ratchets.maxQuarantineCount}) exceeds hard ceiling ${HARD_MAX_QUARANTINE}`);
  }
  if (bucketCounts['quarantine-fix'] > maxQuarantine) {
    errors.push(`quarantine-fix count (${bucketCounts['quarantine-fix']}) exceeds ratchet ${maxQuarantine} (only allowed to decrease)`);
  }

  if (typeof ratchets.maxDeprecatedCount === 'number' && bucketCounts['deprecated-delete'] > ratchets.maxDeprecatedCount) {
    errors.push(`deprecated-delete count (${bucketCounts['deprecated-delete']}) exceeds ratchet ${ratchets.maxDeprecatedCount}`);
  }

  const maxAxeExempt = typeof ratchets.maxAxeExemptE2eSpecs === 'number'
    ? Math.min(ratchets.maxAxeExemptE2eSpecs, HARD_MAX_AXE_EXEMPT)
    : HARD_MAX_AXE_EXEMPT;
  if (typeof ratchets.maxAxeExemptE2eSpecs === 'number' && ratchets.maxAxeExemptE2eSpecs > HARD_MAX_AXE_EXEMPT) {
    errors.push(`ratchets.maxAxeExemptE2eSpecs (${ratchets.maxAxeExemptE2eSpecs}) exceeds hard ceiling ${HARD_MAX_AXE_EXEMPT}`);
  }
  if (axeExemptE2eCount > maxAxeExempt) {
    errors.push(`axeExempt e2e spec count (${axeExemptE2eCount}) exceeds ratchet ${maxAxeExempt}`);
  }

  if (typeof ratchets.minAxeCoveredE2eSpecs === 'number' && axeCoveredE2eCount < ratchets.minAxeCoveredE2eSpecs) {
    errors.push(`axeTest-covered e2e spec count (${axeCoveredE2eCount}) regressed below ratchet ${ratchets.minAxeCoveredE2eSpecs}`);
  }

  if (typeof ratchets.minWiredCiSpecs === 'number' && wiredCount < ratchets.minWiredCiSpecs) {
    errors.push(`wired CI spec count (${wiredCount}) regressed below ratchet ${ratchets.minWiredCiSpecs}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      totalSpecs: discovered.length,
      e2eSpecs: e2eSpecs.length,
      axeCoveredE2eSpecs: axeCoveredE2eCount,
      axeExemptE2eSpecs: axeExemptE2eCount,
      wiredCiSpecs: wiredCount,
      buckets: bucketCounts,
    },
  };
}

function parseCliArgs(argv) {
  let repoRoot = DEFAULT_REPO_ROOT;
  let manifestPath = MANIFEST_REL_PATH;
  let jsonOutput = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repo-root' && argv[i + 1]) {
      repoRoot = path.resolve(argv[++i]);
    } else if (arg === '--manifest' && argv[i + 1]) {
      manifestPath = argv[++i];
    } else if (arg === '--json') {
      jsonOutput = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { repoRoot, manifestPath, jsonOutput };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const { repoRoot, manifestPath, jsonOutput } = parseCliArgs(process.argv.slice(2));
    const result = validateE2eSpecRouting(repoRoot, { manifestPath });
    if (jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log(
        `[e2e-spec-routing] PASS: ${result.summary.totalSpecs} specs (${result.summary.e2eSpecs} in tests/e2e, `
        + `${result.summary.axeCoveredE2eSpecs} axe-wired, ${result.summary.axeExemptE2eSpecs} axe-exempt, `
        + `${result.summary.wiredCiSpecs} CI-wired, ${result.summary.buckets['quarantine-fix']} quarantine-fix)`,
      );
    } else {
      console.error(`[e2e-spec-routing] FAILED (${result.errors.length} issue(s)):`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`[e2e-spec-routing] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
