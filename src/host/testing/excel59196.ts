import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findRepositoryRoot } from './answerSide';
import type { AgentFactory, IsolatedTestExecutionFactory, TestExecutionContext } from './testRunnerAgentInterface';
import type { TestCase, TestResult } from './types';

export function isExcelBlindSetup(testCase: TestCase) {
  return testCase.id === 'excel-bench-59196' && testCase.setup?.[0] === 'excel-59196-blind';
}

export function blindPrompt(prompt: string, mode: 'values' | 'formulas') {
  const instruction = mode === 'formulas' ? 'H3:H5 每格必须使用能随输入重算的 Excel 公式。' : 'H3:H5 可以填写计算结果。';
  return prompt.trimEnd() + '\n' + instruction + ' 将完成的工作簿另存为 result.xlsx。';
}

export async function stageBlindInput(repo: string, variant: number, cwd: string) {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(path.join(repo, 'benchmarks/excel-benchmark/selected_10/59196', variant + '_59196_input.xlsx'));
  const sheet = book.getWorksheet('Sheet1');
  if (!sheet) throw new Error('59196 input missing Sheet1');
  for (const row of [3, 4, 5]) sheet.getCell(row, 8).value = null;
  await book.xlsx.writeFile(path.join(cwd, 'test-59196.xlsx'));
}

export async function runBlindVariant(
  testCaseDir: string, variant: number,
  factory: AgentFactory | undefined, isolated: IsolatedTestExecutionFactory | undefined,
  run: (context: TestExecutionContext) => Promise<TestResult>,
) {
  const repo = findRepositoryRoot(testCaseDir);
  if (!repo) throw new Error('59196 requires a repository');
  const workingDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-59196-'));
  try {
    await stageBlindInput(repo, variant, workingDirectory);
    if (isolated) {
      const context = await isolated(workingDirectory);
      try {
        if (context.workingDirectory !== workingDirectory) throw new Error('59196 workspace mismatch');
        return await run(context);
      } finally {
        await context.cleanup();
      }
    }
    if (!factory) throw new Error('59196 requires an isolated agent factory');
    const agent = await factory({ workingDirectory });
    return await run({ agent, workingDirectory });
  } finally {
    await fs.rm(workingDirectory, { recursive: true, force: true });
  }
}
