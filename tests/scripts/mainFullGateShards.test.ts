import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
function root() {
  const dir = mkdtempSync(join(tmpdir(), 'main-gate-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Job = {
  needs?: string | string[];
  if?: string;
  'runs-on': string;
  'timeout-minutes': number | string;
  strategy?: { 'fail-fast'?: boolean };
  steps: Array<{ name?: string; 'timeout-minutes'?: number | string; run?: string; uses?: string; with?: Record<string, unknown> }>;
};
const workflow = loadYaml(readFileSync('.github/workflows/main-full-gate.yml', 'utf8')) as {
  env: Record<string, string>;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, Job>;
};

/** Evaluate the small expression subset this workflow uses (its operators match JavaScript). */
function evaluate(template: string | number, inputs: { drill_shard_minutes?: string }, ref: string) {
  return String(template).replace(/\$\{\{(.+?)\}\}/g, (_, expression: string) => String(
    new Function('inputs', 'github', 'fromJSON', `return (${expression});`)(inputs, { ref }, JSON.parse),
  ));
}

function guard(args: string[]) {
  return spawnSync(process.execPath, [resolve('scripts/ci/check-main-gate-shards.mjs'), ...args], { encoding: 'utf8' });
}

function verdict(results: Record<string, string>, options: { open?: object[]; ghFails?: boolean; drill?: string } = {}) {
  const dir = root();
  const calls = join(dir, 'calls.jsonl');
  const gh = join(dir, 'gh');
  writeFileSync(gh, [
    `#!${process.execPath}`,
    "const fs = require('node:fs');",
    `fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    ...(options.ghFails ? ["console.error('gh is down'); process.exit(1);"] : []),
    `if (process.argv[3] === 'list') console.log(${JSON.stringify(JSON.stringify(options.open ?? []))});`,
  ].join('\n'));
  chmodSync(gh, 0o755);
  const result = spawnSync(process.execPath, [resolve('scripts/ci/main-gate-verdict.mjs')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      NEEDS_JSON: JSON.stringify(Object.fromEntries(Object.entries(results).map(([job, value]) => [job, { result: value }]))),
      GATE_DRILL: options.drill ?? 'false',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'neo-cowork/code-agent',
      GITHUB_RUN_ID: '42',
      GITHUB_SHA: 'abc123',
    },
  });
  const ghCalls = existsSync(calls)
    ? readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
    : [];
  return { ...result, ghCalls };
}

const green = { typecheck: 'success', vitest: 'success', coverage: 'success' };

describe('main full gate workflow', () => {
  it('gives every job a limit of at most 70 minutes on a normal run', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const minutes = Number(evaluate(job['timeout-minutes'], {}, 'refs/heads/main'));
      expect(minutes, name).toBeGreaterThan(0);
      expect(minutes, name).toBeLessThanOrEqual(70);
    }
  });

  it('lets the verdict see every other job, whatever its result', () => {
    const others = Object.keys(workflow.jobs).filter((name) => name !== 'verdict');
    expect([...workflow.jobs.verdict.needs as string[]].sort()).toEqual(others.sort());
    expect(workflow.jobs.verdict.if).toBe('always()');
    expect(workflow.jobs.vitest.strategy?.['fail-fast']).toBe(false);
  });

  it('keeps shard and merge on macOS and refuses a missing blob', () => {
    for (const name of ['typecheck', 'vitest', 'coverage']) expect(workflow.jobs[name]['runs-on']).toBe('macos-latest');
    const upload = workflow.jobs.vitest.steps.find((step) => step.uses?.startsWith('actions/upload-artifact'));
    expect(upload?.with?.['if-no-files-found']).toBe('error');
    expect(upload?.with?.overwrite).toBe(true);
    expect(workflow.jobs.coverage.needs).toBe('vitest');
    const commands = workflow.jobs.coverage.steps.map((step) => step.run ?? '').join('\n');
    const order = ['--blobs vitest-blobs --shards 3', '--merge-reports=vitest-blobs --coverage', '--expected', '--compare-baseline']
      .map((text) => commands.indexOf(text));
    expect(order.every((offset) => offset >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('isolates drills from real runs', () => {
    // A step timeout fails the run; a job timeout only cancels it, which status readers skip.
    const suite = workflow.jobs.vitest.steps.find((step) => step.run?.includes('--shard='))!;
    expect(Number(workflow.jobs.vitest['timeout-minutes'])).toBeGreaterThan(60);
    const at = (inputs: { drill_shard_minutes?: string }, ref = 'refs/heads/main') => ({
      minutes: evaluate(suite['timeout-minutes']!, inputs, ref),
      group: evaluate(workflow.concurrency.group, inputs, ref),
      drill: evaluate(workflow.env.GATE_DRILL, inputs, ref),
    });
    const normal = { minutes: '60', group: 'main-full-gate-refs/heads/main', drill: 'false' };
    expect(at({})).toEqual(normal);
    // GitHub hands dispatch inputs over as strings and rejects a string limit, so it must be converted.
    expect(suite['timeout-minutes']).toBe("${{ fromJSON(inputs.drill_shard_minutes || '60') }}");
    expect(at({ drill_shard_minutes: '' })).toEqual(normal);
    expect(at({ drill_shard_minutes: '2' })).toEqual({ minutes: '2', group: 'main-full-gate-drill-refs/heads/main', drill: '2' });
    expect(at({}, 'refs/heads/topic')).toEqual({ minutes: '60', group: 'main-full-gate-refs/heads/topic', drill: 'true' });
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
  });
});

describe('main gate shard guard', () => {
  it('names the missing blob', () => {
    const dir = root();
    for (const shard of [1, 3]) writeFileSync(join(dir, `blob-${shard}.json`), '{}');
    const missing = guard(['--blobs', dir, '--shards', '3']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('缺少分片报告 blob-2.json');
    writeFileSync(join(dir, 'blob-2.json'), '{}');
    expect(guard(['--blobs', dir, '--shards', '3']).status).toBe(0);
  });

  it('names missing, extra and duplicated files', () => {
    const dir = root();
    const expected = join(dir, 'expected.json');
    const report = join(dir, 'report.json');
    writeFileSync(expected, JSON.stringify([{ file: resolve('tests/a.test.ts') }, { file: resolve('tests/b.test.ts') }]));
    const check = (files: string[]) => {
      writeFileSync(report, JSON.stringify({ testResults: files.map((file) => ({ name: resolve(file) })) }));
      return guard(['--expected', expected, '--report', report]);
    };
    expect(check(['tests/a.test.ts', 'tests/b.test.ts']).status).toBe(0);
    const bad = check(['tests/a.test.ts', 'tests/a.test.ts', 'tests/c.test.ts']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('没有跑到 tests/b.test.ts');
    expect(bad.stderr).toContain('名单外的文件 tests/c.test.ts');
    expect(bad.stderr).toContain('重复跑了 tests/a.test.ts');
  });

  it('accepts a real sharded run with a skipped file and catches a lost shard', () => {
    const dir = root();
    mkdirSync(join(dir, 'suite'));
    for (const name of ['one', 'two', 'three']) {
      writeFileSync(join(dir, 'suite', `${name}.test.ts`), `import { it } from 'vitest';\nit${name === 'two' ? '.skip' : ''}('${name}', () => {});\n`);
    }
    writeFileSync(join(dir, 'vitest.config.mjs'), "export default { test: { include: ['suite/*.test.ts'] } };\n");
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')));
    const vitest = (...args: string[]) => {
      const result = spawnSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), ...args, '--root', dir], { cwd: dir, encoding: 'utf8', env });
      expect(result.status, result.stdout + result.stderr).toBe(0);
    };
    for (const shard of [1, 2, 3]) vitest('run', `--shard=${shard}/3`, '--reporter=blob', `--outputFile.blob=blobs/blob-${shard}.json`);
    vitest('list', '--filesOnly', `--json=${join(dir, 'expected.json')}`);
    const merged = join(dir, 'merged.json');
    const merge = () => vitest('run', '--merge-reports=blobs', '--reporter=json', `--outputFile.json=${merged}`);
    merge();
    expect(guard(['--expected', join(dir, 'expected.json'), '--report', merged]).stdout).toContain('3 个测试文件全部跑到');
    rmSync(join(dir, 'blobs', 'blob-2.json'));
    merge();
    const lost = guard(['--expected', join(dir, 'expected.json'), '--report', merged]);
    expect(lost.status).toBe(1);
    expect(lost.stderr).toMatch(/没有跑到 .*\.test\.ts/);
  }, 60_000);
});

describe('main gate verdict', () => {
  it('passes quietly when every job succeeded', () => {
    const result = verdict(green);
    expect(result.status, result.stderr).toBe(0);
    expect(result.ghCalls).toEqual([]);
  });

  it.each(Object.keys(green).flatMap((job) => ['failure', 'cancelled', 'skipped'].map((value) => [job, value])))(
    'goes red and announces when %s is %s',
    (job, value) => {
      const opened = verdict({ ...green, [job]: value });
      expect(opened.status).toBe(1);
      expect(opened.ghCalls.map((call) => call[1])).toEqual(['list', 'create']);
      expect(opened.ghCalls[1].join('\n')).toContain(`- ${job}: ${value}`);
      expect(opened.ghCalls[1]).toContain('main 全量门红了（main-full-gate-red）');

      const commented = verdict({ ...green, [job]: value }, { open: [{ number: 7, title: 'main 全量门红了（main-full-gate-red）' }] });
      expect(commented.status).toBe(1);
      expect(commented.ghCalls[1].slice(0, 3)).toEqual(['issue', 'comment', '7']);
    },
  );

  it('stays red when gh fails or no results arrive', () => {
    expect(verdict({ ...green, vitest: 'cancelled' }, { ghFails: true }).status).toBe(1);
    expect(verdict({}).status).toBe(1);
  });

  it('never lets a drill comment on the real issue', () => {
    const result = verdict({ ...green, vitest: 'cancelled' }, { drill: '2', open: [{ number: 7, title: 'main 全量门红了（main-full-gate-red）' }] });
    expect(result.status).toBe(1);
    expect(result.ghCalls[1].slice(0, 2)).toEqual(['issue', 'create']);
    expect(result.ghCalls[1].join('\n')).toContain('main-full-gate-drill');
  });
});
