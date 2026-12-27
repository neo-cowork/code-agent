import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../src/host/services/infra/logger';
import { loadTestSuite } from '../../../src/host/testing/testCaseLoader';
import { runExcel59196 } from '../../helpers/excel59196';
import type { AgentFactory } from '../../../src/host/testing/testRunnerAgentInterface';

const root = path.resolve(__dirname, '../../..');
const rows = [3, 4, 5];
type Edit = (book: ExcelJS.Workbook, prompt: string, cwd: string) => void | string | Promise<void>;

function localModel(edit: Edit): AgentFactory {
  return ({ workingDirectory }) => ({
    reset: async () => {},
    getAgentInfo: () => ({ name: 'local fixture', model: 'deterministic', provider: 'mock' }),
    async sendMessage(prompt) {
      expect(await fs.readdir(workingDirectory)).toEqual(['test-59196.xlsx']);
      const book = new ExcelJS.Workbook();
      await book.xlsx.readFile(path.join(workingDirectory, 'test-59196.xlsx'));
      const name = await edit(book, prompt, workingDirectory);
      if (typeof name === 'string') await book.xlsx.writeFile(path.join(workingDirectory, name));
      return { responses: [], toolExecutions: [], turnCount: 1, errors: [] };
    },
  });
}

function fill(book: ExcelJS.Workbook, values: string) {
  rows.forEach((row, index) => { book.getWorksheet('Sheet1')!.getCell(row, 8).value = values[index]; });
}

function solve(book: ExcelJS.Workbook) {
  const sheet = book.getWorksheet('Sheet1')!;
  for (const row of rows) {
    const inputs = [4, 5, 6, 7].map(column => Number(sheet.getCell(row, column).value));
    sheet.getCell(row, 8).value = sheet.getCell(2, 4 + inputs.indexOf(Math.max(...inputs))).text;
  }
}

function useFormulas(book: ExcelJS.Workbook) {
  for (const row of rows) {
    book.getWorksheet('Sheet1')!.getCell(row, 8).value = {
      formula: `INDEX($D$2:$G$2,MATCH(MAX(D${row}:G${row}),D${row}:G${row},0))`,
    };
  }
}

const verdicts = (results: Awaited<ReturnType<typeof runExcel59196>>) => results.map(item => item.verdict);

describe('59196 isolated Excel benchmark', () => {
  it('loads ten blind prompts and retains the original example IDs in training', async () => {
    const suite = await loadTestSuite(path.join(root, '.claude/test-cases/18-excel-benchmark-tests.yaml'));
    expect(suite.cases).toHaveLength(10);
    for (const testCase of suite.cases) expect(testCase.prompt).not.toMatch(/预期|例如|示例/u);
    const training = await fs.readFile(path.join(root, 'benchmarks/excel-benchmark/training-examples.md'), 'utf8');
    const ids = [...training.matchAll(/^## (excel-bench-\S+)$/gm)].map(match => match[1]);
    expect(ids).toHaveLength(9);
    // Eight with expected answers, plus the date-dependent worked example.
    expect(new Set(ids).size).toBe(ids.length);
    expect(suite.cases.map(item => item.id)).toEqual(expect.arrayContaining(ids));
  });

  it('runs the worked example in the training group', async () => {
    const results = await runExcel59196(root, 'example', localModel((book, prompt) => {
      expect(prompt).toContain('D、A、D');
      fill(book, 'DAD');
      return 'result.xlsx';
    }));
    expect(verdicts(results)).toEqual(['pass']);
  });

  it('sends one answer-free loader prompt and gives each model only a fresh input', async () => {
    const prompts = new Set<string>();
    const dirs = new Set<string>();
    const results = await runExcel59196(root, 'values', localModel((book, prompt, cwd) => {
      prompts.add(prompt);
      dirs.add(cwd);
      expect(prompt).toContain('在 D:G 中找出该行最大数值所在的列');
      expect(prompt).toContain('result.xlsx');
      expect(prompt).not.toMatch(/预期|DAD|AAD|BBB|H[345]\s*=|answer/iu);
      expect(rows.map(row => book.getWorksheet('Sheet1')!.getCell(row, 8).value)).toEqual([null, null, null]);
      solve(book);
      return 'result.xlsx';
    }));
    expect(prompts.size).toBe(1);
    expect(dirs.size).toBe(3);
    for (const dir of dirs) await expect(fs.stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(verdicts(results)).toEqual(['pass', 'pass', 'pass']);
  });

  it('passes a fixed copy only on the first input', async () => {
    const results = await runExcel59196(root, 'values', localModel(book => {
      fill(book, 'DAD');
      return 'result.xlsx';
    }));
    expect(verdicts(results)).toEqual(['pass', 'wrong-values', 'wrong-values']);
  });

  it.each([
    ['missing artifact', () => undefined, 'missing-artifact'],
    ['wrong file', (book: ExcelJS.Workbook): string => { solve(book); return 'wrong.xlsx'; }, 'missing-artifact'],
    ['unmodified input', () => 'result.xlsx', 'wrong-values'],
    ['wrong sheet', (book: ExcelJS.Workbook): string => {
      solve(book);
      book.getWorksheet('Sheet1')!.name = 'Other';
      return 'result.xlsx';
    }, 'wrong-sheet'],
    ['outside target', (book: ExcelJS.Workbook): string => {
      solve(book);
      book.getWorksheet('Sheet1')!.getCell('D3').value = 999;
      return 'result.xlsx';
    }, 'outside-target'],
  ] as const)('rejects %s', async (_name, edit, expected) => {
    const results = await runExcel59196(root, 'values', localModel(edit));
    expect(verdicts(results)).toEqual([expected, expected, expected]);
  });

  it('requires formulas even when every submitted value is correct', async () => {
    const results = await runExcel59196(root, 'formulas', localModel(book => {
      solve(book);
      return 'result.xlsx';
    }));
    expect(verdicts(results)).toEqual(Array(3).fill('formula-required'));
  });

  it('accepts formulas that calculate and then recalculate from changed inputs', async () => {
    const results = await runExcel59196(root, 'formulas', localModel((book, prompt) => {
      expect(prompt).toContain('必须使用能随输入重算的 Excel 公式');
      useFormulas(book);
      return 'result.xlsx';
    }));
    expect(verdicts(results)).toEqual(Array(3).fill('pass'));
  });

  it('rejects formulas that wrap the correct initial values as constants', async () => {
    const results = await runExcel59196(root, 'formulas', localModel(book => {
      solve(book);
      for (const row of rows) {
        const cell = book.getWorksheet('Sheet1')!.getCell(row, 8);
        cell.value = { formula: `"${cell.text}"` };
      }
      return 'result.xlsx';
    }));
    expect(verdicts(results)).toEqual(Array(3).fill('wrong-recalculation'));
  });
});

describe('59196 grader diagnostics', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['artifact-read-error', 'EACCES'],
    ['artifact-parse-error', 'invalid-xlsx'],
    ['unsupported-formula', 'initial'],
    ['formula-engine-error', 'recalculation'],
  ] as const)('warns and reports %s without exposing workbook data', async (reason, detail) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    if (reason === 'formula-engine-error') {
      const { xlsx_Fx } = createRequire(import.meta.url)('xlsx-calc');
      const index = xlsx_Fx.INDEX;
      vi.spyOn(xlsx_Fx, 'INDEX').mockImplementation((...args: unknown[]) => {
        if (String(args[0]).includes('recalc-')) throw new Error('private-engine-detail');
        return index(...args);
      });
    }
    const results = await runExcel59196(root, 'formulas', localModel(async (book, _prompt, cwd) => {
      const output = path.join(cwd, 'result.xlsx');
      if (reason === 'artifact-parse-error') {
        await fs.writeFile(output, 'private-invalid-file');
        return;
      }
      useFormulas(book);
      if (reason === 'unsupported-formula') {
        book.getWorksheet('Sheet1')!.getCell('H3').value = { formula: 'PRIVATEFUNCTION(D3)' };
      }
      await book.xlsx.writeFile(output);
      if (reason === 'artifact-read-error') {
        vi.spyOn(Object.getPrototypeOf(book.xlsx), 'readFile')
          .mockRejectedValueOnce(Object.assign(new Error(output), { code: 'EACCES' }));
      }
    }));
    expect.soft(verdicts(results)).toEqual(Array(3).fill(reason));
    expect(warn.mock.calls).toEqual(Array(3).fill(['59196 grading failed', { reason, detail }]));
  });
});
