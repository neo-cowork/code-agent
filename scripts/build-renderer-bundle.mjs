#!/usr/bin/env node
// ============================================================================
// 前端热更：构建 + 签名 renderer bundle（独立于整包发版）
// ============================================================================
// 这才是「省发版」的真义：前端改动只跑这个（~1min），不走 cargo build/公证（~25min）。
//
// 流程：vite build → tar(dist/renderer) → sha256 → manifest → 控制面验签 envelope。
// 产物 manifest.json + bundle.tar.gz 由 CI 用 ossutil 传到
// oss://bucket/renderer-bundle/latest/ + 版本快照 renderer-bundle/v${VERSION}/。
//
// 兜底：缺签名 key 时（非 dry-run）fail closed，绝不产出未签名 manifest。

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectRendererShellCapabilities } from './renderer-capability-scanner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
export const SHELL_CAPABILITY_GATE_MIN_VERSION = '0.16.93';
export const RENDERER_ROLLBACK_MIN_VERSION = '0.16.93';
export const DEFAULT_RENDERER_BUNDLE_MANIFEST_TTL_SECONDS = 365 * 24 * 60 * 60;

let tsxRegistered = false;
async function importTypeScriptModule(filePath) {
  const moduleUrl = pathToFileURL(path.resolve(filePath)).href;
  try {
    return await import(moduleUrl);
  } catch (error) {
    if (
      !tsxRegistered
      && !globalThis.__vitest_worker__
      && (error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'ERR_UNKNOWN_FILE_EXTENSION')
    ) {
      const { register } = await import('tsx/esm/api');
      register();
      tsxRegistered = true;
      return import(`${moduleUrl}?tsx=1`);
    }
    throw error;
  }
}

/** 计算文件 sha256（hex），文件缺失则抛错（fail closed）。 */
function fileSha256(filePath) {
  const bytes = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function compareArchiveEntryNames(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function collectRendererArchiveEntries(rendererDir, relativeDir = '') {
  const absoluteDir = path.join(rendererDir, relativeDir);
  const entries = [];
  for (const name of fs.readdirSync(absoluteDir).sort(compareArchiveEntryNames)) {
    const relativePath = relativeDir ? path.join(relativeDir, name) : name;
    const absolutePath = path.join(rendererDir, relativePath);
    const stat = fs.lstatSync(absolutePath);
    if (stat.isDirectory()) {
      entries.push(...collectRendererArchiveEntries(rendererDir, relativePath));
    } else if (stat.isFile() || stat.isSymbolicLink()) {
      entries.push(relativePath);
    } else {
      throw new Error(`createDeterministicRendererArchive: unsupported entry type: ${absolutePath}`);
    }
  }
  return entries;
}

export function createDeterministicRendererArchive({ rendererDir, archivePath }) {
  if (!archivePath.endsWith('.tar.gz')) {
    throw new Error('createDeterministicRendererArchive: archivePath must end with .tar.gz');
  }
  const entries = collectRendererArchiveEntries(rendererDir);
  if (entries.length === 0) {
    throw new Error('createDeterministicRendererArchive: renderer directory is empty');
  }

  // Formal main + tag pushes can start two renderer workflows for the same SHA.
  // Normalize archive metadata so both publishers produce the same contentHash.
  const epoch = new Date(0);
  for (const relativePath of entries) {
    const absolutePath = path.join(rendererDir, relativePath);
    const stat = fs.lstatSync(absolutePath);
    if (stat.isSymbolicLink() && typeof fs.lutimesSync === 'function') {
      fs.lutimesSync(absolutePath, epoch, epoch);
    } else if (!stat.isSymbolicLink()) {
      fs.utimesSync(absolutePath, epoch, epoch);
    }
  }

  const tarPath = archivePath.slice(0, -3);
  fs.rmSync(tarPath, { force: true });
  fs.rmSync(archivePath, { force: true });
  const tarArgs = ['--format=ustar'];
  if (process.platform === 'linux') {
    tarArgs.push('--owner=0', '--group=0', '--numeric-owner');
  }
  tarArgs.push('-cf', tarPath, '-C', rendererDir, ...entries);
  execFileSync('tar', tarArgs, {
    stdio: 'inherit',
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  // `tar -z` embeds the current time on bsdtar. gzip -n fixes the gzip header.
  execFileSync('gzip', ['-n', '-f', tarPath], { stdio: 'inherit' });
}

/**
 * 构建 renderer bundle manifest（RendererBundleManifest 形状）。
 * contentHash = bundle.tar.gz 的 sha256；minShellVersion 必须显式传入
 * （常规构建由 deriveMinShellVersion 从已发布壳标签推导兼容下限，或通过 --min-shell-version 指定）。
 */
function normalizeManifestStringList(fieldName, values) {
  if (!values || values.length === 0) {
    return [];
  }
  const trimmed = values.map((entry) => String(entry).trim());
  if (trimmed.some((entry) => entry.length === 0)) {
    throw new Error(`buildRendererBundleManifest: ${fieldName} must not contain empty values`);
  }
  return [...new Set(trimmed)];
}

function normalizeRequiredShellCapabilities(requiredShellCapabilities) {
  return normalizeManifestStringList('requiredShellCapabilities', requiredShellCapabilities);
}

function validateRequiredShellCapabilities(requiredShellCapabilities, supportedShellCapabilities) {
  const supported = new Set(supportedShellCapabilities);
  return requiredShellCapabilities.filter((id) => !supported.has(id));
}

function sanitizeSingleLine(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function formatShellBaselineWarningLine(gate) {
  const missing = gate.missingShellCapabilitiesCount ?? 'unknown';
  const first = (gate.missingShellCapabilities ?? []).slice(0, 5).join(',');
  const minShell = gate.minShellVersion ?? 'unresolved';
  const base = `::warning title=renderer-hot-update-blocked::reason=${gate.reason} missing=${missing} minShellVersion=${minShell} first=${first}`;
  if (gate.minShellVersion !== null && gate.minShellVersion !== undefined) {
    return base;
  }
  const extras = [];
  if (gate.baselineTag) extras.push(`tag=${gate.baselineTag}`);
  if (gate.message) extras.push(`message=${sanitizeSingleLine(gate.message)}`);
  return extras.length > 0 ? `${base} ${extras.join(' ')}` : base;
}

function formatShellBaselineSummaryLine(gate) {
  if (gate.reason === 'missing-shell-capability') {
    return `Renderer hot-update publish blocked: ${gate.reason}, ${gate.missingShellCapabilitiesCount} shell capabilities missing in ${gate.baselineTag}`;
  }
  return `Renderer hot-update publish blocked: ${gate.reason}, ${gate.message}`;
}

function writeAndReportPublishGate({ gate, outputDir, stepSummaryPath, onWarning }) {
  if (outputDir) {
    const resolvedOutputDir = path.resolve(outputDir);
    fs.mkdirSync(resolvedOutputDir, { recursive: true });
    fs.writeFileSync(
      path.join(resolvedOutputDir, 'publish-gate.json'),
      `${JSON.stringify(gate, null, 2)}\n`,
    );
  }

  if (gate.blocked) {
    if (typeof onWarning === 'function') {
      onWarning(formatShellBaselineWarningLine(gate));
    }
    if (typeof stepSummaryPath === 'string' && stepSummaryPath.trim().length > 0) {
      fs.appendFileSync(stepSummaryPath, `${formatShellBaselineSummaryLine(gate)}\n`, 'utf8');
    }
  }

  return gate;
}

async function loadBaselineShellCapabilityIds(shellBaselineRoot) {
  const baselineCapabilitiesPath = path.join(
    path.resolve(shellBaselineRoot),
    'src/host/shellCapabilities.ts',
  );
  if (!fs.existsSync(baselineCapabilitiesPath)) {
    return null;
  }
  const baselineModule = await importTypeScriptModule(baselineCapabilitiesPath);
  const getBaselineCapabilityIds = baselineModule.getShellCapabilityIds
    ?? baselineModule.default?.getShellCapabilityIds;
  if (typeof getBaselineCapabilityIds !== 'function') {
    throw new Error(
      `evaluateShellBaselineGate: getShellCapabilityIds export not found in ${baselineCapabilitiesPath}`,
    );
  }
  return getBaselineCapabilityIds();
}

export async function evaluateShellBaselineGate({
  shellBaselineRoot,
  minShellVersion,
  requiredShellCapabilities = [],
  outputDir,
  stepSummaryPath,
  onWarning,
}) {
  if (!shellBaselineRoot) {
    throw new Error('evaluateShellBaselineGate: shellBaselineRoot is required');
  }
  if (!minShellVersion) {
    throw new Error('evaluateShellBaselineGate: minShellVersion is required');
  }
  const normalizedMin = String(minShellVersion).replace(/^v/, '');
  const baselineTag = `v${normalizedMin}`;
  const required = normalizeRequiredShellCapabilities(requiredShellCapabilities);
  const baselineCapabilityIds = await loadBaselineShellCapabilityIds(shellBaselineRoot);

  let gate;
  if (baselineCapabilityIds === null) {
    gate = {
      blocked: true,
      reason: 'baseline-tag-missing',
      message: `尚无已发布的 ${baselineTag} 壳`,
      minShellVersion: normalizedMin,
      baselineTag,
      missingShellCapabilitiesCount: null,
      missingShellCapabilities: [],
    };
  } else {
    const missing = validateRequiredShellCapabilities(
      required,
      baselineCapabilityIds,
    ).sort((left, right) => left.localeCompare(right));
    if (missing.length > 0) {
      gate = {
        blocked: true,
        reason: 'missing-shell-capability',
        message: `已发布的 ${baselineTag} 壳缺少 ${missing.length} 项所需能力`,
        minShellVersion: normalizedMin,
        baselineTag,
        missingShellCapabilitiesCount: missing.length,
        missingShellCapabilities: missing,
      };
    } else {
      gate = {
        blocked: false,
        reason: null,
        message: null,
        minShellVersion: normalizedMin,
        baselineTag,
        missingShellCapabilitiesCount: 0,
        missingShellCapabilities: [],
      };
    }
  }

  return writeAndReportPublishGate({ gate, outputDir, stepSummaryPath, onWarning });
}

function compareShellVersions(v1, v2) {
  const parts1 = v1.replace(/^v/, '').split('.').map((part) => Number(part) || 0);
  const parts2 = v2.replace(/^v/, '').split('.').map((part) => Number(part) || 0);
  for (let index = 0; index < Math.max(parts1.length, parts2.length); index += 1) {
    const p1 = parts1[index] || 0;
    const p2 = parts2[index] || 0;
    if (p1 > p2) return 1;
    if (p1 < p2) return -1;
  }
  return 0;
}

function normalizeReleaseShellVersion(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^refs\/tags\//, '').replace(/^v/, '');
  return /^\d+\.\d+\.\d+$/.test(trimmed) ? trimmed : null;
}

export async function deriveMinShellVersion({
  bundleVersion,
  requiredShellCapabilities = [],
  publishedShellVersions,
  loadShellCapabilityIds,
}) {
  const normalizedBundleVersion = typeof bundleVersion === 'string'
    ? bundleVersion.trim().replace(/^v/, '')
    : '';
  if (!normalizedBundleVersion) {
    throw new Error('deriveMinShellVersion: bundleVersion is required');
  }
  if (typeof loadShellCapabilityIds !== 'function') {
    throw new Error('deriveMinShellVersion: loadShellCapabilityIds is required');
  }

  let rawVersions;
  try {
    rawVersions = typeof publishedShellVersions === 'function'
      ? await publishedShellVersions()
      : publishedShellVersions;
  } catch (error) {
    const errorMessage = sanitizeSingleLine(error instanceof Error ? error.message : String(error));
    return {
      minShellVersion: null,
      reason: 'published-shell-list-unavailable',
      detail: {
        error: errorMessage,
        message: `failed to list published shell tags: ${errorMessage}`,
      },
    };
  }

  if (!Array.isArray(rawVersions)) {
    return {
      minShellVersion: null,
      reason: 'published-shell-list-unavailable',
      detail: {
        message: 'published shell version list is unavailable',
      },
    };
  }

  const candidates = [...new Set(
    rawVersions
      .map((entry) => normalizeReleaseShellVersion(entry))
      .filter((entry) => entry !== null),
  )]
    .filter((candidate) => (
      compareShellVersions(candidate, normalizedBundleVersion) <= 0
      && compareShellVersions(candidate, SHELL_CAPABILITY_GATE_MIN_VERSION) >= 0
    ))
    .sort((left, right) => compareShellVersions(right, left));

  if (candidates.length === 0) {
    return {
      minShellVersion: null,
      reason: 'published-shell-list-unavailable',
      detail: {
        bundleVersion: normalizedBundleVersion,
        minGateVersion: SHELL_CAPABILITY_GATE_MIN_VERSION,
        message: `no published shell tags in [${SHELL_CAPABILITY_GATE_MIN_VERSION}, ${normalizedBundleVersion}]`,
      },
    };
  }

  const required = normalizeRequiredShellCapabilities(requiredShellCapabilities);
  const checked = [];
  let lowestCompatibleVersion = null;

  for (let index = 0; index < candidates.length; index += 1) {
    const candidateVersion = candidates[index];
    const tag = `v${candidateVersion}`;
    let supportedIds;
    try {
      supportedIds = await loadShellCapabilityIds(candidateVersion, tag);
      if (!Array.isArray(supportedIds)) {
        throw new Error(`capability loader for ${tag} did not return an array`);
      }
    } catch (error) {
      const errorMessage = sanitizeSingleLine(error instanceof Error ? error.message : String(error));
      console.log(`[build-renderer-bundle] checked tag=${tag} status=load-failed error=${errorMessage}`);
      return {
        minShellVersion: null,
        reason: 'baseline-load-failed',
        detail: {
          tag,
          version: candidateVersion,
          error: errorMessage,
          message: `failed to load shell capabilities for ${tag}: ${errorMessage}`,
        },
      };
    }

    const missing = validateRequiredShellCapabilities(required, supportedIds)
      .sort((left, right) => left.localeCompare(right));
    checked.push({
      version: candidateVersion,
      tag,
      compatible: missing.length === 0,
      missingCount: missing.length,
    });

    if (missing.length > 0) {
      const firstMissing = missing.slice(0, 5);
      console.log(
        `[build-renderer-bundle] checked tag=${tag} status=incompatible capabilities=${supportedIds.length} missing=${missing.length} first=${firstMissing.join(',')}`,
      );
      if (index === 0) {
        return {
          minShellVersion: null,
          reason: 'no-compatible-published-shell',
          detail: {
            tag,
            version: candidateVersion,
            missingCount: missing.length,
            firstMissingIds: firstMissing,
            missingShellCapabilities: missing,
            message: `newest published shell ${tag} misses ${missing.length} capabilities (first: ${firstMissing.join(',')})`,
          },
        };
      }
      break;
    }

    console.log(
      `[build-renderer-bundle] checked tag=${tag} status=compatible capabilities=${supportedIds.length} missing=0`,
    );
    lowestCompatibleVersion = candidateVersion;
  }

  return {
    minShellVersion: lowestCompatibleVersion,
    reason: null,
    checked,
  };
}

function buildDerivationFailureGate(derivation) {
  if (derivation.reason === 'no-compatible-published-shell') {
    return {
      blocked: true,
      reason: derivation.reason,
      message: derivation.detail.message,
      minShellVersion: null,
      baselineTag: derivation.detail.tag,
      missingShellCapabilitiesCount: derivation.detail.missingCount,
      missingShellCapabilities: derivation.detail.missingShellCapabilities,
    };
  }
  if (derivation.reason === 'baseline-load-failed') {
    return {
      blocked: true,
      reason: derivation.reason,
      message: derivation.detail.message,
      minShellVersion: null,
      baselineTag: derivation.detail.tag,
      missingShellCapabilitiesCount: null,
      missingShellCapabilities: [],
    };
  }
  return {
    blocked: true,
    reason: derivation.reason,
    message: derivation.detail.message,
    minShellVersion: null,
    baselineTag: null,
    missingShellCapabilitiesCount: null,
    missingShellCapabilities: [],
  };
}

function parseLsRemoteTagNames(stdout) {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+/);
      const ref = parts[1] || '';
      return ref.replace(/^refs\/tags\//, '');
    })
    .filter(Boolean);
}

function listPublishedShellVersions(gitRoot) {
  try {
    const remoteOutput = execFileSync(
      'git',
      ['ls-remote', '--tags', '--refs', 'origin', 'v*'],
      { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const remoteTags = parseLsRemoteTagNames(remoteOutput);
    console.log(`[build-renderer-bundle] published shell tags source=origin-ls-remote count=${remoteTags.length}`);
    return remoteTags;
  } catch (remoteError) {
    const fallbackReason = sanitizeSingleLine(
      remoteError instanceof Error ? remoteError.message : String(remoteError),
    );
    const localOutput = execFileSync(
      'git',
      ['tag', '-l', 'v*'],
      { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const localTags = localOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    console.log(
      `[build-renderer-bundle] published shell tags source=local-git-tag count=${localTags.length} fallbackReason=${fallbackReason}`,
    );
    return localTags;
  }
}

function hasLocalGitTag(gitRoot, tag) {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], {
      cwd: gitRoot,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

async function withTagWorktree(gitRoot, tag, callback) {
  if (!hasLocalGitTag(gitRoot, tag)) {
    execFileSync(
      'git',
      ['fetch', '--no-tags', '--depth=1', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`],
      { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  }
  const safeTag = tag.replace(/[^A-Za-z0-9._-]/g, '_');
  const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), `rb-baseline-${safeTag}-`));
  const worktreeDir = path.join(tempParent, 'tree');
  const symlinkNodeModulesPath = path.join(worktreeDir, 'node_modules');
  let worktreeAdded = false;
  try {
    execFileSync('git', ['worktree', 'add', '--detach', worktreeDir, tag], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    worktreeAdded = true;
    const repoNodeModules = path.join(repoRoot, 'node_modules');
    if (fs.existsSync(repoNodeModules) && !fs.existsSync(symlinkNodeModulesPath)) {
      fs.symlinkSync(repoNodeModules, symlinkNodeModulesPath, 'dir');
    }
    return await callback(worktreeDir);
  } finally {
    try {
      if (fs.lstatSync(symlinkNodeModulesPath).isSymbolicLink()) {
        fs.unlinkSync(symlinkNodeModulesPath);
      }
    } catch {
      // Symlink was never created or already removed.
    }
    if (worktreeAdded) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', worktreeDir], {
          cwd: gitRoot,
          stdio: 'ignore',
        });
      } catch {
        fs.rmSync(worktreeDir, { recursive: true, force: true });
        execFileSync('git', ['worktree', 'prune'], { cwd: gitRoot, stdio: 'ignore' });
      }
    }
    fs.rmSync(tempParent, { recursive: true, force: true });
  }
}

async function loadPublishedShellCapabilityIds(gitRoot, version) {
  const normalized = String(version).trim().replace(/^v/, '');
  const tag = `v${normalized}`;
  return withTagWorktree(gitRoot, tag, async (worktreeDir) => {
    const capabilityIds = await loadBaselineShellCapabilityIds(worktreeDir);
    if (capabilityIds === null) {
      throw new Error(`src/host/shellCapabilities.ts missing in ${tag}`);
    }
    return capabilityIds;
  });
}

export function assertCapabilityGateSupported(minShellVersion, requiredShellCapabilities) {
  if (
    requiredShellCapabilities.length > 0 &&
    compareShellVersions(minShellVersion, SHELL_CAPABILITY_GATE_MIN_VERSION) < 0
  ) {
    throw new Error(
      `buildRendererBundleManifest: requiredShellCapabilities need minShellVersion >= ${SHELL_CAPABILITY_GATE_MIN_VERSION}`,
    );
  }
}

export function assertRendererRollbackSupported(minShellVersion) {
  if (compareShellVersions(minShellVersion, RENDERER_ROLLBACK_MIN_VERSION) < 0) {
    throw new Error(
      `buildRendererRollbackManifest: rollbackToBuiltin needs minShellVersion >= ${RENDERER_ROLLBACK_MIN_VERSION}`,
    );
  }
}

export function buildRendererBundleManifest({
  archivePath,
  version,
  minShellVersion,
  bundleUrl,
  requiredShellCapabilities,
  requiredRuntimeAssets,
  requiredResources,
}) {
  if (!version) throw new Error('buildRendererBundleManifest: version is required');
  const manifestMinShellVersion = typeof minShellVersion === 'string' ? minShellVersion.trim() : '';
  if (!manifestMinShellVersion) {
    throw new Error('buildRendererBundleManifest: minShellVersion is required');
  }
  if (!bundleUrl) throw new Error('buildRendererBundleManifest: bundleUrl is required');
  const contentHash = fileSha256(archivePath); // 文件缺失 → readFileSync 抛错
  const required = normalizeRequiredShellCapabilities(requiredShellCapabilities);
  const runtimeAssets = normalizeManifestStringList('requiredRuntimeAssets', requiredRuntimeAssets);
  const resources = normalizeManifestStringList('requiredResources', requiredResources);
  assertCapabilityGateSupported(manifestMinShellVersion, required);
  return {
    version,
    contentHash,
    minShellVersion: manifestMinShellVersion,
    bundleUrl,
    ...(required.length > 0 ? { requiredShellCapabilities: required } : {}),
    ...(runtimeAssets.length > 0 ? { requiredRuntimeAssets: runtimeAssets } : {}),
    ...(resources.length > 0 ? { requiredResources: resources } : {}),
  };
}

export function buildRendererRollbackManifest({
  version,
  minShellVersion,
  rollbackReason,
  requiredShellCapabilities,
}) {
  if (!version) throw new Error('buildRendererRollbackManifest: version is required');
  const manifestMinShellVersion = typeof minShellVersion === 'string' ? minShellVersion.trim() : '';
  if (!manifestMinShellVersion) {
    throw new Error('buildRendererRollbackManifest: minShellVersion is required');
  }
  const required = normalizeRequiredShellCapabilities(requiredShellCapabilities);
  assertRendererRollbackSupported(manifestMinShellVersion);
  assertCapabilityGateSupported(manifestMinShellVersion, required);
  return {
    version,
    minShellVersion: manifestMinShellVersion,
    rollbackToBuiltin: true,
    ...(rollbackReason ? { rollbackReason } : {}),
    ...(required.length > 0 ? { requiredShellCapabilities: required } : {}),
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────

function readArg(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}
function readArgs(name) {
  const values = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] === name && index + 1 < process.argv.length) {
      values.push(process.argv[index + 1]);
    }
  }
  return values;
}
function hasFlag(name) {
  return process.argv.includes(name);
}
function readArgFrom(argv, name) {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}
function readPackageVersion() {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
}

function parsePositiveInteger(value, source) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${source} must be a positive integer`);
  }
  return parsed;
}

export function resolveRendererBundleSigningOptions({
  argv = process.argv,
  env = process.env,
} = {}) {
  const explicitExpiresAt = readArgFrom(argv, '--manifest-expires-at')
    || env.RENDERER_BUNDLE_MANIFEST_EXPIRES_AT
    || env.CODE_AGENT_RENDERER_BUNDLE_MANIFEST_EXPIRES_AT;
  if (explicitExpiresAt) {
    const expiresAtMs = Date.parse(explicitExpiresAt);
    if (!Number.isFinite(expiresAtMs)) {
      throw new Error('--manifest-expires-at must be a valid date string');
    }
    return { expiresAt: new Date(expiresAtMs).toISOString() };
  }

  const ttlRaw = readArgFrom(argv, '--manifest-ttl-seconds')
    || env.RENDERER_BUNDLE_MANIFEST_TTL_SECONDS
    || env.CODE_AGENT_RENDERER_BUNDLE_MANIFEST_TTL_SECONDS;
  return {
    ttlSeconds: ttlRaw
      ? parsePositiveInteger(ttlRaw, '--manifest-ttl-seconds')
      : DEFAULT_RENDERER_BUNDLE_MANIFEST_TTL_SECONDS,
  };
}

async function main() {
  const version = readArg('--version') || process.env.VERSION || readPackageVersion();
  const explicitMinShellVersion = readArg('--min-shell-version');
  const shellBaselineRoot = readArg('--shell-baseline-root');
  const gitRoot = path.resolve(readArg('--git-root') || repoRoot);
  const rendererDir = path.resolve(readArg('--renderer-dir') || path.join(repoRoot, 'dist/renderer'));
  const rendererSourceDir = path.resolve(readArg('--renderer-source-dir') || path.join(repoRoot, 'src/renderer'));
  const outputDir = path.resolve(readArg('--output-dir') || path.join(repoRoot, 'dist/renderer-bundle'));
  // bundle.tar.gz 在 OSS 的最终落点（fetcher 据 manifest.bundleUrl 下载）
  const bundleBaseUrl = readArg('--bundle-base-url')
    || 'https://agent-neo-releases.oss-cn-shanghai.aliyuncs.com/renderer-bundle/latest';
  const bundleUrl = `${bundleBaseUrl.replace(/\/$/, '')}/bundle.tar.gz`;
  const requiredShellCapabilities = [
    ...(readArg('--required-shell-capabilities') || '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
    ...readArgs('--require-shell-capability'),
  ];
  const requiredRuntimeAssets = [
    ...(readArg('--required-runtime-assets') || '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
    ...readArgs('--require-runtime-asset'),
  ];
  const requiredResources = [
    ...(readArg('--required-resources') || '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
    ...readArgs('--require-resource'),
  ];
  const detectShellCapabilities = !hasFlag('--no-detect-shell-capabilities');
  const skipBuild = hasFlag('--skip-build');
  const dryRun = hasFlag('--dry-run');
  const rollbackToBuiltin = hasFlag('--rollback-to-builtin');
  const rollbackReason = readArg('--rollback-reason');
  const signingOptions = resolveRendererBundleSigningOptions();

  const { createControlPlaneEnvelopeFromEnv } = await importTypeScriptModule(
    path.join(repoRoot, 'vercel-api/lib/controlPlaneEnvelope.ts'),
  );
  const { getShellCapabilityIds } = await importTypeScriptModule(
    path.join(repoRoot, 'src/host/shellCapabilities.ts'),
  );

  fs.mkdirSync(outputDir, { recursive: true });

  if (rollbackToBuiltin) {
    const rollbackMinShellVersion = explicitMinShellVersion || version;
    const rollbackSource = explicitMinShellVersion ? 'explicit' : 'package-version (rollback)';
    const required = normalizeRequiredShellCapabilities(requiredShellCapabilities);
    const unsupportedShellCapabilities = validateRequiredShellCapabilities(
      required,
      getShellCapabilityIds(),
    );
    if (unsupportedShellCapabilities.length > 0) {
      throw new Error(
        `buildRendererRollbackManifest: unsupported shell capabilities: ${unsupportedShellCapabilities.join(', ')}`,
      );
    }
    const manifest = buildRendererRollbackManifest({
      version,
      minShellVersion: rollbackMinShellVersion,
      rollbackReason,
      requiredShellCapabilities: required,
    });
    const hasKey = Boolean(
      (process.env.CONTROL_PLANE_PRIVATE_KEY || process.env.CODE_AGENT_CONTROL_PLANE_PRIVATE_KEY)
      && (process.env.CONTROL_PLANE_KEY_ID || process.env.CODE_AGENT_CONTROL_PLANE_KEY_ID),
    );
    if (!hasKey && !dryRun) {
      throw new Error('control plane signing key not configured — refusing to emit unsigned renderer rollback manifest');
    }
    const envelope = (!hasKey && dryRun)
      ? manifest
      : createControlPlaneEnvelopeFromEnv('renderer_bundle', manifest, process.env, signingOptions);
    const manifestPath = path.join(outputDir, 'manifest.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(envelope, null, 2)}\n`);
    console.log(`[build-renderer-bundle] minShell=${manifest.minShellVersion} source=${rollbackSource}`);
    console.log(`[build-renderer-bundle] rollback-to-builtin version=${version} minShell=${manifest.minShellVersion}`);
    console.log(`[build-renderer-bundle] manifest: ${path.relative(repoRoot, manifestPath)} (signed=${hasKey})`);
    return;
  }

  // 1. build renderer（除非显式跳过，CI 里通常已 build 好）
  if (!skipBuild) {
    console.log('[build-renderer-bundle] vite build renderer ...');
    execFileSync('npm', ['run', 'build:renderer'], { cwd: repoRoot, stdio: 'inherit' });
  }
  if (!fs.existsSync(path.join(rendererDir, 'index.html'))) {
    throw new Error(`renderer build output missing index.html: ${rendererDir}`);
  }

  // 2. deterministic tar(dist/renderer 内容到根) → output/bundle.tar.gz
  const archivePath = path.join(outputDir, 'bundle.tar.gz');
  createDeterministicRendererArchive({ rendererDir, archivePath });

  // 3. manifest + sha256 + shell capability contract
  const detectedShellCapabilities = detectShellCapabilities
    ? collectRendererShellCapabilities({
      rendererDir: rendererSourceDir,
      domainsPath: path.join(repoRoot, 'src/shared/ipc/domains.ts'),
      repoRoot,
    }).map((capability) => capability.id)
    : [];
  const shellCapabilities = normalizeRequiredShellCapabilities([
    ...detectedShellCapabilities,
    ...requiredShellCapabilities,
  ]);
  const runtimeAssets = normalizeManifestStringList('requiredRuntimeAssets', requiredRuntimeAssets);
  const resources = normalizeManifestStringList('requiredResources', requiredResources);
  const unsupportedShellCapabilities = validateRequiredShellCapabilities(
    shellCapabilities,
    getShellCapabilityIds(),
  );
  if (unsupportedShellCapabilities.length > 0) {
    throw new Error(
      `buildRendererBundleManifest: unsupported shell capabilities: ${unsupportedShellCapabilities.join(', ')}`,
    );
  }
  console.log(`[build-renderer-bundle] shell capabilities: ${shellCapabilities.length} required (${detectedShellCapabilities.length} detected)`);
  console.log(`[build-renderer-bundle] runtime assets: ${runtimeAssets.length} required`);
  console.log(`[build-renderer-bundle] resources: ${resources.length} required`);

  let manifestMinShellVersion;
  let minShellDisplay;
  let derivation = null;
  if (explicitMinShellVersion) {
    manifestMinShellVersion = explicitMinShellVersion;
    minShellDisplay = explicitMinShellVersion;
    console.log(`[build-renderer-bundle] minShell=${manifestMinShellVersion} source=explicit`);
  } else {
    derivation = await deriveMinShellVersion({
      bundleVersion: version,
      requiredShellCapabilities: shellCapabilities,
      publishedShellVersions: () => listPublishedShellVersions(gitRoot),
      loadShellCapabilityIds: (candidateVersion) => loadPublishedShellCapabilityIds(gitRoot, candidateVersion),
    });
    if (derivation.minShellVersion !== null) {
      manifestMinShellVersion = derivation.minShellVersion;
      minShellDisplay = derivation.minShellVersion;
      console.log(
        `[build-renderer-bundle] minShell=${manifestMinShellVersion} source=derived checked=${derivation.checked.length}`,
      );
    } else {
      // Never-uploaded placeholder so downstream diff/release-record steps still succeed when blocked.
      manifestMinShellVersion = version;
      minShellDisplay = `unresolved(${derivation.reason})`;
      console.log(`[build-renderer-bundle] minShell=${minShellDisplay} source=derived`);
    }
  }

  const manifest = buildRendererBundleManifest({
    archivePath,
    version,
    minShellVersion: manifestMinShellVersion,
    bundleUrl,
    requiredShellCapabilities: shellCapabilities,
    requiredRuntimeAssets: runtimeAssets,
    requiredResources: resources,
  });

  // 4. 控制面签名 envelope（dryRun 且无 key 时输出未签名 manifest 供本地预览）
  const hasKey = Boolean(
    (process.env.CONTROL_PLANE_PRIVATE_KEY || process.env.CODE_AGENT_CONTROL_PLANE_PRIVATE_KEY)
    && (process.env.CONTROL_PLANE_KEY_ID || process.env.CODE_AGENT_CONTROL_PLANE_KEY_ID),
  );
  if (!hasKey && !dryRun) {
    throw new Error('control plane signing key not configured — refusing to emit unsigned renderer manifest');
  }
  const envelope = (!hasKey && dryRun)
    ? manifest
    : createControlPlaneEnvelopeFromEnv('renderer_bundle', manifest, process.env, signingOptions);

  const manifestPath = path.join(outputDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(envelope, null, 2)}\n`);

  console.log(`[build-renderer-bundle] version=${version} minShell=${minShellDisplay}`);
  console.log(`[build-renderer-bundle] contentHash=${manifest.contentHash}`);
  console.log(`[build-renderer-bundle] archive: ${path.relative(repoRoot, archivePath)}`);
  console.log(`[build-renderer-bundle] manifest: ${path.relative(repoRoot, manifestPath)} (signed=${hasKey})`);

  if (derivation && derivation.minShellVersion === null) {
    writeAndReportPublishGate({
      gate: buildDerivationFailureGate(derivation),
      outputDir,
      stepSummaryPath: process.env.GITHUB_STEP_SUMMARY,
      onWarning: (line) => console.log(line),
    });
    return;
  }

  if (shellBaselineRoot) {
    await evaluateShellBaselineGate({
      shellBaselineRoot,
      minShellVersion: manifest.minShellVersion,
      requiredShellCapabilities: manifest.requiredShellCapabilities ?? [],
      outputDir,
      stepSummaryPath: process.env.GITHUB_STEP_SUMMARY,
      onWarning: (line) => console.log(line),
    });
  } else if (!explicitMinShellVersion) {
    const derivedBaselineTag = `v${String(manifest.minShellVersion).replace(/^v/, '')}`;
    await withTagWorktree(gitRoot, derivedBaselineTag, (worktreeDir) => evaluateShellBaselineGate({
      shellBaselineRoot: worktreeDir,
      minShellVersion: manifest.minShellVersion,
      requiredShellCapabilities: manifest.requiredShellCapabilities ?? [],
      outputDir,
      stepSummaryPath: process.env.GITHUB_STEP_SUMMARY,
      onWarning: (line) => console.log(line),
    }));
  }
}

// 仅作为脚本直接运行时执行 main，被 import（测试）时不执行
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
