import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = resolve('scripts/ci/check-e2e-spec-routing.mjs');
const repoRoot = resolve('.');
const tempRoots: string[] = [];

function writeFixtureFile(root: string, relPath: string, content: string) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

interface FixtureOptions {
  manifestOverride?: (manifest: Record<string, unknown>) => void;
  extraFiles?: Record<string, string>;
  removeFiles?: string[];
  packageScripts?: Record<string, string>;
  workflowContent?: string;
  configContent?: string;
}

function createFixtureRepo(options: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'e2e-spec-routing-'));
  tempRoots.push(root);

  const packageScripts = options.packageScripts ?? {
    'test:swarm:e2e': 'node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts && playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/core.spec.ts',
  };
  writeFixtureFile(root, 'package.json', JSON.stringify({ name: 'fixture', scripts: packageScripts }, null, 2));

  writeFixtureFile(
    root,
    '.github/workflows/swarm-ci.yml',
    options.workflowContent ?? 'jobs:\n  full:\n    steps:\n      - run: npm run test:swarm:e2e\n',
  );

  writeFixtureFile(
    root,
    'tests/e2e/playwright.e2e.config.ts',
    options.configContent ?? `export default {
  testDir: '.',
  testMatch: ['**/*.spec.ts'],
  testIgnore: ['**/ignored.spec.ts'],
};\n`,
  );

  writeFixtureFile(
    root,
    'tests/e2e/core.spec.ts',
    "import { test, expect } from './fixtures/axeTest';\ntest('core', async () => { expect(1).toBe(1); });\n",
  );
  writeFixtureFile(
    root,
    'tests/e2e/tiered.spec.ts',
    "import { test, expect } from './fixtures/axeTest';\ntest('tiered', async () => { expect(1).toBe(1); });\n",
  );
  writeFixtureFile(
    root,
    'tests/e2e/broken.spec.ts',
    "import { test, expect } from '@playwright/test';\ntest('broken', async () => { expect(1).toBe(1); });\n",
  );

  const manifest: Record<string, unknown> = {
    schemaVersion: 1,
    ratchets: {
      maxQuarantineCount: 5,
      maxDeprecatedCount: 5,
      maxAxeExemptE2eSpecs: 1,
      minAxeCoveredE2eSpecs: 2,
      minWiredCiSpecs: 1,
    },
    legacyUnwiredBaseline: [
      'tests/e2e/tiered.spec.ts',
      'tests/e2e/broken.spec.ts',
    ],
    legacyAxeExemptBaseline: [
      'tests/e2e/broken.spec.ts',
    ],
    specs: [
      {
        path: 'tests/e2e/core.spec.ts',
        bucket: 'pr-required',
        ciStatus: 'wired',
        entry: {
          workflow: '.github/workflows/swarm-ci.yml',
          job: 'full',
          npmScript: 'test:swarm:e2e',
          config: 'tests/e2e/playwright.e2e.config.ts',
        },
        reason: 'Core PR spec',
      },
      {
        path: 'tests/e2e/tiered.spec.ts',
        bucket: 'pr-ui-tiered',
        ciStatus: 'planned',
        entry: {
          targetWorkflow: '.github/workflows/swarm-ci.yml',
          config: 'tests/e2e/playwright.e2e.config.ts',
        },
        reason: 'Tiered UI spec',
      },
      {
        path: 'tests/e2e/broken.spec.ts',
        bucket: 'quarantine-fix',
        ciStatus: 'quarantined',
        axeExempt: true,
        axeExemptReason: 'Legacy spec pending migration',
        entry: {
          config: 'tests/e2e/playwright.e2e.config.ts',
        },
        brokenReason: 'Stale selector',
      },
    ],
  };

  if (options.manifestOverride) {
    options.manifestOverride(manifest);
  }
  writeFixtureFile(root, 'tests/e2e/e2e-spec-manifest.json', JSON.stringify(manifest, null, 2));

  for (const [rel, content] of Object.entries(options.extraFiles ?? {})) {
    writeFixtureFile(root, rel, content);
  }
  for (const rel of options.removeFiles ?? []) {
    rmSync(join(root, rel), { force: true });
  }

  return root;
}

function runGate(root: string, extraArgs: string[] = []) {
  return spawnSync(process.execPath, [scriptPath, '--repo-root', root, ...extraArgs], {
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('check-e2e-spec-routing gate', () => {
  it('当前真实仓库动态对账通过（不硬编码精确总数，允许合法增容与减债）', () => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'tests/e2e/e2e-spec-manifest.json'), 'utf8')) as {
      ratchets: {
        maxQuarantineCount: number;
        maxDeprecatedCount: number;
        maxAxeExemptE2eSpecs: number;
        minAxeCoveredE2eSpecs: number;
        minWiredCiSpecs: number;
      };
      specs: Array<{ path: string; bucket: string; ciStatus: string }>;
    };
    const result = runGate(repoRoot, ['--json']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.summary.totalSpecs).toBe(manifest.specs.length);
    expect(parsed.summary.e2eSpecs).toBe(manifest.specs.filter((s) => s.path.startsWith('tests/e2e/')).length);
    expect(parsed.summary.axeCoveredE2eSpecs).toBeGreaterThanOrEqual(manifest.ratchets.minAxeCoveredE2eSpecs);
    expect(parsed.summary.axeExemptE2eSpecs).toBeLessThanOrEqual(manifest.ratchets.maxAxeExemptE2eSpecs);
    expect(parsed.summary.axeCoveredE2eSpecs + parsed.summary.axeExemptE2eSpecs).toBe(parsed.summary.e2eSpecs);
    expect(parsed.summary.wiredCiSpecs).toBeGreaterThanOrEqual(manifest.ratchets.minWiredCiSpecs);
    expect(parsed.summary.buckets['quarantine-fix']).toBeLessThanOrEqual(manifest.ratchets.maxQuarantineCount);
    expect(parsed.summary.buckets['deprecated-delete']).toBeLessThanOrEqual(manifest.ratchets.maxDeprecatedCount);
  });

  it('已接入 swarm-ci.yml smoke、gates-local.mjs 与 gates-fast', () => {
    const swarmCi = readFileSync(join(repoRoot, '.github/workflows/swarm-ci.yml'), 'utf8');
    const gatesLocal = readFileSync(join(repoRoot, 'scripts/gates-local.mjs'), 'utf8');
    const gatesFast = readFileSync(join(repoRoot, 'scripts/gates-fast.mjs'), 'utf8');
    const fastPolicy = readFileSync(join(repoRoot, 'scripts/lib/gates-fast-policy.json'), 'utf8');
    expect(swarmCi).toContain('node scripts/ci/check-e2e-spec-routing.mjs');
    expect(gatesLocal).toContain('scripts/ci/check-e2e-spec-routing.mjs');
    expect(gatesFast).toContain('scripts/ci/check-e2e-spec-routing.mjs');
    expect(fastPolicy).toContain('"e2e-spec-routing"');
  });

  it('反向变异：新增未登记的孤儿 .spec.ts 时门禁变红，删除后恢复变绿', () => {
    const root = createFixtureRepo();
    expect(runGate(root).status).toBe(0);

    const orphanRel = 'tests/e2e/orphan-unregistered.spec.ts';
    writeFixtureFile(
      root,
      orphanRel,
      "import { test } from './fixtures/axeTest';\ntest('orphan', async () => {});\n",
    );
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(`Orphan spec not registered in tests/e2e/e2e-spec-manifest.json: ${orphanRel}`);

    rmSync(join(root, orphanRel));
    expect(runGate(root).status).toBe(0);
  });

  it('反向变异：manifest 存在悬空路径时门禁变红', () => {
    const root = createFixtureRepo({
      removeFiles: ['tests/e2e/tiered.spec.ts'],
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('Dangling manifest entry (file does not exist): tests/e2e/tiered.spec.ts');
  });

  it('反向变异：非法 ciStatus（如 "todo"）或与 bucket 不匹配时门禁变红', () => {
    const root = createFixtureRepo({
      manifestOverride: (manifest) => {
        (manifest.specs as Array<Record<string, unknown>>)[0].ciStatus = 'todo';
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('invalid ciStatus "todo" for bucket "pr-required"');
  });

  it('反向变异：新增未接入 CI 的 planned / realrun-only spec（含删旧换新）时门禁变红', () => {
    // 删掉旧 planned `tiered.spec.ts` 换一个新 planned `sneaky-unwired.spec.ts`
    const root = createFixtureRepo({
      removeFiles: ['tests/e2e/tiered.spec.ts'],
      extraFiles: {
        'tests/e2e/sneaky-unwired.spec.ts': "import { test } from './fixtures/axeTest';\ntest('sneaky', async () => {});\n",
      },
      manifestOverride: (manifest) => {
        manifest.specs = (manifest.specs as Array<Record<string, unknown>>).filter((s) => s.path !== 'tests/e2e/tiered.spec.ts');
        (manifest.specs as Array<Record<string, unknown>>).push({
          path: 'tests/e2e/sneaky-unwired.spec.ts',
          bucket: 'pr-ui-tiered',
          ciStatus: 'planned',
          entry: {
            targetWorkflow: '.github/workflows/swarm-ci.yml',
            config: 'tests/e2e/playwright.e2e.config.ts',
          },
          reason: 'Attempting 1-for-1 replacement',
        });
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('new unwired spec (bucket="pr-ui-tiered", ciStatus="planned") is forbidden');
  });

  it('反向变异：ciStatus="wired" 的 spec 从 playwright test 命令段中移除或 --config 不匹配时门禁变红', () => {
    const omittedRoot = createFixtureRepo({
      packageScripts: {
        'test:swarm:e2e': 'playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/other.spec.ts',
      },
    });
    const omittedFail = runGate(omittedRoot);
    expect(omittedFail.status).toBe(1);
    expect(omittedFail.stderr).toContain('omits "tests/e2e/core.spec.ts"');

    // 预检脚本含正确 config，但 playwright test 段用了别的 config
    const wrongCfgRoot = createFixtureRepo({
      packageScripts: {
        'test:swarm:e2e': 'node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts && playwright test --config tests/e2e/playwright.other.config.ts tests/e2e/core.spec.ts',
      },
    });
    const wrongCfgFail = runGate(wrongCfgRoot);
    expect(wrongCfgFail.status).toBe(1);
    expect(wrongCfgFail.stderr).toContain('runs playwright test with config "tests/e2e/playwright.other.config.ts", expected "tests/e2e/playwright.e2e.config.ts"');
  });

  it('反向变异：workflow 中 npm run 被注释掉或声明了不存在的 entry.job 时门禁变红', () => {
    const commentedRoot = createFixtureRepo({
      workflowContent: 'jobs:\n  full:\n    steps:\n      # - run: npm run test:swarm:e2e\n      - run: echo noop\n',
    });
    const commentedFail = runGate(commentedRoot);
    expect(commentedFail.status).toBe(1);
    expect(commentedFail.stderr).toContain('does not execute non-commented "npm run test:swarm:e2e"');

    const badJobRoot = createFixtureRepo({
      manifestOverride: (manifest) => {
        ((manifest.specs as Array<Record<string, unknown>>)[0].entry as Record<string, unknown>).job = 'nonexistent-job';
      },
    });
    const badJobFail = runGate(badJobRoot);
    expect(badJobFail.status).toBe(1);
    expect(badJobFail.stderr).toContain('has no job named "nonexistent-job"');
  });

  it('反向变异：config 的 testMatch 收窄、testDir 不包含、或字符串 testIgnore 排除时均变红', () => {
    const narrowMatchRoot = createFixtureRepo({
      configContent: "export default { testDir: '.', testMatch: ['**/only-one.spec.ts'] };\n",
    });
    const narrowFail = runGate(narrowMatchRoot);
    expect(narrowFail.status).toBe(1);
    expect(narrowFail.stderr).toContain('tests/e2e/core.spec.ts: not matched by tests/e2e/playwright.e2e.config.ts testMatch');

    const outsideDirRoot = createFixtureRepo({
      configContent: "export default { testDir: './subdir', testMatch: ['**/*.spec.ts'] };\n",
    });
    const outsideFail = runGate(outsideDirRoot);
    expect(outsideFail.status).toBe(1);
    expect(outsideFail.stderr).toContain('tests/e2e/core.spec.ts: lies outside tests/e2e/playwright.e2e.config.ts testDir');

    const strIgnoreRoot = createFixtureRepo({
      configContent: "export default { testDir: '.', testMatch: ['**/*.spec.ts'], testIgnore: '**/core.spec.ts' };\n",
    });
    const strIgnoreFail = runGate(strIgnoreRoot);
    expect(strIgnoreFail.status).toBe(1);
    expect(strIgnoreFail.stderr).toContain('tests/e2e/core.spec.ts: silently ignored by tests/e2e/playwright.e2e.config.ts testIgnore pattern "**/core.spec.ts"');
  });

  it('反向变异：tests/e2e 新增未接入 fixtures/axeTest 或用 playwright/test 绕过的 spec 时门禁变红', () => {
    const root = createFixtureRepo({
      extraFiles: {
        'tests/e2e/bypass-axe.spec.ts': "import { expect } from './fixtures/axeTest';\nimport { test } from 'playwright/test';\ntest('bypass', async () => { expect(1).toBe(1); });\n",
      },
      packageScripts: {
        'test:swarm:e2e': 'playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/core.spec.ts tests/e2e/bypass-axe.spec.ts',
      },
      manifestOverride: (manifest) => {
        (manifest.specs as Array<Record<string, unknown>>).push({
          path: 'tests/e2e/bypass-axe.spec.ts',
          bucket: 'pr-required',
          ciStatus: 'wired',
          entry: {
            workflow: '.github/workflows/swarm-ci.yml',
            job: 'full',
            npmScript: 'test:swarm:e2e',
            config: 'tests/e2e/playwright.e2e.config.ts',
          },
          reason: 'Bypass attempt',
        });
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('tests/e2e/bypass-axe.spec.ts: must import { test } from fixtures/axeTest');
    expect(failed.stderr).toContain("tests/e2e/bypass-axe.spec.ts: must not import directly from '@playwright/test' or 'playwright/test'");
  });

  it('反向变异：quarantine-fix 超过上限 5（第 6 条）时门禁变红', () => {
    const extraFiles: Record<string, string> = {};
    const extraEntries: Array<Record<string, unknown>> = [];
    const extraUnwired: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const p = `tests/e2e/q${i}.spec.ts`;
      extraFiles[p] = "import { test } from './fixtures/axeTest';\ntest('q', async () => {});\n";
      extraUnwired.push(p);
      extraEntries.push({
        path: p,
        bucket: 'quarantine-fix',
        ciStatus: 'quarantined',
        entry: { config: 'tests/e2e/playwright.e2e.config.ts' },
        brokenReason: `Broken #${i}`,
      });
    }
    const root = createFixtureRepo({
      extraFiles,
      manifestOverride: (manifest) => {
        (manifest.legacyUnwiredBaseline as string[]).push(...extraUnwired);
        (manifest.specs as Array<Record<string, unknown>>).push(...extraEntries);
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('quarantine-fix count (6) exceeds ratchet 5');
  });

  it('正向扩增（Wave 1 场景）：新增 4 个走 axeTest 且 ciStatus="wired" 的 pr-required spec 登记进 manifest 后自然通过', () => {
    const wave1Specs = [
      'tests/e2e/geometry-guard.spec.ts',
      'tests/e2e/permission-allowlist.spec.ts',
      'tests/e2e/notification-triage.spec.ts',
      'tests/e2e/schedule-confirm-footer.spec.ts',
    ];
    const extraFiles: Record<string, string> = {};
    for (const p of wave1Specs) {
      extraFiles[p] = "import { test, expect } from './fixtures/axeTest';\ntest('wave1', async () => { expect(true).toBe(true); });\n";
    }
    const root = createFixtureRepo({
      extraFiles,
      packageScripts: {
        'test:swarm:e2e': `playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/core.spec.ts ${wave1Specs.join(' ')}`,
      },
      manifestOverride: (manifest) => {
        for (const p of wave1Specs) {
          (manifest.specs as Array<Record<string, unknown>>).push({
            path: p,
            bucket: 'pr-required',
            ciStatus: 'wired',
            entry: {
              workflow: '.github/workflows/swarm-ci.yml',
              job: 'full',
              npmScript: 'test:swarm:e2e',
              config: 'tests/e2e/playwright.e2e.config.ts',
            },
            reason: 'Wave 1 required spec',
          });
        }
      },
    });
    const passed = runGate(root, ['--json']);
    expect(passed.status, passed.stderr || passed.stdout).toBe(0);
    const parsed = JSON.parse(passed.stdout);
    expect(parsed.summary.axeCoveredE2eSpecs).toBe(6);
    expect(parsed.summary.wiredCiSpecs).toBe(5);
  });

  it('反向变异：axeExempt 等量转移（将历史豁免迁走并转给既有非豁免 spec）时门禁变红', () => {
    const root = createFixtureRepo({
      extraFiles: {
        'tests/e2e/broken.spec.ts': "import { test, expect } from './fixtures/axeTest';\ntest('fixed', async () => { expect(1).toBe(1); });\n",
        'tests/e2e/tiered.spec.ts': "import { test, expect } from '@playwright/test';\ntest('regressed', async () => { expect(1).toBe(1); });\n",
      },
      manifestOverride: (manifest) => {
        const specs = manifest.specs as Array<Record<string, unknown>>;
        const broken = specs.find((s) => s.path === 'tests/e2e/broken.spec.ts')!;
        delete broken.axeExempt;
        delete broken.axeExemptReason;
        const tiered = specs.find((s) => s.path === 'tests/e2e/tiered.spec.ts')!;
        tiered.bucket = 'quarantine-fix';
        tiered.ciStatus = 'quarantined';
        tiered.brokenReason = 'Swapped exemption attempt';
        tiered.axeExempt = true;
        tiered.axeExemptReason = 'Attempted 1-for-1 exemption transfer';
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('tests/e2e/tiered.spec.ts: axeExempt=true is frozen to historical exempt paths only');
  });

  it('反向变异：workflow 仅在 step name 或 echo 中出现 npm run 命令时门禁变红', () => {
    const root = createFixtureRepo({
      workflowContent: [
        'jobs:',
        '  full:',
        '    steps:',
        '      - name: npm run test:swarm:e2e',
        '        run: echo "placeholder && npm run test:swarm:e2e --"',
      ].join('\n'),
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('does not execute non-commented "npm run test:swarm:e2e" in an executable run: step');
  });

  it('反向变异：--project=webkit 指向的 project testMatch 未覆盖该 spec 时门禁变红', () => {
    const root = createFixtureRepo({
      packageScripts: {
        'test:swarm:e2e': 'playwright test --config tests/e2e/playwright.e2e.config.ts --project=webkit tests/e2e/core.spec.ts',
      },
      configContent: `export default {
  testDir: '.',
  projects: [
    { name: 'chromium' },
    { name: 'webkit', testMatch: ['**/only-webkit.spec.ts'] },
  ],
};\n`,
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('tests/e2e/core.spec.ts: excluded by selected project(s) in tests/e2e/playwright.e2e.config.ts');
  });

  it('反向变异：entry.config 使用越界相对路径（../）或软链逃逸仓库边界时门禁变红', () => {
    const root = createFixtureRepo({
      manifestOverride: (manifest) => {
        const specs = manifest.specs as Array<Record<string, unknown>>;
        (specs[0].entry as Record<string, unknown>).config = '../outside.config.ts';
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('escapes repository root');

    const symRoot = createFixtureRepo();
    const outsideCfg = join(tmpdir(), `outside-pw-${Date.now()}.config.ts`);
    writeFileSync(outsideCfg, "export default { testDir: '.' };\n", "utf8");
    rmSync(join(symRoot, "tests/e2e/playwright.e2e.config.ts"));
    symlinkSync(outsideCfg, join(symRoot, "tests/e2e/playwright.e2e.config.ts"));
    const symFailed = runGate(symRoot);
    rmSync(outsideCfg, { force: true });
    expect(symFailed.status).toBe(1);
    expect(symFailed.stderr).toContain('not a symlink');
  });
  it('反向变异：未授权的 quarantine-fix / axeExempt spec 混入 wired 脚本 test:swarm:e2e 时门禁变红', () => {
    const root = createFixtureRepo({
      packageScripts: {
        'test:swarm:e2e': 'playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/core.spec.ts tests/e2e/broken.spec.ts',
      },
    });
    const failed = runGate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('tests/e2e/broken.spec.ts: executed by wired package.json script "test:swarm:e2e" without matching manifest authorization');
  });
});
