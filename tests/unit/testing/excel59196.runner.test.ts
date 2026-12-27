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
] as const)('grades loaded 59196 at sendMessage (%s, %s)', async (mode, method, passes) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-runner-'));
  try {
    // Exercise normal answer-side merging with a temporary, output-independent assertion.
    await fs.mkdir(path.join(root, '.git'));
    const answers = path.join(root, 'eval');
    vi.stubEnv('NEO_EVAL_ANSWERS_DIR', answers);
    await fs.mkdir(path.join(answers, 'answers', path.dirname(source)), { recursive: true });
    await fs.writeFile(path.join(answers, 'answers', source), JSON.stringify({
      version: 1, source, cases: [{ id, expect: { max_turns: 1 } }],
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
            const target = sheet.getCell(row, 8);
            if (method === 'DAD') target.value = 'DAD'[row - 3];
            else if (method === 'constant') target.value = { formula: `"${label}"` };
            else if (mode === 'values') target.value = label;
            else target.value = { formula: `INDEX($D$2:$G$2,MATCH(MAX(D${row}:G${row}),D${row}:G${row},0))` };
          }
          await book.xlsx.writeFile(path.join(cwd, 'result.xlsx'));
        }
        return { responses: [], toolExecutions: [], turnCount: method === 'over-limit' ? 2 : 1, errors: [] };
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
    expect(summary.results[0].trialAggregate?.c).toBe(passes);
    expect(summary.results[0].trialAggregate?.n).toBe(3);
    expect(summary.results[0].trials?.map(trial => trial.score)).toEqual(expected.map((_, i) => i < passes ? 1 : 0));
    if (method === 'over-limit') {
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
