#!/usr/bin/env node

import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  DimensionMismatchError,
  asStringList,
  assertAllowedArgs,
  assertSafeRepoRelativePath,
  createPixelDiff,
  escapePlaywrightSpecFilter,
  evaluateRedGreenContract,
  getBooleanFlag,
  getSingleStringArg,
  listPngFiles,
  parsePlaywrightJsonReport,
  sanitizeTestStatsForReceipt,
  parseRepeatedArgs,
  sha256File,
  validatePngBuffer,
  validateVideoBuffer,
} from './visual-review-core.mjs';

const defaultSpec = 'tests/e2e/visual-shotbase.spec.ts';
const defaultConfig = 'tests/e2e/playwright.e2e.config.ts';
const defaultProject = 'chromium';
const ALLOWED_ARGS = Object.freeze([
  'help',
  'mode',
  'base',
  'head',
  'out-dir',
  'spec',
  'extra-spec-file',
  'config',
  'project',
  'node-modules-dir',
  'playwright-bin',
  'require-formal',
  'allow-non-linux-probe',
]);

function usage() {
  console.log(`Generate visual triptych or red-green regression evidence for a UI change

Usage:
  # Snapshot triptych mode (default, backward compatible):
  node scripts/visual-review/generate-triptych.mjs \\
    --base <git-ref> --head <git-ref> --out-dir <directory>

  # Red-green regression evidence mode (base MUST FAIL -> head MUST PASS):
  node scripts/visual-review/generate-triptych.mjs \\
    --mode red-green --base <git-ref> --head <git-ref> \\
    --spec tests/e2e/<regression>.spec.ts --out-dir <directory>

Options:
  --mode <snapshot|red-green>  Default: snapshot.
  --base <ref>                 Required base revision.
  --head <ref>                 Required head revision.
  --out-dir <directory>        Required fresh output directory.
  --spec <path>                Repo-relative spec path (required in red-green mode;
                               default in snapshot mode: ${defaultSpec}).
  --extra-spec-file <path>     Repeatable repo-relative file copied from --head into --base
                               in red-green mode (raw bytes preserved).
  --config <path>              Default: ${defaultConfig}.
  --node-modules-dir <path>    Optional complete dependency install for worktree runs.
  --playwright-bin <path>      Optional Playwright CLI binary override.
  --require-formal             Fail unless running on Linux/Chromium CI formal gate.
  --allow-non-linux-probe      Backward-compatible flag; non-Linux defaults to local-preview.
  --help                       Show help.

Linux/Chromium outputs are marked formal=true (evidenceTier="ci-linux-formal").
macOS/Windows local runs succeed as local preview (formal=false, evidenceTier="local-preview")
unless --require-formal is passed.`);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    const stdout = [];
    const stderr = [];
    if (options.capture) {
      child.stdout.on('data', (chunk) => stdout.push(chunk));
      child.stderr.on('data', (chunk) => stderr.push(chunk));
    }
    child.once('error', reject);
    child.once('close', (code) => {
      const stdoutBuffer = Buffer.concat(stdout);
      const stderrBuffer = Buffer.concat(stderr);
      const result = {
        code,
        stdoutBuffer,
        stdout: options.binaryStdout ? '' : stdoutBuffer.toString('utf8'),
        stderr: stderrBuffer.toString('utf8'),
      };
      if (code !== 0 && !options.allowFailure) {
        reject(new Error(
          `${command} ${args.join(' ')} failed (${code})${result.stderr ? `\n${result.stderr}` : ''}`,
        ));
        return;
      }
      resolve(result);
    });
  });
}

async function resolveRepoRoot() {
  const result = await run('git', ['rev-parse', '--show-toplevel'], {
    cwd: process.cwd(),
    capture: true,
  });
  return result.stdout.trim();
}

async function resolveRef(repoRoot, ref) {
  const result = await run('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
    cwd: repoRoot,
    capture: true,
  });
  return result.stdout.trim();
}

async function ensureFreshOutput(outDir) {
  try {
    const entries = await fs.readdir(outDir);
    if (entries.length > 0) {
      throw new Error(`--out-dir must be empty or absent: ${outDir}`);
    }
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      await fs.mkdir(outDir, { recursive: true });
      return;
    }
    throw error;
  }
}

async function prepareWorktree(repoRoot, tempRoot, name, sha, nodeModulesDir, registerCleanup) {
  const worktree = path.join(tempRoot, name);
  await run('git', ['worktree', 'add', '--detach', worktree, sha], { cwd: repoRoot });
  // Register immediately after git worktree add succeeds so cleanup runs even if symlink fails.
  registerCleanup(worktree);
  if (nodeModulesDir) {
    await fs.symlink(nodeModulesDir, path.join(worktree, 'node_modules'), 'dir');
  }
  return worktree;
}

async function assertNoSymlinkEscape(rootDir, relativePath) {
  const parts = relativePath.split('/').filter(Boolean);
  let cursor = path.resolve(rootDir);
  for (const part of parts) {
    cursor = path.join(cursor, part);
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to write through symbolic link inside worktree: ${relativePath}`);
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') break;
      throw error;
    }
  }
}

async function copyFileFromRevision(repoRoot, sha, relativePath, targetWorktree) {
  const safeRel = assertSafeRepoRelativePath(repoRoot, relativePath, '--spec/--extra-spec-file');
  await assertNoSymlinkEscape(targetWorktree, safeRel);
  const result = await run('git', ['show', `${sha}:${safeRel}`], {
    cwd: repoRoot,
    capture: true,
    binaryStdout: true,
  });
  const destination = path.join(targetWorktree, safeRel);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, result.stdoutBuffer);
}

async function writeRedGreenRuntimeReporter(reporterPath) {
  const source = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    '',
    'const hasOwn = (obj, key) => Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));',
    '',
    'function isFixtureTuple(val) {',
    "  return Array.isArray(val) && val.length >= 2 && Boolean(val[1]) && typeof val[1] === 'object';",
    '}',
    '',
    'function isFixtureOption(val) {',
    '  return isFixtureTuple(val) && Boolean(val[1].option);',
    '}',
    '',
    '// Mirrors Playwright 1.60 FixturePool._appendFixtureList option-override interleaving',
    '// (per-layer optionOverrides right after each fixture list that declares { option: true },',
    '// followed by ancestor suite test.use(...) overrides). Also rejects custom browser/context/page overrides.',
    'function resolveTestRuntimeBrowser(test) {',
    '  const regs = new Map();',
    '  const seenBuiltinFn = new Set();',
    '  const TRACKED_KEYS = new Set(["defaultBrowserType", "browserName", "browser", "context", "page"]);',
    '',
    '  const appendFixtures = (fixturesObj, isOptionsOverride) => {',
    "    if (!fixturesObj || typeof fixturesObj !== 'object') return;",
    '    for (const [name, rawEntry] of Object.entries(fixturesObj)) {',
    '      if (!TRACKED_KEYS.has(name)) continue;',
    '      const tuple = isFixtureTuple(rawEntry);',
    '      const tupleOpts = tuple ? rawEntry[1] : null;',
    '      let val = tuple ? rawEntry[0] : rawEntry;',
    '      const prev = regs.get(name) ?? null;',
    '      const option = tupleOpts ? Boolean(tupleOpts.option) : (prev ? prev.option : false);',
    '      let isBuiltin = false;',
    "      if (!isOptionsOverride && typeof val === 'function' && !seenBuiltinFn.has(name)) {",
    '        seenBuiltinFn.add(name);',
    '        isBuiltin = true;',
    '      }',
    '      if (val === undefined && option && prev) {',
    '        let orig = prev;',
    '        while (!orig.optionOverride && orig.super) {',
    '          orig = orig.super;',
    '        }',
    '        val = orig.val;',
    '        isBuiltin = orig.isBuiltin;',
    '      }',
    '      regs.set(name, {',
    '        val,',
    '        isBuiltin,',
    '        option,',
    '        optionOverride: isOptionsOverride,',
    '        super: prev,',
    '      });',
    '    }',
    '  };',
    '',
    '  const parents = [];',
    '  let projectSuite = null;',
    '  for (let cur = test?.parent; cur; cur = cur.parent) {',
    "    if (cur._type === 'project') projectSuite = cur;",
    '    parents.push(cur);',
    '  }',
    '  parents.reverse();',
    '',
    '  const projectObj = projectSuite?._fullProject?.project ?? test?.parent?.project?.() ?? null;',
    "  const projectUse = projectObj?.use && typeof projectObj.use === 'object' ? projectObj.use : {};",
    '',
    '  const typeFixtures = Array.isArray(test?._testType?.fixtures) ? test._testType.fixtures : [];',
    '  if (typeFixtures.length === 0) {',
    '    // Minimal fallback only when _testType metadata is absent; requires explicit projectUse/suite._use.',
    "    regs.set('defaultBrowserType', { val: 'chromium', isBuiltin: true, option: true, optionOverride: false, super: null });",
    "    regs.set('browserName', { val: () => {}, isBuiltin: true, option: true, optionOverride: false, super: null });",
    '    appendFixtures(projectUse, true);',
    '  } else {',
    '    for (const entry of typeFixtures) {',
    '      const fx = entry?.fixtures;',
    "      if (!fx || typeof fx !== 'object') continue;",
    '      appendFixtures(fx, false);',
    '      const selectedOverrides = Object.create(null);',
    '      let hasSelected = false;',
    '      for (const [key, value] of Object.entries(fx)) {',
    '        if (TRACKED_KEYS.has(key) && isFixtureOption(value) && hasOwn(projectUse, key)) {',
    '          selectedOverrides[key] = [projectUse[key], value[1]];',
    '          hasSelected = true;',
    '        }',
    '      }',
    '      if (hasSelected) {',
    '        appendFixtures(selectedOverrides, true);',
    '      }',
    '    }',
    '  }',
    '',
    '  for (const suite of parents) {',
    '    if (Array.isArray(suite?._use)) {',
    '      for (const item of suite._use) {',
    '        appendFixtures(item?.fixtures, false);',
    '      }',
    '    }',
    '  }',
    '',
    '  for (const engineFixture of ["browser", "context", "page"]) {',
    '    const reg = regs.get(engineFixture);',
    '    if (reg && !reg.isBuiltin) {',
    "      return 'unverified';",
    '    }',
    '  }',
    '',
    "  const bReg = regs.get('browserName');",
    '  if (!bReg || bReg.isBuiltin) {',
    "    const dReg = regs.get('defaultBrowserType');",
    "    return typeof dReg?.val === 'string' && dReg.val.trim() ? dReg.val.trim().toLowerCase() : 'unverified';",
    '  }',
    "  if (typeof bReg.val === 'string' && bReg.val.trim()) {",
    '    return bReg.val.trim().toLowerCase();',
    '  }',
    "  return 'unverified';",
    '}',
    '',
    'export default class RedGreenRuntimeBrowserReporter {',
    '  constructor() {',
    '    this.rootDir = process.cwd();',
    '    this.records = new Map();',
    '  }',
    '  onConfigure(config) {',
    "    if (typeof config?.rootDir === 'string' && config.rootDir) {",
    '      this.rootDir = config.rootDir;',
    '    }',
    '  }',
    '  _recordTest(test) {',
    '    if (!test) return;',
    "    const specId = typeof test.id === 'string' ? test.id : '';",
    '    let projectSuite = null;',
    '    const suiteTitles = [];',
    '    for (let cur = test.parent; cur; cur = cur.parent) {',
    "      if (cur._type === 'project') {",
    '        projectSuite = cur;',
    "      } else if ((cur._type === 'file' || cur._type === 'describe') && cur.title) {",
    '        suiteTitles.unshift(cur.title);',
    '      }',
    '    }',
    '    const proj = projectSuite?._fullProject?.project ?? test.parent?.project?.() ?? null;',
    "    const projectName = typeof proj?.name === 'string' && proj.name ? proj.name : 'default';",
    "    const projectId = typeof test._projectId === 'string' && test._projectId",
    '      ? test._projectId',
    "      : (typeof proj?.__projectId === 'string' && proj.__projectId ? proj.__projectId : projectName);",
    "    const rawFile = typeof test.location?.file === 'string' ? test.location.file : '';",
    '    const relFile = rawFile',
    "      ? path.relative(this.rootDir, rawFile).split(path.sep).join('/')",
    "      : '';",
    '    const browserName = resolveTestRuntimeBrowser(test);',
    '    const key = `${projectId}::${specId || JSON.stringify([relFile, ...suiteTitles, test.title ?? ""])}`;',
    '    this.records.set(key, {',
    '      specId,',
    '      projectId,',
    '      projectName,',
    '      file: relFile,',
    '      trail: [...suiteTitles, test.title ?? ""],',
    '      browserName,',
    '    });',
    '  }',
    '  onBegin(config, suite) {',
    '    this.onConfigure(config);',
    "    if (typeof suite?.allTests === 'function') {",
    '      for (const t of suite.allTests()) this._recordTest(t);',
    '    }',
    '  }',
    '  onTestEnd(test) {',
    '    this._recordTest(test);',
    '  }',
    '  onEnd() {',
    '    const outPath = process.env.RED_GREEN_RUNTIME_BROWSERS_FILE;',
    '    if (outPath) {',
    "      fs.writeFileSync(outPath, JSON.stringify([...this.records.values()]), 'utf8');",
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
  await fs.writeFile(reporterPath, source, 'utf8');
}

async function createRedGreenWrapperConfig(worktree, configRel) {
  const origConfigAbs = path.join(worktree, configRel);
  try {
    await fs.access(origConfigAbs);
  } catch {
    return configRel;
  }
  const configDir = path.dirname(origConfigAbs);
  const origBase = path.basename(origConfigAbs);
  const ext = path.extname(origBase) || '.ts';
  const importTarget = `./${origBase}`;
  const wrapperName = `.red-green-harness.config${ext}`;
  const wrapperAbs = path.join(configDir, wrapperName);
  const wrapperRel = path.relative(worktree, wrapperAbs).split(path.sep).join('/');
  await assertNoSymlinkEscape(worktree, wrapperRel);
  const wrapperSource = [
    "import fs from 'node:fs';",
    `import baseConfig from ${JSON.stringify(importTarget)};`,
    "const rawBase = baseConfig && typeof baseConfig === 'object' ? baseConfig : {};",
    "const baseUse = rawBase.use && typeof rawBase.use === 'object' ? rawBase.use : {};",
    "const topLevelName = typeof rawBase.name === 'string' ? rawBase.name.trim() : '';",
    'const resolveBrowserName = (projectUse) => {',
    "  const merged = { ...baseUse, ...(projectUse && typeof projectUse === 'object' ? projectUse : {}) };",
    "  const raw = merged.browserName ?? merged.defaultBrowserType ?? 'chromium';",
    "  return typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : 'unverified';",
    '};',
    'const forcedUse = {',
    "  screenshot: 'on',",
    "  video: 'on',",
    "  trace: 'retain-on-failure',",
    '};',
    'const usedProjectIds = new Set();',
    'const assignProjectId = (name, total) => {',
    "  const base = name || '';",
    '  for (let i = 0; i <= total; i += 1) {',
    "    const candidate = base + (i ? String(i) : '');",
    '    if (!usedProjectIds.has(candidate)) {',
    '      usedProjectIds.add(candidate);',
    '      return candidate;',
    '    }',
    '  }',
    '  return `${base}-${usedProjectIds.size}`;',
    '};',
    'const rawProjects = Array.isArray(rawBase.projects) && rawBase.projects.length > 0 ? rawBase.projects : null;',
    'const projects = rawProjects',
    '  ? rawProjects.map((proj, idx) => {',
    '      const browserName = resolveBrowserName(proj?.use);',
    "      const explicitProjName = proj?.name !== undefined && proj?.name !== null ? String(proj.name).trim() : '';",
    '      const inheritedName = explicitProjName || topLevelName;',
    "      const effectiveName = inheritedName || (rawProjects.length === 1 && browserName === 'chromium' ? 'chromium' : `default-${browserName}-${idx + 1}`);",
    '      const projectId = assignProjectId(effectiveName, rawProjects.length);',
    '      return {',
    '        ...proj,',
    '        name: effectiveName,',
    '        retries: 0,',
    '        use: {',
    '          ...baseUse,',
    "          ...(proj?.use && typeof proj.use === 'object' ? proj.use : {}),",
    '          ...forcedUse,',
    '        },',
    '        metadata: {',
    "          ...(rawBase.metadata && typeof rawBase.metadata === 'object' ? rawBase.metadata : {}),",
    "          ...(proj?.metadata && typeof proj.metadata === 'object' ? proj.metadata : {}),",
    '          redGreenProjectId: projectId,',
    '          redGreenBrowserName: browserName,',
    '          redGreenConfiguredProjectName: inheritedName,',
    '        },',
    '      };',
    '    })',
    '  : (() => {',
    '      const browserName = resolveBrowserName();',
    "      const effectiveName = topLevelName || (browserName === 'chromium' ? 'chromium' : `default-${browserName}`);",
    '      const projectId = assignProjectId(effectiveName, 1);',
    '      return [{',
    '        name: effectiveName,',
    '        retries: 0,',
    '        use: {',
    '          ...baseUse,',
    '          ...forcedUse,',
    '        },',
    '        metadata: {',
    "          ...(rawBase.metadata && typeof rawBase.metadata === 'object' ? rawBase.metadata : {}),",
    '          redGreenProjectId: projectId,',
    '          redGreenBrowserName: browserName,',
    '          redGreenConfiguredProjectName: topLevelName,',
    '        },',
    '      }];',
    '    })();',
    'if (process.env.RED_GREEN_RESOLVED_PROJECTS_FILE) {',
    '  fs.writeFileSync(',
    '    process.env.RED_GREEN_RESOLVED_PROJECTS_FILE,',
    '    JSON.stringify(projects.map((p) => ({',
    '      id: p.metadata.redGreenProjectId,',
    '      name: p.name,',
    '      browserName: p.metadata.redGreenBrowserName,',
    '      configuredName: p.metadata.redGreenConfiguredProjectName,',
    '    }))),',
    "    'utf8',",
    '  );',
    '}',
    'const jsonOut = process.env.PLAYWRIGHT_JSON_OUTPUT_FILE || process.env.PLAYWRIGHT_JSON_OUTPUT_NAME;',
    'const runtimeReporter = process.env.RED_GREEN_RUNTIME_REPORTER_PATH;',
    'const reporter = [',
    "  ['line'],",
    "  jsonOut ? ['json', { outputFile: jsonOut }] : ['json'],",
    '  ...(runtimeReporter ? [[runtimeReporter]] : []),',
    '];',
    'export default {',
    '  ...rawBase,',
    '  retries: 0,',
    '  reporter,',
    '  use: {',
    '    ...baseUse,',
    '    ...forcedUse,',
    '  },',
    '  projects,',
    '};',
    '',
  ].join('\n');
  await fs.writeFile(wrapperAbs, wrapperSource, 'utf8');
  return wrapperRel;
}

async function collectFilesRecursive(rootDir, extensions) {
  const results = [];
  let entries;
  try {
    entries = await fs.readdir(rootDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return results;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFilesRecursive(fullPath, extensions)));
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function sanitizeFlatArtifactName(rootDir, fullPath, fallbackPrefix, index) {
  const rel = path.relative(rootDir, fullPath).replace(/[/\\]+/g, '__');
  const cleaned = rel.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || `${fallbackPrefix}-${index + 1}${path.extname(fullPath)}`;
}

async function stagePhaseArtifacts({ sourceDir, targetDir, outDir, prefix }) {
  const [pngSources, videoSources] = await Promise.all([
    collectFilesRecursive(sourceDir, ['.png']),
    collectFilesRecursive(sourceDir, ['.webm', '.mp4']),
  ]);

  const screenshots = [];
  const screenshotsBySource = new Map();
  const artifactsBySource = new Map();
  const usedNames = new Set();
  for (let i = 0; i < pngSources.length; i += 1) {
    const src = pngSources[i];
    const buffer = await fs.readFile(src);
    const dims = validatePngBuffer(buffer, `${prefix}:${path.basename(src)}`);
    let name = sanitizeFlatArtifactName(sourceDir, src, `${prefix}-shot`, i);
    while (usedNames.has(name)) {
      name = `${i + 1}-${name}`;
    }
    usedNames.add(name);
    const dest = path.join(targetDir, name);
    await fs.writeFile(dest, buffer);
    const digest = await sha256File(dest);
    const stagedEntry = {
      file: path.relative(outDir, dest).split(path.sep).join('/'),
      basename: name,
      sha256: digest.sha256,
      bytes: digest.bytes,
      width: dims.width,
      height: dims.height,
    };
    screenshots.push(stagedEntry);
    const resolvedSrc = path.resolve(src);
    screenshotsBySource.set(resolvedSrc, stagedEntry);
    artifactsBySource.set(resolvedSrc, stagedEntry.file);
    try {
      const realSrc = await fs.realpath(src);
      screenshotsBySource.set(realSrc, stagedEntry);
      artifactsBySource.set(realSrc, stagedEntry.file);
    } catch {
      // Best-effort realpath alias.
    }
  }

  const videos = [];
  for (let i = 0; i < videoSources.length; i += 1) {
    const src = videoSources[i];
    const buffer = await fs.readFile(src);
    const ext = path.extname(src);
    validateVideoBuffer(buffer, ext, `${prefix}:${path.basename(src)}`);
    let name = sanitizeFlatArtifactName(sourceDir, src, `${prefix}-video`, i);
    while (usedNames.has(name)) {
      name = `${i + 1}-${name}`;
    }
    usedNames.add(name);
    const dest = path.join(targetDir, name);
    await fs.writeFile(dest, buffer);
    const digest = await sha256File(dest);
    const videoEntry = {
      file: path.relative(outDir, dest).split(path.sep).join('/'),
      basename: name,
      sha256: digest.sha256,
      bytes: digest.bytes,
    };
    videos.push(videoEntry);
    const resolvedSrc = path.resolve(src);
    artifactsBySource.set(resolvedSrc, videoEntry.file);
    try {
      const realSrc = await fs.realpath(src);
      artifactsBySource.set(realSrc, videoEntry.file);
    } catch {
      // Best-effort realpath alias.
    }
  }

  return { screenshots, screenshotsBySource, artifactsBySource, videos };
}

async function recordRevisionSnapshot({ worktree, spec, config, output, nonLinuxProbe, playwrightBin }) {
  const logPath = path.join(output, 'playwright.log');
  const bin = playwrightBin ?? path.join(worktree, 'node_modules', '.bin', 'playwright');
  const result = await run(
    bin,
    [
      'test',
      '--config',
      config,
      escapePlaywrightSpecFilter(spec),
      '--workers=1',
      '--update-snapshots',
    ],
    {
      cwd: worktree,
      capture: true,
      env: {
        ...process.env,
        CI: '1',
        E2E_DISABLE_VIDEO: '1',
        ...(nonLinuxProbe ? { E2E_VISUAL_LOCAL_PROBE: '1' } : {}),
      },
      allowFailure: true,
    },
  );
  await fs.writeFile(logPath, `${result.stdout}${result.stderr}`, 'utf8');
  if (result.code !== 0) {
    const tail = `${result.stdout}${result.stderr}`.slice(-8_000);
    throw new Error(`Playwright visual record failed (${result.code}); log=${logPath}\n${tail}`);
  }

  const snapshotDirectory = path.join(worktree, `${spec}-snapshots`);
  const platformSuffix = `-chromium-${process.platform}.png`;
  const screenshots = (await listPngFiles(snapshotDirectory))
    .filter((screenshot) => screenshot.endsWith(platformSuffix));
  if (screenshots.length === 0) {
    throw new Error(`No screenshots generated under ${snapshotDirectory}`);
  }
  for (const screenshot of screenshots) {
    await fs.copyFile(screenshot, path.join(output, path.basename(screenshot)));
  }
  return screenshots.map((screenshot) => path.basename(screenshot));
}

async function runRedGreenPhase({
  phase,
  worktree,
  spec,
  config,
  project,
  outputDir,
  outDir,
  tempArtifactsDir,
  reportJsonPath,
  resolvedProjectsPath,
  runtimeReporterPath,
  runtimeBrowsersPath,
  localProbeEnv,
  playwrightBin,
}) {
  const logPath = path.join(outputDir, 'playwright.log');
  const bin = playwrightBin ?? path.join(worktree, 'node_modules', '.bin', 'playwright');
  await fs.mkdir(tempArtifactsDir, { recursive: true });
  await writeRedGreenRuntimeReporter(runtimeReporterPath);
  const effectiveConfig = await createRedGreenWrapperConfig(worktree, config);
  const result = await run(
    bin,
    [
      'test',
      '--config',
      effectiveConfig,
      `--project=${project}`,
      escapePlaywrightSpecFilter(spec),
      '--workers=1',
      '--retries=0',
      '--output',
      tempArtifactsDir,
    ],
    {
      cwd: worktree,
      capture: true,
      env: {
        ...process.env,
        CI: '1',
        E2E_RECORD_VIDEO: '1',
        E2E_DISABLE_VIDEO: '0',
        E2E_VISUAL_LOCAL_PROBE: localProbeEnv ? '1' : '0',
        PLAYWRIGHT_JSON_OUTPUT_NAME: reportJsonPath,
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportJsonPath,
        RED_GREEN_RESOLVED_PROJECTS_FILE: resolvedProjectsPath,
        RED_GREEN_RUNTIME_REPORTER_PATH: runtimeReporterPath,
        RED_GREEN_RUNTIME_BROWSERS_FILE: runtimeBrowsersPath,
        RED_GREEN_PHASE: phase,
        RED_GREEN_ARTIFACT_DIR: tempArtifactsDir,
        RED_GREEN_SPEC: spec,
        RED_GREEN_PROJECT: project,
      },
      allowFailure: true,
    },
  );
  await fs.writeFile(logPath, `${result.stdout}${result.stderr}`, 'utf8');

  const resolvedProjectsById = new Map();
  const resolvedProjectIdsByName = new Map();
  try {
    const resolvedRaw = JSON.parse(await fs.readFile(resolvedProjectsPath, 'utf8'));
    if (Array.isArray(resolvedRaw)) {
      for (const item of resolvedRaw) {
        const pName = typeof item?.name === 'string' ? item.name.trim() : '';
        const pId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : pName;
        const bName = typeof item?.browserName === 'string' ? item.browserName.trim().toLowerCase() : '';
        if (pId && bName) {
          resolvedProjectsById.set(pId, bName);
          if (!resolvedProjectIdsByName.has(pName)) resolvedProjectIdsByName.set(pName, []);
          resolvedProjectIdsByName.get(pName).push(pId);
        }
      }
    }
  } catch {
    // Wrapper resolution file may be absent if config failed to load.
  }

  let runtimeRecords = [];
  try {
    const runtimeRaw = JSON.parse(await fs.readFile(runtimeBrowsersPath, 'utf8'));
    if (Array.isArray(runtimeRaw)) runtimeRecords = runtimeRaw;
  } catch {
    // Runtime reporter output may be absent if Playwright crashed before reporter completion.
  }

  const runtimeBySpecAndProj = new Map();
  const runtimeByTrailAndProj = new Map();
  const addRuntimeEntry = (map, key, browserName) => {
    if (!key) return;
    const prev = map.get(key);
    if (!prev) map.set(key, browserName);
    else if (prev !== browserName) map.set(key, 'ambiguous');
  };
  for (const rec of runtimeRecords) {
    const pId = typeof rec?.projectId === 'string' && rec.projectId ? rec.projectId : '';
    const sId = typeof rec?.specId === 'string' && rec.specId ? rec.specId : '';
    const bName = typeof rec?.browserName === 'string' && rec.browserName.trim()
      ? rec.browserName.trim().toLowerCase()
      : 'unverified';
    if (pId && sId) {
      addRuntimeEntry(runtimeBySpecAndProj, `${pId}::${sId}`, bName);
    }
    if (pId && Array.isArray(rec?.trail)) {
      const fileRel = typeof rec?.file === 'string' ? rec.file : '';
      addRuntimeEntry(runtimeByTrailAndProj, `${pId}::${JSON.stringify([fileRel, ...rec.trail])}`, bName);
      addRuntimeEntry(runtimeByTrailAndProj, `${pId}::${JSON.stringify(['', ...rec.trail])}`, bName);
    }
  }

  let rawTestStats = null;
  try {
    const rawReport = JSON.parse(await fs.readFile(reportJsonPath, 'utf8'));
    rawTestStats = parsePlaywrightJsonReport(rawReport);
    if (rawTestStats) {
      const hasOwnProp = (obj, key) => Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
      const mergedById = Object.create(null);
      for (const [k, v] of resolvedProjectsById.entries()) mergedById[k] = v;
      if (rawTestStats.projectBrowsersById) {
        for (const [k, v] of Object.entries(rawTestStats.projectBrowsersById)) mergedById[k] = v;
      }
      rawTestStats.projectBrowsersById = mergedById;

      const mergedIdsByName = Object.create(null);
      if (rawTestStats.projectIdsByName) {
        for (const [k, v] of Object.entries(rawTestStats.projectIdsByName)) {
          if (Array.isArray(v)) mergedIdsByName[k] = [...v];
        }
      }
      for (const [pName, ids] of resolvedProjectIdsByName.entries()) {
        const existing = hasOwnProp(mergedIdsByName, pName) ? mergedIdsByName[pName] : [];
        mergedIdsByName[pName] = [...new Set([...existing, ...ids])];
      }
      rawTestStats.projectIdsByName = mergedIdsByName;
      rawTestStats.tests = rawTestStats.tests.map((t) => {
        const pId = t.projectId || t.projectName || 'default';
        let parsedIdArr = null;
        try {
          parsedIdArr = JSON.parse(t.id);
        } catch {
          parsedIdArr = null;
        }
        const trailKeyFull = Array.isArray(parsedIdArr)
          ? `${pId}::${JSON.stringify([parsedIdArr[0] ?? '', ...parsedIdArr.slice(2)])}`
          : '';
        const trailKeyNoFile = Array.isArray(parsedIdArr)
          ? `${pId}::${JSON.stringify(['', ...parsedIdArr.slice(2)])}`
          : '';
        const runtimeBrowser = (t.specId ? runtimeBySpecAndProj.get(`${pId}::${t.specId}`) : undefined)
          ?? (trailKeyFull ? runtimeByTrailAndProj.get(trailKeyFull) : undefined)
          ?? (trailKeyNoFile ? runtimeByTrailAndProj.get(trailKeyNoFile) : undefined);
        if (runtimeBrowser) {
          return {
            ...t,
            browserName: runtimeBrowser,
            browserVerifiedAtRuntime: runtimeBrowser !== 'unverified' && runtimeBrowser !== 'ambiguous',
          };
        }
        const fallbackConfigBrowser = t.browserName ?? (rawTestStats.projectBrowsersById && Object.prototype.hasOwnProperty.call(rawTestStats.projectBrowsersById, pId) ? rawTestStats.projectBrowsersById[pId] : null);
        return {
          ...t,
          browserName: fallbackConfigBrowser,
          browserVerifiedAtRuntime: Boolean(t.browserVerifiedAtRuntime),
        };
      });
    }
  } catch {
    // Missing or invalid Playwright JSON report leaves rawTestStats null for fail-closed handling.
  }

  const staged = await stagePhaseArtifacts({
    sourceDir: tempArtifactsDir,
    targetDir: outputDir,
    outDir,
    prefix: phase,
  });

  const matchingTests = (rawTestStats?.tests ?? []).filter((t) => t.projectName === project);
  const executedPids = new Set(matchingTests.map((t) => t.projectId || t.projectName).filter(Boolean));
  const phaseBrowsers = new Set();
  for (const t of matchingTests) {
    if (t.browserName) phaseBrowsers.add(t.browserName);
  }
  const ownIdsForProject = (rawTestStats?.projectIdsByName && Object.prototype.hasOwnProperty.call(rawTestStats.projectIdsByName, project))
    ? rawTestStats.projectIdsByName[project]
    : (resolvedProjectIdsByName.get(project) ?? []);
  for (const pid of ownIdsForProject) {
    if (executedPids.has(pid)) continue;
    const mapped = (rawTestStats?.projectBrowsersById && Object.prototype.hasOwnProperty.call(rawTestStats.projectBrowsersById, pid))
      ? rawTestStats.projectBrowsersById[pid]
      : resolvedProjectsById.get(pid);
    if (mapped) phaseBrowsers.add(mapped);
  }
  const activeTests = phase === 'before'
    ? matchingTests.filter((t) => t.status === 'unexpected')
    : matchingTests.filter((t) => t.isPassed && !t.isSkipped);
  const allActiveRuntimeVerified = activeTests.length > 0
    && activeTests.every((t) => t.browserVerifiedAtRuntime && t.browserName && t.browserName !== 'ambiguous' && t.browserName !== 'unverified');
  const resolvedBrowser = phaseBrowsers.size === 1
    ? [...phaseBrowsers][0]
    : (phaseBrowsers.size > 1 ? 'ambiguous' : null);

  const sanitizedTestStats = rawTestStats
    ? sanitizeTestStatsForReceipt(rawTestStats, staged.artifactsBySource)
    : null;

  return {
    exitCode: result.code,
    rawTestStats,
    testStats: sanitizedTestStats,
    resolvedBrowser,
    runtimeVerifiedChromium: allActiveRuntimeVerified && resolvedBrowser === 'chromium',
    log: path.relative(outDir, logPath).split(path.sep).join('/'),
    screenshots: staged.screenshots,
    screenshotsBySource: staged.screenshotsBySource,
    artifactsBySource: staged.artifactsBySource,
    videos: staged.videos,
  };
}

async function generateDiffs(beforeDir, afterDir, diffDir, names) {
  const metrics = [];
  for (const name of names) {
    const [before, after] = await Promise.all([
      fs.readFile(path.join(beforeDir, name)),
      fs.readFile(path.join(afterDir, name)),
    ]);
    const result = createPixelDiff(before, after);
    const diffName = name.replace(/\.png$/, '-diff.png');
    await fs.writeFile(path.join(diffDir, diffName), result.buffer);
    metrics.push({
      screenshot: name,
      diff: diffName,
      width: result.width,
      height: result.height,
      changedPixels: result.changedPixels,
      maskedPixels: result.maskedPixels,
      scoredPixels: result.scoredPixels,
      changedRatio: result.changedRatio,
    });
  }
  return metrics;
}

const SNAPSHOT_ASSERTION_ATTACHMENT_RE = /^(.+)-(expected|previous|actual|diff)(?:\.png)?$/i;
const AUTO_SCREENSHOT_ORDINAL_RE = /(?:^|[/\\]|__)test-(?:failed|finished)-(\d+)\.png$/i;

function classifyPngAttachments(attachments, bySourceMap) {
  const auto = [];
  const customByName = new Map();
  const assertionDiagnostics = [];
  if (!Array.isArray(attachments) || !bySourceMap) {
    return { auto, customByName, assertionDiagnostics };
  }
  for (const att of attachments) {
    if (!att || typeof att.path !== 'string' || !att.path.trim()) continue;
    const isPng = att.contentType === 'image/png' || att.path.toLowerCase().endsWith('.png');
    if (!isPng) continue;
    const staged = bySourceMap.get(path.resolve(att.path));
    if (!staged) continue;
    const rawName = String(att.name ?? '').trim();
    const baseFileName = path.basename(att.path);
    if (rawName === 'screenshot') {
      const ordMatch = AUTO_SCREENSHOT_ORDINAL_RE.exec(att.path)
        ?? AUTO_SCREENSHOT_ORDINAL_RE.exec(staged.basename);
      const ordinal = ordMatch ? Number.parseInt(ordMatch[1], 10) : null;
      auto.push({ staged, ordinal });
      continue;
    }
    if (
      SNAPSHOT_ASSERTION_ATTACHMENT_RE.test(rawName)
      || SNAPSHOT_ASSERTION_ATTACHMENT_RE.test(baseFileName)
    ) {
      assertionDiagnostics.push({ staged, name: rawName || baseFileName });
      continue;
    }
    const key = rawName || baseFileName;
    if (!customByName.has(key)) customByName.set(key, []);
    customByName.get(key).push(staged);
  }
  return { auto, customByName, assertionDiagnostics };
}

function pairClassifiedTestScreenshots(baseClassified, headClassified, testId) {
  const paired = [];
  if (baseClassified.auto.length > 0 && headClassified.auto.length > 0) {
    const baseHasUniqueOrdinals = baseClassified.auto.every((item) => item.ordinal != null)
      && new Set(baseClassified.auto.map((item) => item.ordinal)).size === baseClassified.auto.length;
    const headHasUniqueOrdinals = headClassified.auto.every((item) => item.ordinal != null)
      && new Set(headClassified.auto.map((item) => item.ordinal)).size === headClassified.auto.length;

    if (baseHasUniqueOrdinals && headHasUniqueOrdinals) {
      const headByOrd = new Map(headClassified.auto.map((item) => [item.ordinal, item.staged]));
      const sortedBase = [...baseClassified.auto].sort((a, b) => a.ordinal - b.ordinal);
      for (const bItem of sortedBase) {
        const matchedHead = headByOrd.get(bItem.ordinal);
        if (matchedHead) {
          paired.push({ testId, before: bItem.staged, after: matchedHead });
        }
      }
    }
    if (paired.length === 0) {
      const count = Math.min(baseClassified.auto.length, headClassified.auto.length);
      for (let i = 0; i < count; i += 1) {
        paired.push({
          testId,
          before: baseClassified.auto[i].staged,
          after: headClassified.auto[i].staged,
        });
      }
    }
  }

  for (const [customName, baseList] of baseClassified.customByName.entries()) {
    const headList = headClassified.customByName.get(customName) ?? [];
    const count = Math.min(baseList.length, headList.length);
    for (let i = 0; i < count; i += 1) {
      paired.push({ testId, before: baseList[i], after: headList[i] });
    }
  }

  return paired;
}

async function generateRedGreenDiffs({
  outDir,
  beforeDir,
  afterDir,
  diffDir,
  beforeShots,
  afterShots,
  beforeBySource,
  afterBySource,
  baseTestStats,
  headTestStats,
}) {
  const pairs = [];
  const baseFailedTests = Array.isArray(baseTestStats?.tests)
    ? baseTestStats.tests.filter((t) => t.status === 'unexpected')
    : [];
  const headById = new Map((headTestStats?.tests ?? []).map((t) => [t.id, t]));
  const hasAnyAttachments = [...(baseTestStats?.tests ?? []), ...(headTestStats?.tests ?? [])]
    .some((t) => Array.isArray(t.attachments) && t.attachments.length > 0);

  if (hasAnyAttachments && baseFailedTests.length > 0) {
    for (const baseTest of baseFailedTests) {
      const headTest = headById.get(baseTest.id);
      const baseClassified = classifyPngAttachments(baseTest.attachments, beforeBySource);
      const headClassified = classifyPngAttachments(headTest?.attachments, afterBySource);
      const testPairs = pairClassifiedTestScreenshots(baseClassified, headClassified, baseTest.id);
      if (testPairs.length === 0) {
        throw new Error(
          `Red-green gate rejected: red-to-green test "${baseTest.id}" is missing comparable paired automatic/named PNG screenshots `
          + `(baseAuto=${baseClassified.auto.length}, headAuto=${headClassified.auto.length}, baseAssertionDiag=${baseClassified.assertionDiagnostics.length})`,
        );
      }
      pairs.push(...testPairs);
    }
  } else {
    const afterByName = new Map(afterShots.map((shot) => [shot.basename, shot]));
    for (const bShot of beforeShots) {
      const exact = afterByName.get(bShot.basename);
      if (exact) {
        pairs.push({ testId: null, before: bShot, after: exact });
      }
    }
    if (pairs.length === 0 && beforeShots.length > 0 && afterShots.length > 0) {
      const pairCount = Math.min(beforeShots.length, afterShots.length);
      for (let i = 0; i < pairCount; i += 1) {
        pairs.push({ testId: null, before: beforeShots[i], after: afterShots[i] });
      }
    }
  }

  const diffs = [];
  for (let i = 0; i < pairs.length; i += 1) {
    const { testId, before: bShot, after: aShot } = pairs[i];
    const [beforeBuf, afterBuf] = await Promise.all([
      fs.readFile(path.join(beforeDir, bShot.basename)),
      fs.readFile(path.join(afterDir, aShot.basename)),
    ]);
    try {
      const result = createPixelDiff(beforeBuf, afterBuf);
      const diffName = `pair-${i + 1}-diff.png`;
      const diffPath = path.join(diffDir, diffName);
      await fs.writeFile(diffPath, result.buffer);
      const digest = await sha256File(diffPath);
      diffs.push({
        status: 'generated',
        ...(testId ? { testId } : {}),
        before: bShot.file,
        after: aShot.file,
        diff: path.relative(outDir, diffPath).split(path.sep).join('/'),
        sha256: digest.sha256,
        bytes: digest.bytes,
        width: result.width,
        height: result.height,
        changedPixels: result.changedPixels,
        maskedPixels: result.maskedPixels,
        scoredPixels: result.scoredPixels,
        changedRatio: result.changedRatio,
      });
    } catch (error) {
      if (error instanceof DimensionMismatchError) {
        diffs.push({
          status: 'skipped-dimension-mismatch',
          ...(testId ? { testId } : {}),
          before: bShot.file,
          after: aShot.file,
          error: error.message,
        });
      } else {
        throw error;
      }
    }
  }
  return diffs;
}

async function listRegisteredWorktrees(repoRoot) {
  const result = await run('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoRoot,
    capture: true,
    allowFailure: true,
  });
  if (result.code !== 0) {
    throw new Error(
      `git worktree list --porcelain failed (${result.code}): ${result.stderr || result.stdout}`,
    );
  }
  const paths = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      paths.push(path.resolve(line.slice('worktree '.length).trim()));
    }
  }
  return paths;
}

async function removeTempWorktree(repoRoot, worktree) {
  if (!worktree) return;
  const resolvedTarget = path.resolve(worktree);
  let realTarget = resolvedTarget;
  try {
    realTarget = await fs.realpath(resolvedTarget);
  } catch {
    // Directory may already be absent.
  }

  const result = await run('git', ['worktree', 'remove', '--force', worktree], {
    cwd: repoRoot,
    capture: true,
    allowFailure: true,
  });

  let stillExists = false;
  try {
    await fs.access(worktree);
    stillExists = true;
  } catch {
    // Directory no longer exists after worktree removal.
  }
  const registered = await listRegisteredWorktrees(repoRoot);
  const stillRegistered = registered.some((wt) => wt === resolvedTarget || wt === realTarget);
  if (result.code !== 0 || stillExists || stillRegistered) {
    throw new Error(
      `Failed to cleanly remove temporary worktree ${worktree} `
      + `(code=${result.code}, stillExists=${stillExists}, stillRegistered=${stillRegistered}): ${result.stderr || result.stdout}`,
    );
  }
}

async function main() {
  const args = parseRepeatedArgs(process.argv.slice(2));
  assertAllowedArgs(args, ALLOWED_ARGS);
  if (getBooleanFlag(args, 'help', false)) {
    usage();
    return;
  }

  const mode = getSingleStringArg(args, 'mode') ?? 'snapshot';
  if (mode !== 'snapshot' && mode !== 'red-green') {
    throw new Error('--mode must be snapshot or red-green');
  }
  const baseRef = getSingleStringArg(args, 'base');
  const headRef = getSingleStringArg(args, 'head');
  if (!baseRef || !headRef) {
    throw new Error('--base and --head are required');
  }
  const outDirArg = getSingleStringArg(args, 'out-dir');
  if (!outDirArg) throw new Error('--out-dir is required');

  const requireFormal = getBooleanFlag(args, 'require-formal', false);
  const allowNonLinuxProbe = getBooleanFlag(args, 'allow-non-linux-probe', false);
  const project = (getSingleStringArg(args, 'project') ?? defaultProject).trim();
  if (!project) {
    throw new Error('--project must be a non-empty Playwright project name');
  }
  if (requireFormal && (process.platform !== 'linux' || allowNonLinuxProbe)) {
    throw new Error(
      `--require-formal enforces Linux/Chromium CI gate; current platform=${process.platform}, project=${project}.`,
    );
  }
  const localProbeEnv = process.platform !== 'linux' || allowNonLinuxProbe;

  const repoRoot = await resolveRepoRoot();
  const outDir = path.resolve(outDirArg);
  const specArg = getSingleStringArg(args, 'spec');
  const rawSpec = specArg ?? (mode === 'snapshot' ? defaultSpec : '');
  if (!rawSpec) {
    throw new Error('--spec is required in red-green mode');
  }
  const rawConfig = getSingleStringArg(args, 'config') ?? defaultConfig;
  const rawExtraSpecFiles = asStringList(args['extra-spec-file']);

  const spec = assertSafeRepoRelativePath(repoRoot, rawSpec, '--spec');
  const config = assertSafeRepoRelativePath(repoRoot, rawConfig, '--config');
  const extraSpecFiles = rawExtraSpecFiles.map((file) => (
    assertSafeRepoRelativePath(repoRoot, file, '--extra-spec-file')
  ));

  const playwrightBinArg = getSingleStringArg(args, 'playwright-bin');
  const playwrightBin = playwrightBinArg ? path.resolve(playwrightBinArg) : null;
  const nodeModulesArg = getSingleStringArg(args, 'node-modules-dir');
  const requestedNodeModules = nodeModulesArg
    ? path.resolve(nodeModulesArg)
    : path.join(repoRoot, 'node_modules');

  let nodeModulesDir = requestedNodeModules;
  try {
    await fs.access(nodeModulesDir);
  } catch (error) {
    if (playwrightBin && !nodeModulesArg) {
      nodeModulesDir = null;
    } else {
      throw error;
    }
  }

  const [baseSha, headSha] = await Promise.all([
    resolveRef(repoRoot, baseRef),
    resolveRef(repoRoot, headRef),
  ]);
  if (mode === 'red-green' && baseSha === headSha) {
    throw new Error(
      `Red-green gate rejected: --base and --head resolve to the same commit (${baseSha})`,
    );
  }
  if (mode === 'red-green') {
    await run('git', ['cat-file', '-e', `${headSha}:${spec}`], {
      cwd: repoRoot,
      capture: true,
    });
    for (const extra of extraSpecFiles) {
      await run('git', ['cat-file', '-e', `${headSha}:${extra}`], {
        cwd: repoRoot,
        capture: true,
      });
    }
  }

  await ensureFreshOutput(outDir);

  const beforeDir = path.join(outDir, 'before');
  const afterDir = path.join(outDir, 'after');
  const diffDir = path.join(outDir, 'diff');
  await Promise.all([
    fs.mkdir(beforeDir, { recursive: true }),
    fs.mkdir(afterDir, { recursive: true }),
    fs.mkdir(diffDir, { recursive: true }),
  ]);

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'code-agent-vlm-triptych-'));
  const activeWorktrees = new Set();
  const registerWorktree = (wt) => activeWorktrees.add(wt);
  const cleanupWorktree = async (wt) => {
    if (!wt) return;
    await removeTempWorktree(repoRoot, wt);
    activeWorktrees.delete(wt);
  };

  let primaryError = null;
  const cleanupErrors = [];
  try {
    if (mode === 'red-green') {
      const baseWorktree = await prepareWorktree(
        repoRoot,
        tempRoot,
        'base',
        baseSha,
        nodeModulesDir,
        registerWorktree,
      );
      await copyFileFromRevision(repoRoot, headSha, spec, baseWorktree);
      for (const extra of extraSpecFiles) {
        await copyFileFromRevision(repoRoot, headSha, extra, baseWorktree);
      }
      const beforePhase = await runRedGreenPhase({
        phase: 'before',
        worktree: baseWorktree,
        spec,
        config,
        project,
        outputDir: beforeDir,
        outDir,
        tempArtifactsDir: path.join(tempRoot, 'artifacts-before'),
        reportJsonPath: path.join(tempRoot, 'report-before.json'),
        resolvedProjectsPath: path.join(tempRoot, 'projects-before.json'),
        runtimeReporterPath: path.join(tempRoot, 'runtime-reporter-before.mjs'),
        runtimeBrowsersPath: path.join(tempRoot, 'runtime-browsers-before.json'),
        localProbeEnv,
        playwrightBin,
      });
      await cleanupWorktree(baseWorktree);

      // Fail fast if base unexpectedly passed, timed out, or crashed before a real assertion failure.
      const baseFailedTests = Array.isArray(beforePhase.testStats?.tests)
        ? beforePhase.testStats.tests.filter((t) => t.status === 'unexpected')
        : [];
      const baseHasValidAssertionFailure = beforePhase.exitCode !== 0
        && beforePhase.testStats
        && beforePhase.testStats.topLevelErrors === 0
        && beforePhase.testStats.unexpected >= 1
        && baseFailedTests.length >= 1
        && !baseFailedTests.some((t) => t.isTimeout || t.isInfraError)
        && baseFailedTests.some((t) => t.isAssertionFailure);

      if (!baseHasValidAssertionFailure) {
        evaluateRedGreenContract({
          baseSha,
          headSha,
          baseRef,
          headRef,
          spec,
          config,
          project,
          browser: beforePhase.resolvedBrowser,
          baseExitCode: beforePhase.exitCode,
          headExitCode: 0,
          baseTestStats: beforePhase.testStats,
          headTestStats: { topLevelErrors: 0, expected: 1, unexpected: 0, flaky: 0, skipped: 0, tests: [] },
          before: {
            log: beforePhase.log,
            screenshots: beforePhase.screenshots,
            videos: beforePhase.videos,
          },
          after: { screenshots: [], videos: [] },
          platform: process.platform,
          formal: requireFormal || (!localProbeEnv && beforePhase.runtimeVerifiedChromium),
        });
      }
      if (requireFormal && !beforePhase.runtimeVerifiedChromium) {
        throw new Error(
          `--require-formal enforces Linux/Chromium CI gate; base phase runtime browser was not verified Chromium `
          + `(platform=${process.platform}, project=${project}, baseBrowser=${beforePhase.resolvedBrowser ?? 'unverified'}).`,
        );
      }

      const headWorktree = await prepareWorktree(
        repoRoot,
        tempRoot,
        'head',
        headSha,
        nodeModulesDir,
        registerWorktree,
      );
      const afterPhase = await runRedGreenPhase({
        phase: 'after',
        worktree: headWorktree,
        spec,
        config,
        project,
        outputDir: afterDir,
        outDir,
        tempArtifactsDir: path.join(tempRoot, 'artifacts-after'),
        reportJsonPath: path.join(tempRoot, 'report-after.json'),
        resolvedProjectsPath: path.join(tempRoot, 'projects-after.json'),
        runtimeReporterPath: path.join(tempRoot, 'runtime-reporter-after.mjs'),
        runtimeBrowsersPath: path.join(tempRoot, 'runtime-browsers-after.json'),
        localProbeEnv,
        playwrightBin,
      });
      await cleanupWorktree(headWorktree);

      const formal = !localProbeEnv
        && beforePhase.runtimeVerifiedChromium
        && afterPhase.runtimeVerifiedChromium;
      const resolvedBrowser = (beforePhase.resolvedBrowser && beforePhase.resolvedBrowser === afterPhase.resolvedBrowser)
        ? afterPhase.resolvedBrowser
        : (afterPhase.resolvedBrowser ?? beforePhase.resolvedBrowser ?? null);
      if (requireFormal && !formal) {
        throw new Error(
          `--require-formal enforces Linux/Chromium CI gate; runtime browser verification failed `
          + `(platform=${process.platform}, project=${project}, baseBrowser=${beforePhase.resolvedBrowser ?? 'unverified'}, headBrowser=${afterPhase.resolvedBrowser ?? 'unverified'}).`,
        );
      }

      // Validate full contract (exit codes, real test stats, project & actual browser match, non-empty PNG + video on both sides) BEFORE diff/receipt.
      const preDiffReceipt = evaluateRedGreenContract({
        baseSha,
        headSha,
        baseRef,
        headRef,
        spec,
        config,
        project,
        browser: resolvedBrowser,
        baseExitCode: beforePhase.exitCode,
        headExitCode: afterPhase.exitCode,
        baseTestStats: beforePhase.testStats,
        headTestStats: afterPhase.testStats,
        before: {
          log: beforePhase.log,
          screenshots: beforePhase.screenshots,
          videos: beforePhase.videos,
        },
        after: {
          log: afterPhase.log,
          screenshots: afterPhase.screenshots,
          videos: afterPhase.videos,
        },
        diffs: [],
        platform: process.platform,
        formal,
      });

      const diffs = await generateRedGreenDiffs({
        outDir,
        beforeDir,
        afterDir,
        diffDir,
        beforeShots: beforePhase.screenshots,
        afterShots: afterPhase.screenshots,
        beforeBySource: beforePhase.screenshotsBySource,
        afterBySource: afterPhase.screenshotsBySource,
        baseTestStats: beforePhase.rawTestStats,
        headTestStats: afterPhase.rawTestStats,
      });

      const receipt = {
        ...preDiffReceipt,
        diffs,
      };
      const receiptPath = path.join(outDir, 'red-green-receipt.json');
      await fs.writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
      console.log(`Red-green receipt: ${receiptPath}`);
      console.log(
        `Contract: base=${baseSha.slice(0, 10)} FAIL (exit=${beforePhase.exitCode}, unexpected=${beforePhase.testStats.unexpected}) -> `
        + `head=${headSha.slice(0, 10)} PASS (exit=${afterPhase.exitCode}, expected=${afterPhase.testStats.expected})`,
      );
      console.log(
        `Evidence tier: ${receipt.evidenceTier} (platform=${receipt.platform}, formal=${receipt.formal})`,
      );
      return;
    }

    // Snapshot mode (backward compatible)
    const formal = !localProbeEnv && project.toLowerCase() === 'chromium';
    if (requireFormal && !formal) {
      throw new Error(
        `--require-formal enforces Linux/Chromium CI gate; current platform=${process.platform}, project=${project}.`,
      );
    }
    const baseWorktree = await prepareWorktree(
      repoRoot,
      tempRoot,
      'base',
      baseSha,
      nodeModulesDir,
      registerWorktree,
    );
    const beforeNames = await recordRevisionSnapshot({
      worktree: baseWorktree,
      spec,
      config,
      output: beforeDir,
      nonLinuxProbe: !formal,
      playwrightBin,
    });
    await cleanupWorktree(baseWorktree);

    const headWorktree = await prepareWorktree(
      repoRoot,
      tempRoot,
      'head',
      headSha,
      nodeModulesDir,
      registerWorktree,
    );
    const afterNames = await recordRevisionSnapshot({
      worktree: headWorktree,
      spec,
      config,
      output: afterDir,
      nonLinuxProbe: !formal,
      playwrightBin,
    });
    await cleanupWorktree(headWorktree);

    if (JSON.stringify(beforeNames) !== JSON.stringify(afterNames)) {
      throw new Error(
        `Base/head screenshot sets differ: before=${beforeNames.join(',')} after=${afterNames.join(',')}`,
      );
    }
    const metrics = await generateDiffs(beforeDir, afterDir, diffDir, beforeNames);
    const manifest = {
      schemaVersion: 1,
      mode: 'snapshot',
      generatedAt: new Date().toISOString(),
      draftInputOnly: true,
      formal,
      evidenceTier: formal ? 'ci-linux-formal' : 'local-preview',
      platform: process.platform,
      browser: 'chromium',
      base: { ref: baseRef, sha: baseSha },
      head: { ref: headRef, sha: headSha },
      spec,
      config,
      snapshotPathTemplate: '{testDir}/{testFilePath}-snapshots/{arg}-chromium-{platform}{ext}',
      maskPolicy: 'Union of Playwright #FF00FF mask pixels is excluded from changedPixels/scoredPixels.',
      screenshots: metrics,
    };
    await fs.writeFile(
      path.join(outDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    );
    console.log(`Triptych artifacts: ${outDir}`);
    console.log(`Formal Linux/Chromium evidence: ${formal ? 'yes' : 'no (local preview only)'}`);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    for (const wt of [...activeWorktrees]) {
      try {
        await cleanupWorktree(wt);
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    await fs.rm(tempRoot, { recursive: true, force: true });
    if (primaryError && cleanupErrors.length > 0) {
      for (const err of cleanupErrors) {
        console.error(err instanceof Error ? err.message : String(err));
      }
    }
  }
  if (!primaryError && cleanupErrors.length > 0) {
    throw cleanupErrors[0];
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
