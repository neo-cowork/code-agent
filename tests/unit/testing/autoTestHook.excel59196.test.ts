import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Worksheet } from 'exceljs';
import { expect, it, onTestFinished, vi } from 'vitest';
import { runAutoTests } from '../../../src/host/testing/autoTestHook';
import { readWorkbook } from '../../../src/host/testing/excel59196Grader';
import type { ModelConfig } from '../../../src/shared/contract/model';

const source = '.claude/test-cases/18-excel-benchmark-tests.yaml';
const fixtures = 'benchmarks/excel-benchmark/selected_10';
const id = 'excel-bench-59196';
const control = 'excel-bench-46167';
const model = { provider: 'mock', model: 'offline-excel' };

const { send, mockPolicy } = vi.hoisted(() => ({
  send: vi.fn<(dir: string, prompt: string, config: ModelConfig) => Promise<void>>(),
  mockPolicy: vi.fn(() => false),
}));

vi.mock('../../../src/host/testing/agentAdapter', () => ({
  StandaloneAgentAdapter: class {
    constructor(private config: { workingDirectory: string; modelConfig: ModelConfig }) {}
    getAgentInfo() { return { name: 'offline', ...this.config.modelConfig }; }
    usesMockEvalPolicy = mockPolicy;
    async reset() {}
    async sendMessage(prompt: string) {
      await send.call(this, this.config.workingDirectory, prompt, this.config.modelConfig);
      return { responses: ['done'], errors: [], turnCount: 1, toolExecutions: [] };
    }
  },
}));

// Keep real file reports, without opening the user's experiment database.
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => ({}) }));
vi.mock('@internal-evaluation/host/evaluation/experimentAdapter', () => ({
  ExperimentAdapter: class { async persistTestRun() {} },
}));

async function prepareProject() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-excel-'));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    send.mockReset();
    mockPolicy.mockReset();
    await fs.rm(root, { recursive: true, force: true });
  });
  const project = path.join(root, 'project');
  const answers = path.join(root, 'eval');
  vi.stubEnv('HOME', root);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('NEO_EVAL_ANSWERS_DIR', answers);
  vi.stubEnv('AUTO_TEST', 'true');
  vi.stubEnv('AUTO_TEST_IDS', id);
  vi.stubEnv('AUTO_TEST_PROVIDER', model.provider);
  vi.stubEnv('AUTO_TEST_MODEL', model.model);
  vi.stubEnv('AUTO_TEST_RESULTS_DIR', path.join(root, 'reports'));
  for (const name of ['AUTO_TEST_CASES_DIR', 'AUTO_TEST_TAGS', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY']) {
    vi.stubEnv(name, undefined);
  }
  await fs.mkdir(path.join(project, '.git'), { recursive: true });
  await fs.mkdir(path.join(project, path.dirname(source)), { recursive: true });
  await fs.copyFile(source, path.join(project, source));
  await fs.cp(path.join(fixtures, '59196'), path.join(project, fixtures, '59196'), { recursive: true });
  const pair = path.join(answers, 'answers', source);
  await fs.mkdir(path.dirname(pair), { recursive: true });
  await fs.writeFile(pair, JSON.stringify({
    version: 1, source, cases: [id, control].map(key => ({ id: key, expect: { max_turns: 1 } })),
  }));
  return project;
}

function runHook(project: string) {
  return runAutoTests({ event: 'SessionStart', sessionId: 'offline', timestamp: 1, workingDirectory: project });
}

function inputCells(sheet: Worksheet) {
  return [2, 3, 4, 5].map(row => [4, 5, 6, 7].map(col => sheet.getCell(row, col).value));
}

it.each([
  ['solve', [1, 1, 1]],
  ['missing', [0, 0, 0]],
  ['missing-second', [1, 0, 1]],
] as const)('runs paired 59196 via runAutoTests (%s)', async (method, expected) => {
  const project = await prepareProject();
  const observations: Array<{ files: string[]; inputs: ReturnType<typeof inputCells>; targets: unknown[] }> = [];
  send.mockImplementation(async dir => {
    const book = await readWorkbook(path.join(dir, 'test-59196.xlsx'));
    const sheet = book.getWorksheet('Sheet1')!;
    const rows = [3, 4, 5];
    observations.push({
      files: await fs.readdir(dir),
      inputs: inputCells(sheet),
      targets: rows.map(row => sheet.getCell(row, 8).value),
    });
    if (method === 'missing' || (method === 'missing-second' && observations.length === 2)) return;
    for (const row of rows) {
      const data = [4, 5, 6, 7].map(col => Number(sheet.getCell(row, col).value));
      sheet.getCell(row, 8).value = sheet.getCell(2, 4 + data.indexOf(Math.max(...data))).text;
    }
    await book.xlsx.writeFile(path.join(dir, 'result.xlsx'));
  });

  const summary = await runHook(project);
  const calls = send.mock.calls;
  const trials = summary?.results[0]?.trials;
  const dirs = new Set(calls.map(([dir]) => dir));
  const adapters = new Set(send.mock.contexts);
  const verdicts = trials?.map(trial => trial.failureReason ?? trial.status);
  console.log('runAutoTests', method, {
    calls: calls.length, dirs: dirs.size, adapters: adapters.size,
    summary: summary?.results[0]?.status ?? null, verdicts,
  });
  expect(calls).toHaveLength(3);
  expect(dirs.size).toBe(3);
  expect(adapters.size).toBe(3);
  expect(new Set(calls.map(([, prompt]) => prompt)).size).toBe(1);
  for (const [i, [dir, prompt, config]] of calls.entries()) {
    expect(dir).not.toBe(project);
    expect(config).toMatchObject(model);
    expect(prompt).toContain('在 D:G 中找出该行最大数值所在的列');
    expect(prompt).toContain('可以填写计算结果');
    expect(prompt).toContain('result.xlsx');
    expect(prompt).not.toMatch(/预期|示例|DAD|AAD|BBB|D、A、D|H[345]\s*=|answer/iu);
    const original = await readWorkbook(path.join(fixtures, '59196', (i + 1) + '_59196_input.xlsx'));
    const sheet = original.getWorksheet('Sheet1')!;
    expect(observations[i]).toEqual({
      files: ['test-59196.xlsx'],
      inputs: inputCells(sheet),
      targets: [null, null, null],
    });
    await expect(fs.stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  }
  expect(summary).toMatchObject({
    total: 1, plannedCaseIds: [id], completed: true, skipped: 0, notRun: 0,
    passed: method === 'solve' ? 1 : 0, failed: method === 'solve' ? 0 : 1,
    results: [{ testId: id, status: method === 'solve' ? 'passed' : 'failed',
      trialAggregate: { n: 3, c: expected.filter(Boolean).length } }],
  });
  expect(trials?.map(trial => trial.score)).toEqual(expected);
  expect(verdicts).toEqual(
    expected.map(pass => pass ? 'passed' : '59196: missing-artifact'),
  );
});

it('keeps an ordinary Excel case on the project adapter', async () => {
  const project = await prepareProject();
  vi.stubEnv('AUTO_TEST_IDS', control);
  const input = path.join(fixtures, '46167/1_46167_input.xlsx');
  await fs.mkdir(path.join(project, path.dirname(input)), { recursive: true });
  await fs.copyFile(input, path.join(project, input));
  expect(await runHook(project)).toMatchObject({ total: 1, passed: 1, results: [{ testId: control }] });
  expect(send).toHaveBeenCalledExactlyOnceWith(project, expect.stringContaining('test-46167.xlsx'), expect.objectContaining(model));
});

it.each(['not_run', 'skipped'])('does not dispatch 59196 for %s', async status => {
  const project = await prepareProject();
  if (status === 'not_run') vi.stubEnv('NEO_EVAL_ANSWERS_DIR', 'none');
  else mockPolicy.mockReturnValue(true);
  expect(await runHook(project)).toMatchObject({ total: 1, passed: 0, results: [{ testId: id, status }] });
  expect(send).not.toHaveBeenCalled();
});

// These executables start immediately on import (including process.exit and a require hook).
it.each(['scripts/real-test-entry.ts', 'benchmarks/excel-benchmark/run_real_eval.ts'])(
  'uses the shared standalone runner in %s',
  async entry => {
    const code = await fs.readFile(entry, 'utf8');
    expect(code).toMatch(/import\s*\{\s*createStandaloneTestRunner\s*\}\s*from ['"][^'"]+\/testing\/autoTestHook['"]/);
    expect(code).toMatch(/=\s*createStandaloneTestRunner\(\s*config,/);
    expect(code).not.toMatch(/new (?:testing\.)?(?:TestRunner|StandaloneAgentAdapter)\(/);
  },
);
