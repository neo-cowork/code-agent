import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { expect, it, vi } from 'vitest';
import { createDefaultConfig, TestRunner } from '../../../src/host/testing/testRunner';
import type { AgentFactory } from '../../../src/host/testing/testRunnerAgentInterface';

const source = '.claude/test-cases/18-excel-benchmark-tests.yaml';
const fixtures = 'benchmarks/excel-benchmark/selected_10/59196';
const id = 'excel-bench-59196';

const legacy = {
  type: 'response_contains', description: 'Synthetic legacy response',
  weight: 1, critical: true, params: { text: 'D' },
};

async function inspect(file: string) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  const sheet = book.getWorksheet('Sheet1')!;
  return {
    inputs: [2, 3, 4, 5].map(row => [4, 5, 6, 7].map(col => sheet.getCell(row, col).value)),
    targets: [3, 4, 5].map(row => sheet.getCell(row, 8).value),
  };
}

it.each([
  ['values', 'missing', 0],
  ['values', 'DAD', 1],
  ['formulas', 'DAD', 0],
  ['formulas', 'constant', 0],
  ['values', 'solve', 3],
  ['formulas', 'solve', 3],
  ['values', 'tamper', 0],
  ['values', 'over-limit', 0],
  ['values', 'mixed-limit', 0],
  ['values', 'missing-tool', 0],
  ['values', 'agent-error', 0],
  ['values', 'legacy-fields', 3],
] as const)('grades loaded 59196 at sendMessage (%s, %s)', async (mode, method, passes) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-runner-'));
  try {
    await fs.mkdir(path.join(root, '.git'));
    const answers = path.join(root, 'eval');
    vi.stubEnv('NEO_EVAL_ANSWERS_DIR', answers);
    await fs.mkdir(path.join(answers, 'answers', path.dirname(source)), { recursive: true });
    await fs.writeFile(path.join(answers, 'answers', source), JSON.stringify({
      version: 1, source, cases: [{
        id,
        expect: method === 'legacy-fields'
          ? { max_turns: 1, response_contains: ['D'], final_answer: 'synthetic' }
          : { max_turns: 1 },
        expectations: [
          legacy,
          ...(method === 'missing-tool' ? [{ ...legacy, type: 'tool_called', params: { tool: 'Read' } }] : []),
          ...(method === 'mixed-limit' ? [{ ...legacy, type: 'no_crash', params: {} }] : []),
        ],
      }],
    }));
    const testCaseDir = path.join(root, path.dirname(source));
    await fs.mkdir(testCaseDir, { recursive: true });
    await fs.copyFile(source, path.join(root, source));
    await fs.mkdir(path.join(root, fixtures), { recursive: true });
    const expected = [];
    for (const variant of [1, 2, 3]) {
      const input = path.join(fixtures, variant + '_59196_input.xlsx');
      await fs.copyFile(input, path.join(root, input));
      const answer = path.join(fixtures, variant + '_59196_answer.xlsx');
      await fs.copyFile(answer, path.join(root, answer));
      expected.push((await inspect(input)).inputs);
    }
    const seen: Array<Awaited<ReturnType<typeof inspect>> & {
      prompt: string; cwd: string; files: string[];
    }> = [];
    const factory: AgentFactory = ({ workingDirectory: cwd }) => ({
      getAgentInfo: () => ({ name: 'local', provider: 'mock', model: 'deterministic' }),
      reset: async () => {},
      async sendMessage(prompt) {
        seen.push({ prompt, cwd, files: await fs.readdir(cwd),
          ...await inspect(path.join(cwd, 'test-59196.xlsx')) });
        let response = '';
        if (method !== 'missing') {
          const book = new ExcelJS.Workbook();
          const input = path.join(cwd, 'test-59196.xlsx');
          await book.xlsx.readFile(input);
          const sheet = book.getWorksheet('Sheet1')!;
          if (method === 'tamper') {
            sheet.getCell('A1').value = 'changed';
            await book.xlsx.writeFile(input);
          }
          for (const row of [3, 4, 5]) {
            const data = [4, 5, 6, 7].map(col => Number(sheet.getCell(row, col).value));
            const label = sheet.getCell(2, 4 + data.indexOf(Math.max(...data))).text;
            response += method === 'DAD' ? 'DAD'[row - 3] : label;
            const target = sheet.getCell(row, 8);
            if (method === 'DAD') target.value = 'DAD'[row - 3];
            else if (method === 'constant') target.value = { formula: `"${label}"` };
            else if (mode === 'values') target.value = label;
            else target.value = { formula: `INDEX($D$2:$G$2,MATCH(MAX(D${row}:G${row}),D${row}:G${row},0))` };
          }
          await book.xlsx.writeFile(path.join(cwd, 'result.xlsx'));
        }
        return {
          responses: [method === 'missing' ? 'D' : response], toolExecutions: [],
          turnCount: method === 'over-limit' || method === 'mixed-limit' ? 2 : 1,
          errors: method === 'agent-error' ? ['Synthetic execution error'] : [],
        };
      },
    });
    const config = createDefaultConfig(root, {
      testCaseDir, filterIds: [id], enableEvalCritic: false, persistExperiment: false,
      excel59196Mode: mode,
    });
    const previous = path.join(root, 'test-59196.xlsx');
    await fs.writeFile(previous, 'prior run');
    const cleaned: string[] = [];
    const runner = new TestRunner(config, await factory(config), factory, undefined,
      mode === 'formulas' ? async (workingDirectory = root) => ({
        workingDirectory, agent: await factory({ workingDirectory }),
        cleanup: () => { cleaned.push(workingDirectory); },
      }) : undefined);
    const events: string[] = [];
    runner.addEventListener(event => {
      if (event.type === 'case_end') events.push(event.result.status);
    });
    const summary = await runner.runAll();

    expect(summary.results[0].trialAggregate?.n).toBe(3);
    expect(summary.results[0].trials?.map(trial => trial.score)).toEqual(expected.map((_, i) => i < passes ? 1 : 0));
    expect(summary.results[0].trialAggregate?.c).toBe(passes);
    expect(summary.passed).toBe(passes === 3 ? 1 : 0);
    expect(summary.failed).toBe(passes === 3 ? 0 : 1);
    expect(summary.results[0].score).toBe(passes === 3 ? 1 : 0);
    if (method === 'missing-tool') expect(summary.results[0].failureReason).toContain('[tool_called]');
    if (method === 'agent-error') expect(summary.results[0].failureReason).toContain('Synthetic execution error');
    if (method === 'over-limit' || method === 'mixed-limit') {
      expect(summary.results[0].failureReason).toContain('Expected at most 1 turns, got 2');
    }
    const status = passes === 3 ? 'passed' : 'failed';
    expect(summary.results.map(result => result.status)).toEqual([status]);
    expect(events).toEqual([...expected.map((_, i) => i < passes ? 'passed' : 'failed'), status]);
    expect(seen.map(item => item.targets)).toEqual(Array(3).fill([null, null, null]));
    expect(await fs.readFile(previous, 'utf8')).toBe('prior run');
    if (mode === 'formulas') expect(cleaned).toEqual(seen.map(item => item.cwd));
    expect(seen.map(item => item.inputs)).toEqual(expected);
    expect(new Set(seen.map(item => JSON.stringify(item.inputs))).size).toBe(3);
    expect(new Set(seen.map(item => item.prompt)).size).toBe(1);
    expect(new Set(seen.map(item => item.cwd)).size).toBe(3);
    for (const { prompt, files, cwd } of seen) {
      expect(files).toEqual(['test-59196.xlsx']);
      expect(prompt).toContain(mode === 'formulas' ? '必须使用能随输入重算的 Excel 公式' : '可以填写计算结果');
      expect(prompt).toContain('result.xlsx');
      expect(prompt).not.toMatch(/预期|示例|DAD|AAD|BBB|H[345]\s*=|answer/iu);
      await expect(fs.stat(cwd)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('keeps the response assertion for the example and unrelated cases', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-controls-'));
  try {
    const answers = path.join(root, 'eval');
    const testCaseDir = path.join(root, path.dirname(source));
    vi.stubEnv('NEO_EVAL_ANSWERS_DIR', answers);
    await fs.mkdir(path.join(root, '.git'));
    await fs.mkdir(testCaseDir, { recursive: true });
    await fs.mkdir(path.join(answers, 'answers', path.dirname(source)), { recursive: true });
    const ids = [id, 'excel-bench-CF_28766'];
    await fs.writeFile(path.join(root, source), JSON.stringify({
      name: 'Controls', cases: ids.map(key => ({ id: key, type: 'task', prompt: 'Example' })),
    }));
    await fs.writeFile(path.join(answers, 'answers', source), JSON.stringify({
      version: 1, source, cases: ids.map(key => ({ id: key, expect: { max_turns: 1 }, expectations: [legacy] })),
    }));
    const config = createDefaultConfig(root, {
      testCaseDir, filterIds: ids, enableEvalCritic: false, persistExperiment: false,
    });
    const runner = new TestRunner(config, {
      getAgentInfo: () => ({ name: 'local', provider: 'mock', model: 'deterministic' }),
      reset: async () => {},
      sendMessage: async () => ({ responses: ['BBB'], toolExecutions: [], turnCount: 1, errors: [] }),
    });
    const summary = await runner.runAll();
    expect(summary.failed).toBe(2);
    for (const result of summary.results) {
      expect(result.expectationResults).toMatchObject([{ passed: false }]);
    }
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
});
