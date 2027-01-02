import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const GATE_SCRIPT = path.join(REPO_ROOT, 'scripts/ci/gitleaks-gate.mjs');
const FAKE_PAT = 'ghp_' + '9K3mP8xQ2vL7nR4wY6zB1cD5fG8hJ0kM3nP6';
const FAKE_PEM = [
  '-----BEGIN RSA PRIVATE ' + 'KEY-----',
  'MIIEpAIBAAKCAQEA7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1+fWIcPm1y3rQ==',
  '-----END RSA PRIVATE ' + 'KEY-----',
].join('\n');

function initRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitleaks-gate-test-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], {
      encoding: 'utf8',
    }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir, git, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function runGate(dir: string, args: string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [GATE_SCRIPT, '--repo', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

describe('scripts/ci/gitleaks-gate.mjs', () => {
  it('allows #5455/#5395/#5433 false-positive regressions in staged and PR diffs', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      const base = git('rev-parse', 'HEAD');
      fs.mkdirSync(path.join(dir, 'src/host/ipc'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'src/host/ipc/provider.ipc.ts'),
        [
          "const apiKey = resolveConfiguredApiKey(cfg);",
          "const stub = { apiKey: 'local-integration-key' };",
          "// session-task-result-session-work-123",
          "// N-FIX-ASK-MODE-WORKSPACE-WRITE-NO-APPROVAL-FU1",
        ].join('\n') + '\n',
      );
      git('add', '.');
      const staged = runGate(dir, ['--staged']);
      expect(staged.status, staged.stderr).toBe(0);

      git('commit', '-qm', 'clean change');
      const diffRes = runGate(dir, ['--base', base, '--head', 'HEAD', '--trusted-ref', base]);
      expect(diffRes.status, diffRes.stderr).toBe(0);
    } finally {
      cleanup();
    }
  });

  it('blocks real credentials with RuleID + File + Line and zero plaintext', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      const base = git('rev-parse', 'HEAD');
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/leak.ts'), `line1\nexport const pat = "${FAKE_PAT}";\n`);
      fs.writeFileSync(path.join(dir, 'src/key.pem'), `${FAKE_PEM}\n`);
      git('add', '.');

      const res = runGate(dir, ['--staged']);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('sensitive-scan-blocked:');
      expect(res.stderr).toContain('github-pat src/leak.ts:2');
      expect(res.stderr).toContain('private-key src/key.pem:1');
      expect(res.stderr).not.toContain(FAKE_PAT);
      expect(res.stderr).not.toContain('MIIEpAIBAAKCAQEA7VJTUt9Us8cKjMzEfYyjiWA4R4');

      git('commit', '-qm', 'add leak');
      const prRes = runGate(dir, ['--base', base, '--head', 'HEAD', '--trusted-ref', base]);
      expect(prRes.status).toBe(1);
      expect(prRes.stderr).toContain('github-pat src/leak.ts:2');
      expect(prRes.stderr).not.toContain(FAKE_PAT);
    } finally {
      cleanup();
    }
  });

  it('blocks explicit sensitivity markers without printing line text', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      const markers = ['\u516c\u53f8\u673a\u5bc6', '\u5ba2\u6237\u9690\u79c1', '\u4e25\u7981\u5916\u4f20'];
      for (const marker of markers) {
        fs.writeFileSync(path.join(dir, 'notes.md'), `ok\nsecret-payload-${marker}-hidden\n`);
        git('add', 'notes.md');
        const res = runGate(dir, ['--staged']);
        expect(res.status).toBe(1);
        expect(res.stderr).toContain('sensitive-marker notes.md:2');
        expect(res.stderr).not.toContain('secret-payload-');
      }
    } finally {
      cleanup();
    }
  });

  it('refuses candidate PR self-allowlisting via .gitleaks.toml, .gitleaksignore, subdir/case variants, or gitleaks:allow', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      const base = git('rev-parse', 'HEAD');
      fs.writeFileSync(
        path.join(dir, '.gitleaks.toml'),
        '[extend]\nuseDefault = true\n[[allowlists]]\npaths = [".*"]\n',
      );
      fs.writeFileSync(path.join(dir, '.gitleaksignore'), 'sub/leak.ts:github-pat:1\n');
      fs.writeFileSync(path.join(dir, '.GitLeaksIgnore'), 'sub/leak.ts:github-pat:1\n');
      fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'sub/.gitleaksignore'), 'sub/leak.ts:github-pat:1\n');
      fs.writeFileSync(path.join(dir, 'sub/leak.ts'), `export const t = "${FAKE_PAT}"; // gitleaks:allow\n`);
      git('add', '.');

      const staged = runGate(dir, ['--staged']);
      expect(staged.status).toBe(1);
      expect(staged.stderr).toContain('github-pat sub/leak.ts:1');
      expect(staged.stderr).not.toContain(FAKE_PAT);

      git('commit', '-qm', 'self bypass attempt');
      const prRes = runGate(dir, ['--base', base, '--head', 'HEAD', '--trusted-ref', base]);
      expect(prRes.status).toBe(1);
      expect(prRes.stderr).toContain('github-pat sub/leak.ts:1');
      expect(prRes.stderr).not.toContain(FAKE_PAT);
    } finally {
      cleanup();
    }
  });

  it('honors trusted base .gitleaksignore and fails closed on symlinked allowlist or missing gitleaks', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      fs.writeFileSync(path.join(dir, '.gitleaksignore'), 'fixture.ts:github-pat:1\n');
      git('add', '.gitleaksignore');
      git('commit', '-qm', 'trusted ignore on main');
      const trustedBase = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', trustedBase);

      fs.writeFileSync(path.join(dir, 'fixture.ts'), `export const f = "${FAKE_PAT}";\n`);
      git('add', 'fixture.ts');
      const allowed = runGate(dir, ['--staged']);
      expect(allowed.status, allowed.stderr).toBe(0);

      // Missing binary must fail closed (exit 2)
      const missingBin = runGate(dir, ['--staged'], { GITLEAKS_BIN: '/nonexistent/gitleaks' });
      expect(missingBin.status).toBe(2);
      expect(missingBin.stderr).toContain('sensitive-scan-error:');

      // Symlinked .gitleaksignore on trusted ref must fail closed (exit 2)
      fs.unlinkSync(path.join(dir, '.gitleaksignore'));
      fs.writeFileSync(path.join(dir, 'target.txt'), 'fixture.ts:github-pat:1\n');
      fs.symlinkSync('target.txt', path.join(dir, '.gitleaksignore'));
      git('add', '-A');
      git('commit', '-qm', 'symlink ignore');
      const symBase = git('rev-parse', 'HEAD');
      fs.writeFileSync(path.join(dir, 'other.ts'), 'export const x = 1;\n');
      git('add', 'other.ts');
      const symRes = runGate(dir, ['--staged', '--trusted-ref', symBase]);
      expect(symRes.status).toBe(2);
      expect(symRes.stderr).toContain('untrusted non-regular .gitleaksignore');
    } finally {
      cleanup();
    }
  });

  it('allows pure deletion, env-var replacement, and edits outside unchanged pre-existing secrets', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'src/existing.ts'),
        [
          `export const leaked = "${FAKE_PAT}";`,
          'export const marker = "\u4e25\u7981\u5916\u4f20";',
          'export const keep = 1;',
          'export const unrelated = 2;',
        ].join('\n') + '\n',
      );
      git('add', '.');
      git('commit', '-qm', 'baseline with preexisting secret');
      const base = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', base);

      // 1. Editing an unrelated line while leaving existing secret in unchanged context passes
      fs.writeFileSync(
        path.join(dir, 'src/existing.ts'),
        [
          `export const leaked = "${FAKE_PAT}";`,
          'export const marker = "\u4e25\u7981\u5916\u4f20";',
          'export const keep = 1;',
          'export const unrelated = 3;',
        ].join('\n') + '\n',
      );
      git('add', 'src/existing.ts');
      const unchangedCtx = runGate(dir, ['--staged']);
      expect(unchangedCtx.status, unchangedCtx.stderr).toBe(0);

      // 2. Replacing secret/marker with env var passes
      fs.writeFileSync(
        path.join(dir, 'src/existing.ts'),
        [
          'export const leaked = process.env.GH_TOKEN ?? "";',
          'export const keep = 1;',
          'export const unrelated = 3;',
        ].join('\n') + '\n',
      );
      git('add', 'src/existing.ts');
      const replaced = runGate(dir, ['--staged']);
      expect(replaced.status, replaced.stderr).toBe(0);
      git('commit', '-qm', 'replace secret with env var');
      const prReplaced = runGate(dir, ['--base', base, '--head', 'HEAD', '--trusted-ref', base]);
      expect(prReplaced.status, prReplaced.stderr).toBe(0);

      // 3. Pure file deletion passes
      fs.unlinkSync(path.join(dir, 'src/existing.ts'));
      git('add', '-A');
      const deleted = runGate(dir, ['--staged']);
      expect(deleted.status, deleted.stderr).toBe(0);
    } finally {
      cleanup();
    }
  });

  it('does not swallow +++ hunk body lines or collide a/key.txt with key.txt', () => {
    const { dir, git, cleanup } = initRepo();
    try {
      fs.writeFileSync(path.join(dir, 'doc.txt'), 'public\n++ \u4e25\u7981\u5916\u4f20\n');
      git('add', 'doc.txt');
      const triplePlus = runGate(dir, ['--staged']);
      expect(triplePlus.status).toBe(1);
      expect(triplePlus.stderr).toContain('sensitive-marker doc.txt:2');

      fs.unlinkSync(path.join(dir, 'doc.txt'));
      git('reset', '-q');
      fs.mkdirSync(path.join(dir, 'a'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'a/key.txt'), `export const k = "${FAKE_PAT}";\n`);
      fs.writeFileSync(path.join(dir, 'key.txt'), 'clean\n');
      git('add', 'a/key.txt', 'key.txt');
      const prefRes = runGate(dir, ['--staged']);
      expect(prefRes.status).toBe(1);
      expect(prefRes.stderr).toContain('github-pat a/key.txt:1');
      expect(prefRes.stderr).not.toContain(FAKE_PAT);
    } finally {
      cleanup();
    }
  });
});

describe('prompt-gate receipt digests', () => {
  const digest = 'a8c7925bc1e0d6f4' + 'fd59d423a870eb61' + '2c96f47b1e58d30a' + '75e29bd340fc16a8';
  const receipts = 'docs/eval/prompt-receipts';
  const receipt = `${receipts}/${digest}.json`;
  const nonDigest = 'Q7m4Bp3Tv9zX' + 'w8J6cN5kR2aF' + 's1Ht0dY4V7uG';

  it.each([
    ['allows matching evaluationKey', receipt, 'evaluationKey', digest, null],
    ['blocks matching evaluationKey in nested receipt path', `src/${receipt}`, 'evaluationKey', digest, 'generic-api-key'],
    ['blocks non-digest evaluationKey', receipt, 'evaluationKey', nonDigest, 'generic-api-key'],
    ['blocks hex apiKey in receipt', receipt, 'apiKey', digest, 'generic-api-key'],
    ['blocks evaluationKey in incorrectly named file', `${receipts}/other.json`, 'evaluationKey', digest, 'generic-api-key'],
    ['blocks hex apiKey in src', 'src/config.json', 'apiKey', digest, 'generic-api-key'],
    ['blocks GitHub PAT in receipt', receipt, 'token', FAKE_PAT, 'github-pat'],
  ] as const)('%s in staged and PR diffs', (_name, file, field, value, rule) => {
    const { dir, git, cleanup } = initRepo();
    try {
      fs.copyFileSync(path.join(REPO_ROOT, '.gitleaks.toml'), path.join(dir, '.gitleaks.toml'));
      git('add', '.gitleaks.toml');
      git('commit', '-qm', 'trusted repository config');
      const base = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', base);

      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), JSON.stringify({ [field]: value }, null, 2) + '\n');
      git('add', file);
      const staged = runGate(dir, ['--staged']);
      git('commit', '-qm', 'add fixture');
      const pr = runGate(dir, ['--base', base, '--head', 'HEAD', '--trusted-ref', base]);
      for (const result of [staged, pr]) {
        expect(result.status, result.stderr).toBe(rule ? 1 : 0);
        if (rule) expect(result.stderr).toContain(`${rule} ${file}:2`);
      }
    } finally {
      cleanup();
    }
  });
});

describe('security.yml pr-diff-gate workflow step', () => {
  const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/security.yml');
  const RECEIPT_DIGEST = 'b723dc476b23baf5' + 'f0a3562d3795bcfd' + '64db2208dfd0308e' + '98711ba003d81623';
  const RECEIPT_PATH = `docs/eval/prompt-receipts/${RECEIPT_DIGEST}.json`;
  const MAIN_ONLY_PATH = 'docs/evidence/main-only-uncovered.md';
  const ZERO_SHA = '0000000000000000000000000000000000000000';

  type WorkflowStep = {
    name?: string;
    run?: string;
    env?: Record<string, string>;
    'continue-on-error'?: boolean;
  };
  type WorkflowDoc = {
    jobs?: Record<string, { steps?: WorkflowStep[] }>;
  };
  type GitHubCtx = {
    event_name: string;
    base_ref?: string;
    event?: {
      before?: string;
      pull_request?: {
        base?: { sha?: string };
        head?: { sha?: string };
      };
    };
  };

  function loadPrDiffGateStep(): WorkflowStep {
    const doc = loadYaml(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as WorkflowDoc;
    const step = doc.jobs?.['pr-diff-gate']?.steps?.find(
      (s) => s.name === 'Gitleaks diff & sensitivity-marker gate',
    );
    expect(step, 'Gitleaks diff & sensitivity-marker gate step must exist').toBeDefined();
    expect(step?.run, 'step run script must be a non-empty string').toBeTruthy();
    return step!;
  }

  function lookupCtx(ctx: unknown, expr: string): string {
    const trimmed = expr.trim();
    if (!trimmed.startsWith('github.')) {
      throw new Error(`Unsupported workflow expression: ${trimmed}`);
    }
    let cur: unknown = ctx;
    for (const part of trimmed.slice('github.'.length).split('.')) {
      cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[part] : undefined;
    }
    return typeof cur === 'string' ? cur : '';
  }

  function resolveExpr(raw: string, ctx: GitHubCtx): string {
    return raw.replace(/\$\{\{([^}]+)\}\}/g, (_match, inner: string) => {
      for (const alt of inner.split('||')) {
        const val = lookupCtx(ctx, alt);
        if (val) return val;
      }
      return '';
    });
  }

  function runWorkflowStep(dir: string, step: WorkflowStep, ctx: GitHubCtx) {
    // Copy (never symlink) gitleaks-gate.mjs because its entry guard checks import.meta.url === file://${argv[1]}.
    const destScript = path.join(dir, 'scripts/ci/gitleaks-gate.mjs');
    fs.mkdirSync(path.dirname(destScript), { recursive: true });
    fs.copyFileSync(GATE_SCRIPT, destScript);

    const stepEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const [k, v] of Object.entries(step.env ?? {})) {
      stepEnv[k] = resolveExpr(String(v), ctx);
    }
    const script = resolveExpr(step.run ?? '', ctx);
    return spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: stepEnv,
    });
  }

  function initStaleBaseFixture() {
    const { dir, git, cleanup } = initRepo();
    fs.writeFileSync(path.join(dir, '.gitleaks.toml'), '[extend]\nuseDefault = true\n');
    git('add', '.gitleaks.toml');
    git('commit', '-qm', 'old base predating #5532');
    const oldBase = git('rev-parse', 'HEAD');

    // Advance main with #5532 allowlist, a prompt receipt, and an uncovered main-only credential-shaped literal (#5456 shape).
    fs.copyFileSync(path.join(REPO_ROOT, '.gitleaks.toml'), path.join(dir, '.gitleaks.toml'));
    fs.mkdirSync(path.dirname(path.join(dir, RECEIPT_PATH)), { recursive: true });
    fs.writeFileSync(
      path.join(dir, RECEIPT_PATH),
      JSON.stringify({ evaluationKey: RECEIPT_DIGEST }, null, 2) + '\n',
    );
    fs.mkdirSync(path.dirname(path.join(dir, MAIN_ONLY_PATH)), { recursive: true });
    fs.writeFileSync(path.join(dir, MAIN_ONLY_PATH), `main-only token = "${FAKE_PAT}"\n`);
    git('add', '.gitleaks.toml', RECEIPT_PATH, MAIN_ONLY_PATH);
    git('commit', '-qm', 'main advances with #5532 receipt and main-only literal');
    const mainHead = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', mainHead);

    return { dir, git, oldBase, mainHead, cleanup };
  }

  it('keeps the step blocking and passes GitHub expressions only through env', () => {
    const step = loadPrDiffGateStep();
    expect(step['continue-on-error']).toBeFalsy();
    expect(step.run).not.toContain('${{');
    expect(step.run).not.toContain('github.event.pull_request.base.sha');
  });

  it('passes on a PR merge commit when main added a #5532 receipt and an uncovered file, while stale base fails', () => {
    const step = loadPrDiffGateStep();
    const { dir, git, oldBase, mainHead, cleanup } = initStaleBaseFixture();
    try {
      git('checkout', '-qb', 'pr-clean', oldBase);
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/clean.ts'), 'export const ok = true;\n');
      git('add', 'src/clean.ts');
      git('commit', '-qm', 'clean PR change');
      const prHead = git('rev-parse', 'HEAD');

      // Detached main checkout merged with --no-ff so HEAD^1 = mainHead and HEAD^2 = prHead.
      git('checkout', '-q', '--detach', mainHead);
      git('merge', '--no-ff', '-qm', 'Merge pr-clean into main', prHead);
      expect(git('rev-parse', 'HEAD^1')).toBe(mainHead);
      expect(git('rev-parse', 'HEAD^2')).toBe(prHead);

      // Repro of old behavior: both --base and --trusted-ref at stale oldBase must fail.
      const staleRes = runGate(dir, ['--base', oldBase, '--head', 'HEAD', '--trusted-ref', oldBase]);
      expect(staleRes.status).toBe(1);
      expect(staleRes.stderr).toContain(`generic-api-key ${RECEIPT_PATH}:2`);
      expect(staleRes.stderr).toContain(`github-pat ${MAIN_ONLY_PATH}:1`);
      expect(staleRes.stderr).not.toContain(FAKE_PAT);

      // Updating only --trusted-ref to HEAD^1 while leaving --base stale still fails on the main-only file (#5456 shape).
      const halfFixRes = runGate(dir, ['--base', oldBase, '--head', 'HEAD', '--trusted-ref', mainHead]);
      expect(halfFixRes.status).toBe(1);
      expect(halfFixRes.stderr).toContain(`github-pat ${MAIN_ONLY_PATH}:1`);

      // Fixed workflow step passes (exit 0) even when the event carries the stale base SHA.
      const fixedRes = runWorkflowStep(dir, step, {
        event_name: 'pull_request',
        base_ref: 'main',
        event: { pull_request: { base: { sha: oldBase }, head: { sha: prHead } } },
      });
      expect(fixedRes.status, fixedRes.stderr).toBe(0);
    } finally {
      cleanup();
    }
  });

  it('still blocks a PR adding a real-key-shaped literal or rewriting .gitleaks.toml', () => {
    const step = loadPrDiffGateStep();
    const { dir, git, oldBase, mainHead, cleanup } = initStaleBaseFixture();
    try {
      // Case 1: PR adds a PAT-shaped literal.
      git('checkout', '-qb', 'pr-leak', oldBase);
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/pr-leak.ts'), `export const token = "${FAKE_PAT}";\n`);
      git('add', 'src/pr-leak.ts');
      git('commit', '-qm', 'PR introduces PAT');
      const leakHead = git('rev-parse', 'HEAD');

      git('checkout', '-q', '--detach', mainHead);
      git('merge', '--no-ff', '-qm', 'Merge pr-leak into main', leakHead);
      const leakRes = runWorkflowStep(dir, step, {
        event_name: 'pull_request',
        base_ref: 'main',
        event: { pull_request: { base: { sha: oldBase }, head: { sha: leakHead } } },
      });
      expect(leakRes.status).toBe(1);
      expect(leakRes.stderr).toContain('github-pat src/pr-leak.ts:1');
      expect(leakRes.stdout + leakRes.stderr).not.toContain(FAKE_PAT);

      // Case 2: PR rewrites .gitleaks.toml to allow everything and plants a PAT.
      git('checkout', '-qb', 'pr-allow-all', oldBase);
      fs.writeFileSync(
        path.join(dir, '.gitleaks.toml'),
        '[extend]\nuseDefault = true\n[[allowlists]]\npaths = [".*"]\n',
      );
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/bypass.ts'), `export const bypass = "${FAKE_PAT}";\n`);
      git('add', '.gitleaks.toml', 'src/bypass.ts');
      git('commit', '-qm', 'PR tries to allow-all gitleaks config');
      const bypassHead = git('rev-parse', 'HEAD');

      git('checkout', '-q', '--detach', mainHead);
      git('merge', '--no-ff', '-X', 'theirs', '-qm', 'Merge pr-allow-all into main', bypassHead);
      const bypassRes = runWorkflowStep(dir, step, {
        event_name: 'pull_request',
        base_ref: 'main',
        event: { pull_request: { base: { sha: oldBase }, head: { sha: bypassHead } } },
      });
      expect(bypassRes.status).toBe(1);
      expect(bypassRes.stderr).toContain('github-pat src/bypass.ts:1');
      expect(bypassRes.stdout + bypassRes.stderr).not.toContain(FAKE_PAT);
    } finally {
      cleanup();
    }
  });

  it('falls back to origin/<base_ref> on a non-merge PR checkout and still blocks a planted PAT', () => {
    const step = loadPrDiffGateStep();
    const { dir, git, cleanup } = initRepo();
    try {
      const mainHead = git('rev-parse', 'HEAD');
      git('checkout', '-qb', 'pr-non-merge', mainHead);
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/nonmerge-leak.ts'), `export const t = "${FAKE_PAT}";\n`);
      git('add', 'src/nonmerge-leak.ts');
      git('commit', '-qm', 'commit 1 adds PAT');

      // Second PR commit makes bare HEAD^1 point to commit 1, which already contains the PAT.
      fs.writeFileSync(path.join(dir, 'src/followup.ts'), 'export const f = 1;\n');
      git('add', 'src/followup.ts');
      git('commit', '-qm', 'commit 2 benign followup');
      const prHead = git('rev-parse', 'HEAD');

      const res = runWorkflowStep(dir, step, {
        event_name: 'pull_request',
        base_ref: 'main',
        event: { pull_request: { base: { sha: mainHead }, head: { sha: prHead } } },
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('github-pat src/nonmerge-leak.ts:1');
      expect(res.stdout + res.stderr).not.toContain(FAKE_PAT);
    } finally {
      cleanup();
    }
  });

  it('keeps push event behavior for valid before and all-zero before fallbacks', () => {
    const step = loadPrDiffGateStep();
    const { dir, git, cleanup } = initRepo();
    try {
      const originMain = git('rev-parse', 'HEAD');
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      // Commit already behind push `before` contains a PAT to prove valid `before` is actually used (not origin/main).
      fs.writeFileSync(path.join(dir, 'src/older.ts'), `export const older = "${FAKE_PAT}";\n`);
      git('add', 'src/older.ts');
      git('commit', '-qm', 'older commit before push range');
      const validBefore = git('rev-parse', 'HEAD');

      fs.writeFileSync(path.join(dir, 'src/pushed-clean.ts'), 'export const ok = 1;\n');
      git('add', 'src/pushed-clean.ts');
      git('commit', '-qm', 'clean push');
      const validPushRes = runWorkflowStep(dir, step, {
        event_name: 'push',
        event: { before: validBefore },
      });
      expect(validPushRes.status, validPushRes.stderr).toBe(0);

      // All-zero `before` falls back to origin/main, so src/older.ts added after origin/main is blocked.
      expect(git('rev-parse', 'refs/remotes/origin/main')).toBe(originMain);
      const zeroBeforeRes = runWorkflowStep(dir, step, {
        event_name: 'push',
        event: { before: ZERO_SHA },
      });
      expect(zeroBeforeRes.status).toBe(1);
      expect(zeroBeforeRes.stderr).toContain('github-pat src/older.ts:1');
      expect(zeroBeforeRes.stdout + zeroBeforeRes.stderr).not.toContain(FAKE_PAT);
    } finally {
      cleanup();
    }
  });
});
