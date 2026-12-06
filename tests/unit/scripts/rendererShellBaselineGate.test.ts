import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { load as loadYaml } from 'js-yaml';
import { evaluateShellBaselineGate } from '../../../scripts/build-renderer-bundle.mjs';
import {
  buildRendererReleaseRecord,
  formatRendererReleaseRecordMarkdown,
} from '../../../scripts/renderer-release-record.mjs';
import { getShellCapabilityIds } from '../../../src/host/shellCapabilities.ts';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const buildRendererBundleScriptPath = path.join(repoRoot, 'scripts/build-renderer-bundle.mjs');

type WorkflowStep = {
  name?: string;
  if?: string;
  run?: string;
};

type WorkflowFile = {
  jobs?: Record<string, { steps?: WorkflowStep[] }>;
};

function writeStubBaseline(baselineRoot: string, capabilityIds: string[]): void {
  const capabilitiesPath = path.join(baselineRoot, 'src/host/shellCapabilities.ts');
  fs.mkdirSync(path.dirname(capabilitiesPath), { recursive: true });
  fs.writeFileSync(
    capabilitiesPath,
    `export function getShellCapabilityIds(): string[] {\n  return ${JSON.stringify(capabilityIds)};\n}\n`,
    'utf8',
  );
}

describe('renderer shell baseline publish gate', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renderer-shell-baseline-gate-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks publish when a new IPC action is required without raising minShellVersion', async () => {
    const baselineRoot = path.join(tmpDir, 'baseline-0330');
    const outputDir = path.join(tmpDir, 'out-blocked');
    const summaryPath = path.join(tmpDir, 'step-summary-blocked.md');
    const warnings: string[] = [];
    const baselineIds = ['domain:mcp/listTools', 'domain:update/check'];
    writeStubBaseline(baselineRoot, baselineIds);

    const gate = await evaluateShellBaselineGate({
      shellBaselineRoot: baselineRoot,
      minShellVersion: '0.33.0',
      requiredShellCapabilities: [...baselineIds, 'domain:roles/newAction'],
      outputDir,
      stepSummaryPath: summaryPath,
      onWarning: (line: string) => warnings.push(line),
    });

    expect(gate).toEqual({
      blocked: true,
      reason: 'missing-shell-capability',
      message: '已发布的 v0.33.0 壳缺少 1 项所需能力',
      minShellVersion: '0.33.0',
      baselineTag: 'v0.33.0',
      missingShellCapabilitiesCount: 1,
      missingShellCapabilities: ['domain:roles/newAction'],
    });
    expect(JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'))).toEqual(gate);
    expect(warnings).toEqual([
      '::warning title=renderer-hot-update-blocked::reason=missing-shell-capability missing=1 minShellVersion=0.33.0 first=domain:roles/newAction',
    ]);
    expect(fs.readFileSync(summaryPath, 'utf8').trim()).toBe(
      'Renderer hot-update publish blocked: missing-shell-capability, 1 shell capabilities missing in v0.33.0',
    );

    const record = buildRendererReleaseRecord({
      createdAt: '2026-11-27T00:00:00.000Z',
      manifest: {
        version: '0.33.0',
        minShellVersion: '0.33.0',
        contentHash: 'b'.repeat(64),
        bundleUrl: 'https://oss.example/renderer-bundle/latest/bundle.tar.gz',
        requiredShellCapabilities: [...baselineIds, 'domain:roles/newAction'],
      },
      publishGate: gate,
    });
    expect(record.publishBlocked).toEqual({
      reason: 'missing-shell-capability',
      message: '已发布的 v0.33.0 壳缺少 1 项所需能力',
      minShellVersion: '0.33.0',
      baselineTag: 'v0.33.0',
      missingShellCapabilitiesCount: 1,
      missingShellCapabilities: ['domain:roles/newAction'],
    });
    const markdown = formatRendererReleaseRecordMarkdown(record);
    expect(markdown).toContain('## Publish Blocked');
    expect(markdown).toContain('Reason: missing-shell-capability');
    expect(markdown).toContain('- `domain:roles/newAction`');
  });

  it('allows publish when all required capabilities exist in the baseline shell and keeps release record unchanged', async () => {
    const baselineRoot = path.join(tmpDir, 'baseline-ok');
    const outputDir = path.join(tmpDir, 'out-ok');
    const summaryPath = path.join(tmpDir, 'step-summary-ok.md');
    const warnings: string[] = [];
    writeStubBaseline(baselineRoot, [
      'domain:mcp/listTools',
      'domain:update/check',
      'native:tauri/desktop_get_capabilities',
    ]);

    const gate = await evaluateShellBaselineGate({
      shellBaselineRoot: baselineRoot,
      minShellVersion: '0.33.0',
      requiredShellCapabilities: ['domain:update/check', 'domain:mcp/listTools'],
      outputDir,
      stepSummaryPath: summaryPath,
      onWarning: (line: string) => warnings.push(line),
    });

    expect(gate).toEqual({
      blocked: false,
      reason: null,
      message: null,
      minShellVersion: '0.33.0',
      baselineTag: 'v0.33.0',
      missingShellCapabilitiesCount: 0,
      missingShellCapabilities: [],
    });
    expect(JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'))).toEqual(gate);
    expect(warnings).toEqual([]);
    expect(fs.existsSync(summaryPath)).toBe(false);

    const manifest = {
      version: '0.33.0',
      minShellVersion: '0.33.0',
      contentHash: 'c'.repeat(64),
      bundleUrl: 'https://oss.example/renderer-bundle/latest/bundle.tar.gz',
      requiredShellCapabilities: ['domain:update/check', 'domain:mcp/listTools'],
    };
    const recordWithGate = buildRendererReleaseRecord({
      createdAt: '2026-11-27T00:00:00.000Z',
      manifest,
      publishGate: gate,
    });
    const recordWithoutGate = buildRendererReleaseRecord({
      createdAt: '2026-11-27T00:00:00.000Z',
      manifest,
    });
    expect(recordWithGate).not.toHaveProperty('publishBlocked');
    expect(recordWithGate).toEqual(recordWithoutGate);
    expect(formatRendererReleaseRecordMarkdown(recordWithGate)).toBe(
      formatRendererReleaseRecordMarkdown(recordWithoutGate),
    );
    expect(formatRendererReleaseRecordMarkdown(recordWithGate)).not.toContain('## Publish Blocked');
  });

  it('blocks with baseline-tag-missing and exact message when baseline shellCapabilities.ts is absent', async () => {
    const missingBaselineRoot = path.join(tmpDir, 'does-not-exist');
    const outputDir = path.join(tmpDir, 'out-missing-tag');
    const summaryPath = path.join(tmpDir, 'step-summary-missing.md');
    const warnings: string[] = [];

    const gate = await evaluateShellBaselineGate({
      shellBaselineRoot: missingBaselineRoot,
      minShellVersion: '0.34.0',
      requiredShellCapabilities: ['domain:update/check'],
      outputDir,
      stepSummaryPath: summaryPath,
      onWarning: (line: string) => warnings.push(line),
    });

    expect(gate).toEqual({
      blocked: true,
      reason: 'baseline-tag-missing',
      message: '尚无已发布的 v0.34.0 壳',
      minShellVersion: '0.34.0',
      baselineTag: 'v0.34.0',
      missingShellCapabilitiesCount: null,
      missingShellCapabilities: [],
    });
    expect(warnings).toEqual([
      '::warning title=renderer-hot-update-blocked::reason=baseline-tag-missing missing=unknown minShellVersion=0.34.0 first=',
    ]);
    expect(fs.readFileSync(summaryPath, 'utf8').trim()).toBe(
      'Renderer hot-update publish blocked: baseline-tag-missing, 尚无已发布的 v0.34.0 壳',
    );
  });

  it('wires RENDERER_PUBLISH_BLOCKED and builds an explicit baseline worktree only when MIN_SHELL_VERSION is set', () => {
    const workflowPath = path.join(repoRoot, '.github/workflows/renderer-bundle.yml');
    const workflow = loadYaml(fs.readFileSync(workflowPath, 'utf8')) as WorkflowFile;
    const steps = workflow.jobs?.['publish-renderer-bundle']?.steps ?? [];
    const stepByName = (name: string) => steps.find((step) => step.name === name);

    const buildStep = stepByName('Build + sign renderer bundle');
    const buildRun = buildStep?.run ?? '';
    expect(buildRun).not.toContain('MIN="${MIN_SHELL_VERSION:-$VERSION}"');
    expect(buildRun).toContain('if [ -n "${MIN_SHELL_VERSION}" ]; then');
    expect(buildRun).toContain('MIN="${MIN_SHELL_VERSION#v}"');
    expect(buildRun).toContain('git fetch --no-tags --depth=1 origin "+refs/tags/v${MIN}:refs/tags/v${MIN}"');
    expect(buildRun).toContain('--shell-baseline-root "$RUNNER_TEMP/shell-baseline"');
    expect(buildRun).toContain('RENDERER_PUBLISH_BLOCKED=true');

    // Verify both branches of the workflow ARGS assembly (explicit MIN_SHELL_VERSION vs empty push).
    const startIdx = buildRun.indexOf('ARGS=(--version "${VERSION}"');
    const endIdx = buildRun.indexOf('npm run release:renderer-bundle -- "${ARGS[@]}"');
    expect(startIdx).toBeGreaterThanOrEqual(0);
    expect(endIdx).toBeGreaterThan(startIdx);
    const argsSnippet = buildRun.slice(startIdx, endIdx);

    const runWorkflowArgsBranch = (minShellVersionEnv: string): string[] => {
      const fakeBin = path.join(tmpDir, `bin-${minShellVersionEnv || 'empty'}`);
      const runnerTemp = path.join(tmpDir, `runner-${minShellVersionEnv || 'empty'}`);
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(runnerTemp, { recursive: true });
      const gitStubPath = path.join(fakeBin, 'git');
      fs.writeFileSync(
        gitStubPath,
        '#!/usr/bin/env bash\nif [ "$1" = "worktree" ] && [ "$2" = "add" ]; then mkdir -p "$4"; fi\nexit 0\n',
        { mode: 0o755 },
      );
      const stdout = execFileSync(
        'bash',
        ['-c', `${argsSnippet}\nprintf '%s\\n' "\${ARGS[@]}"`],
        {
          env: {
            ...process.env,
            PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
            VERSION: '0.34.2',
            BUNDLE_BASE_URL: 'https://oss.example/renderer-bundle/latest',
            DRY_RUN: 'true',
            MIN_SHELL_VERSION: minShellVersionEnv,
            REQUIRED_SHELL_CAPABILITIES: '',
            REQUIRED_RUNTIME_ASSETS: '',
            REQUIRED_RESOURCES: '',
            ROLLBACK_TO_BUILTIN: 'false',
            ROLLBACK_REASON: '',
            RUNNER_TEMP: runnerTemp,
            GITHUB_WORKSPACE: repoRoot,
          },
          encoding: 'utf8',
        },
      );
      return stdout.trim().split('\n').filter(Boolean);
    };

    const pushArgs = runWorkflowArgsBranch('');
    expect(pushArgs).not.toContain('--min-shell-version');
    expect(pushArgs).not.toContain('--shell-baseline-root');

    const explicitArgs = runWorkflowArgsBranch('v0.34.0');
    expect(explicitArgs).toContain('--min-shell-version');
    expect(explicitArgs).toContain('v0.34.0');
    expect(explicitArgs).toContain('--shell-baseline-root');

    const releaseRecordStep = stepByName('Generate renderer release record');
    expect(releaseRecordStep?.run).toContain('--publish-gate-json dist/renderer-bundle/publish-gate.json');

    expect(stepByName('Verify production renderer rollout control plane')?.if).not.toContain(
      'RENDERER_PUBLISH_BLOCKED',
    );
    for (const name of [
      'Install ossutil (Aliyun OSS CLI)',
      'Upload renderer bundle to Aliyun OSS',
      'Verify published renderer bundle',
      'Verify production renderer hot-update surface',
    ]) {
      expect(stepByName(name)?.if).toContain("&& env.RENDERER_PUBLISH_BLOCKED != 'true'");
    }
  });
});

function initFixtureGitRepo(gitDir: string): void {
  fs.mkdirSync(gitDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: gitDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: gitDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Runner'], { cwd: gitDir, stdio: 'ignore' });
}

function commitShellTag(gitDir: string, tag: string, capabilityIds: string[] | null): void {
  const capFile = path.join(gitDir, 'src/host/shellCapabilities.ts');
  if (capabilityIds === null) {
    fs.rmSync(capFile, { force: true });
    fs.writeFileSync(path.join(gitDir, 'README.md'), `tag ${tag}\n`, 'utf8');
  } else {
    writeStubBaseline(gitDir, capabilityIds);
  }
  execFileSync('git', ['add', '-A'], { cwd: gitDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '--allow-empty', '-m', `release ${tag}`], { cwd: gitDir, stdio: 'ignore' });
  execFileSync('git', ['tag', tag], { cwd: gitDir, stdio: 'ignore' });
}

function writeMinimalRendererBuild(rendererDir: string): void {
  fs.mkdirSync(rendererDir, { recursive: true });
  fs.writeFileSync(path.join(rendererDir, 'index.html'), '<!doctype html><title>Neo</title>', 'utf8');
}

describe('build-renderer-bundle CLI minShellVersion derivation and backstop gate', () => {
  let tmpDir: string;
  const headCapabilities = getShellCapabilityIds();
  const capA = headCapabilities[0];
  const capB = headCapabilities[1];
  const capC = headCapabilities[2];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-cli-derive-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('derives minShellVersion (0.33.0, not bundle version 0.34.2) when --min-shell-version is omitted and runs the #4086 backstop gate', () => {
    const gitDir = path.join(tmpDir, 'git-repo');
    const rendererDir = path.join(tmpDir, 'renderer-dist');
    const outputDir = path.join(tmpDir, 'out-derived');
    initFixtureGitRepo(gitDir);
    commitShellTag(gitDir, 'v0.32.0', [capA, capB]);
    commitShellTag(gitDir, 'v0.33.0', [capA, capB, capC]);
    commitShellTag(gitDir, 'v0.34.0', [capA, capB, capC, headCapabilities[3]]);
    writeMinimalRendererBuild(rendererDir);

    const stdout = execFileSync(
      process.execPath,
      [
        buildRendererBundleScriptPath,
        '--git-root', gitDir,
        '--renderer-dir', rendererDir,
        '--output-dir', outputDir,
        '--version', '0.34.2',
        '--bundle-base-url', 'https://oss.example/renderer-bundle/latest',
        '--no-detect-shell-capabilities',
        '--required-shell-capabilities', [capA, capB, capC].join(','),
        '--skip-build',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
    expect(manifest.version).toBe('0.34.2');
    expect(manifest.minShellVersion).toBe('0.33.0');

    expect(stdout).toContain('[build-renderer-bundle] checked tag=v0.34.0 status=compatible');
    expect(stdout).toContain('[build-renderer-bundle] checked tag=v0.33.0 status=compatible');
    expect(stdout).toContain('[build-renderer-bundle] checked tag=v0.32.0 status=incompatible');
    expect(stdout).toContain('[build-renderer-bundle] minShell=0.33.0 source=derived checked=3');

    const gate = JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'));
    expect(gate).toEqual({
      blocked: false,
      reason: null,
      message: null,
      minShellVersion: '0.33.0',
      baselineTag: 'v0.33.0',
      missingShellCapabilitiesCount: 0,
      missingShellCapabilities: [],
    });

    const worktreeList = execFileSync('git', ['worktree', 'list'], { cwd: gitDir, encoding: 'utf8' });
    expect(worktreeList.trim().split('\n')).toHaveLength(1);
  });

  it('uses explicit --min-shell-version as given without deriving', () => {
    const rendererDir = path.join(tmpDir, 'renderer-explicit');
    const baselineRoot = path.join(tmpDir, 'explicit-baseline-0.34.0');
    const outputDir = path.join(tmpDir, 'out-explicit');
    writeMinimalRendererBuild(rendererDir);
    writeStubBaseline(baselineRoot, [capA, capB]);

    const stdout = execFileSync(
      process.execPath,
      [
        buildRendererBundleScriptPath,
        '--renderer-dir', rendererDir,
        '--output-dir', outputDir,
        '--version', '0.34.2',
        '--min-shell-version', '0.34.0',
        '--shell-baseline-root', baselineRoot,
        '--bundle-base-url', 'https://oss.example/renderer-bundle/latest',
        '--no-detect-shell-capabilities',
        '--required-shell-capabilities', [capA, capB].join(','),
        '--skip-build',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );

    expect(stdout).toContain('[build-renderer-bundle] minShell=0.34.0 source=explicit');
    const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
    expect(manifest.minShellVersion).toBe('0.34.0');

    const gate = JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'));
    expect(gate.blocked).toBe(false);
    expect(gate.minShellVersion).toBe('0.34.0');
  });

  it('blocks publish with published-shell-list-unavailable, warning, and publish-gate.json when no published shell tags exist', () => {
    const emptyGitDir = path.join(tmpDir, 'git-no-tags');
    const rendererDir = path.join(tmpDir, 'renderer-no-tags');
    const outputDir = path.join(tmpDir, 'out-no-tags');
    initFixtureGitRepo(emptyGitDir);
    writeMinimalRendererBuild(rendererDir);

    const stdout = execFileSync(
      process.execPath,
      [
        buildRendererBundleScriptPath,
        '--git-root', emptyGitDir,
        '--renderer-dir', rendererDir,
        '--output-dir', outputDir,
        '--version', '0.34.2',
        '--bundle-base-url', 'https://oss.example/renderer-bundle/latest',
        '--no-detect-shell-capabilities',
        '--required-shell-capabilities', capA,
        '--skip-build',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );

    expect(stdout).toContain('[build-renderer-bundle] minShell=unresolved(published-shell-list-unavailable) source=derived');
    expect(stdout).toContain('::warning title=renderer-hot-update-blocked::reason=published-shell-list-unavailable');

    const gate = JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'));
    expect(gate.blocked).toBe(true);
    expect(gate.reason).toBe('published-shell-list-unavailable');
    expect(fs.existsSync(path.join(outputDir, 'manifest.json'))).toBe(true);
  });

  it('blocks publish with no-compatible-published-shell on the 2026-11-27 v0.33.0 rejection scenario', () => {
    const gitDir = path.join(tmpDir, 'git-2026-11-27');
    const rendererDir = path.join(tmpDir, 'renderer-2026-11-27');
    const outputDir = path.join(tmpDir, 'out-2026-11-27');
    initFixtureGitRepo(gitDir);
    const v0330StubIds = headCapabilities.slice(0, 10);
    const requiredByRenderer = headCapabilities.slice(0, 17);
    commitShellTag(gitDir, 'v0.33.0', v0330StubIds);
    writeMinimalRendererBuild(rendererDir);

    const stdout = execFileSync(
      process.execPath,
      [
        buildRendererBundleScriptPath,
        '--git-root', gitDir,
        '--renderer-dir', rendererDir,
        '--output-dir', outputDir,
        '--version', '0.33.0',
        '--bundle-base-url', 'https://oss.example/renderer-bundle/latest',
        '--no-detect-shell-capabilities',
        '--required-shell-capabilities', requiredByRenderer.join(','),
        '--skip-build',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );

    expect(stdout).toContain('[build-renderer-bundle] minShell=unresolved(no-compatible-published-shell) source=derived');
    expect(stdout).toContain('::warning title=renderer-hot-update-blocked::reason=no-compatible-published-shell missing=7');

    const gate = JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'));
    expect(gate.blocked).toBe(true);
    expect(gate.reason).toBe('no-compatible-published-shell');
    expect(gate.baselineTag).toBe('v0.33.0');
    expect(gate.missingShellCapabilitiesCount).toBe(7);
  });

  it('blocks publish with baseline-load-failed when a tag worktree cannot load shellCapabilities.ts', () => {
    const gitDir = path.join(tmpDir, 'git-broken-tag');
    const rendererDir = path.join(tmpDir, 'renderer-broken-tag');
    const outputDir = path.join(tmpDir, 'out-broken-tag');
    initFixtureGitRepo(gitDir);
    commitShellTag(gitDir, 'v0.33.0', null);
    writeMinimalRendererBuild(rendererDir);

    const stdout = execFileSync(
      process.execPath,
      [
        buildRendererBundleScriptPath,
        '--git-root', gitDir,
        '--renderer-dir', rendererDir,
        '--output-dir', outputDir,
        '--version', '0.34.2',
        '--bundle-base-url', 'https://oss.example/renderer-bundle/latest',
        '--no-detect-shell-capabilities',
        '--required-shell-capabilities', capA,
        '--skip-build',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );

    expect(stdout).toContain('[build-renderer-bundle] minShell=unresolved(baseline-load-failed) source=derived');
    expect(stdout).toContain('::warning title=renderer-hot-update-blocked::reason=baseline-load-failed');
    expect(stdout).toContain('tag=v0.33.0');

    const gate = JSON.parse(fs.readFileSync(path.join(outputDir, 'publish-gate.json'), 'utf8'));
    expect(gate.blocked).toBe(true);
    expect(gate.reason).toBe('baseline-load-failed');
    expect(gate.baselineTag).toBe('v0.33.0');
  });

  it('uses package version explicitly on --rollback-to-builtin with source=package-version (rollback)', () => {
    const outputDir = path.join(tmpDir, 'out-rollback');

    const stdout = execFileSync(
      process.execPath,
      [
        buildRendererBundleScriptPath,
        '--output-dir', outputDir,
        '--version', '0.34.2',
        '--rollback-to-builtin',
        '--rollback-reason', 'revert overlay',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );

    expect(stdout).toContain('[build-renderer-bundle] minShell=0.34.2 source=package-version (rollback)');
    const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
    expect(manifest).toEqual({
      version: '0.34.2',
      minShellVersion: '0.34.2',
      rollbackToBuiltin: true,
      rollbackReason: 'revert overlay',
    });
  });
});
