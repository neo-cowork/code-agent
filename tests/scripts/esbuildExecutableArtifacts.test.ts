import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const artifacts = {
  cli: 'dist/cli/index.cjs',
  cliBrowserHost: 'dist/cli/browserHost.cjs',
  webBrowserHost: 'dist/web/browserHost.cjs',
  workerSandbox: 'dist/cli/worker-sandbox.cjs',
  webServer: 'dist/web/webServer.cjs',
  mcp: 'dist/mcp-server.js',
  bridge: 'dist/bridge/code-agent-bridge.cjs',
  testRunner: 'dist/test-runner.cjs',
  testBrowserHost: 'dist/browserHost.cjs',
} as const;

function artifactPath(relativePath: string): string {
  return path.join(repoRoot, relativePath);
}

function firstLine(relativePath: string): string {
  return readFileSync(artifactPath(relativePath), 'utf8').split('\n', 1)[0];
}

function mode(relativePath: string): number {
  return statSync(artifactPath(relativePath)).mode & 0o777;
}

function createIsolatedCheckout(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'esbuild-cli-isolated-'));
  for (const entry of ['esbuild.config.ts', 'package.json', 'tsconfig.json']) {
    cpSync(path.join(repoRoot, entry), path.join(root, entry));
  }
  for (const entry of ['src', 'scripts', 'artifact-knowledge']) {
    cpSync(path.join(repoRoot, entry), path.join(root, entry), { recursive: true });
  }

  const realNodeModules = path.join(repoRoot, 'node_modules');
  const linkedNodeModules = path.join(root, 'node_modules');
  mkdirSync(linkedNodeModules, { recursive: true });
  for (const entry of readdirSync(realNodeModules)) {
    if (entry.startsWith('.') || entry === 'marked-terminal') continue;
    const source = path.join(realNodeModules, entry);
    const target = path.join(linkedNodeModules, entry);
    if (entry.startsWith('@')) {
      mkdirSync(target, { recursive: true });
      for (const scopedEntry of readdirSync(source)) {
        symlinkSync(path.join(source, scopedEntry), path.join(target, scopedEntry), 'dir');
      }
    } else {
      symlinkSync(source, target, 'dir');
    }
  }
  cpSync(path.join(realNodeModules, 'marked-terminal'), path.join(linkedNodeModules, 'marked-terminal'), { recursive: true });
  return root;
}

function runIsolatedCliBuild(root: string): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    [path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs'), 'esbuild.config.ts', 'cli'],
    { cwd: root, encoding: 'utf8' },
  );
}

describe.skipIf(process.platform === 'win32')('esbuild artifact executable modes', () => {
  beforeAll(() => {
    for (const relativePath of Object.values(artifacts)) {
      rmSync(artifactPath(relativePath), { force: true });
    }

    execFileSync('npm', ['run', 'build:worker'], { cwd: repoRoot, stdio: 'pipe' });
    // The web target reads ~/.code-agent/.env for a control-plane keys file.
    // Artifact modes only need the bundled key set, so the child gets an empty home.
    const home = mkdtempSync(path.join(os.tmpdir(), 'esbuild-artifact-home-'));
    try {
      // Build one target per child process to lower peak esbuild memory pressure vs. concurrent builds in esbuild.config.ts.
      for (const target of ['cli', 'web', 'mcp', 'bridge', 'test-runner']) {
        execFileSync(
          process.execPath,
          ['node_modules/tsx/dist/cli.mjs', 'esbuild.config.ts', target],
          {
            cwd: repoRoot,
            stdio: 'pipe',
            env: { ...process.env, HOME: home, USERPROFILE: home },
          },
        );
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 120_000);

  it('makes the CLI executable because its post-build artifact has a shebang', () => {
    expect(firstLine(artifacts.cli)).toBe('#!/usr/bin/env node');
    expect(mode(artifacts.cli)).toBe(0o755);
  });

  it('ships the same browser host beside all callers', () => {
    const cliHost = readFileSync(artifactPath(artifacts.cliBrowserHost));
    expect(cliHost.equals(readFileSync(artifactPath(artifacts.testBrowserHost)))).toBe(true);
    expect(cliHost.length).toBeGreaterThan(0);
    expect(cliHost.equals(readFileSync(artifactPath(artifacts.webBrowserHost)))).toBe(true);
  });

  it('keeps worker-sandbox non-executable because it has no shebang', () => {
    expect(firstLine(artifacts.workerSandbox)).not.toMatch(/^#!/);
    expect(mode(artifacts.workerSandbox)).toBe(0o644);
  });

  it('keeps webServer non-executable because it has no shebang', () => {
    expect(firstLine(artifacts.webServer)).not.toMatch(/^#!/);
    expect(mode(artifacts.webServer)).toBe(0o644);
  });

  it('keeps the MCP server executable because its entry has a shebang', () => {
    expect(firstLine(artifacts.mcp)).toBe('#!/usr/bin/env node');
    expect(mode(artifacts.mcp)).toBe(0o755);
  });

  it('keeps bridge non-executable because it has no shebang', () => {
    expect(firstLine(artifacts.bridge)).not.toMatch(/^#!/);
    expect(mode(artifacts.bridge)).toBe(0o644);
  });

  it('keeps test-runner non-executable because it has no shebang', () => {
    expect(firstLine(artifacts.testRunner)).not.toMatch(/^#!/);
    expect(mode(artifacts.testRunner)).toBe(0o644);
  });


  it('keeps highlight.js grammar modules out of the CLI bundle', () => {
    const bundle = readFileSync(artifactPath(artifacts.cli), 'utf8');
    expect(bundle).not.toContain('brainfuck');
    expect(bundle).not.toContain('arnoldc');
    expect(bundle).not.toContain('createEmphasize');
    expect(bundle).not.toContain('highlightAuto');
    expect(bundle).not.toContain('lowlight');
  });

  it('fails the CLI build when the marked-terminal highlight-strip marker is missing', () => {
    const isolated = createIsolatedCheckout();
    try {
      const markedTerminalEntry = path.join(isolated, 'node_modules/marked-terminal/dist/index.js');
      writeFileSync(
        markedTerminalEntry,
        readFileSync(markedTerminalEntry, 'utf8').replace('createEmphasize(all)', 'createEmphasize(undefined)'),
      );
      const result = runIsolatedCliBuild(isolated);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain('marked-terminal highlight strip marker missing: const emphasize = createEmphasize(all);');
    } finally {
      rmSync(isolated, { recursive: true, force: true });
    }
  }, 60_000);
});
