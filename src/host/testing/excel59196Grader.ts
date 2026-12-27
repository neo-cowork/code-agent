import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';

type IndexFunction = (range: unknown[][], row: number, column?: number) => unknown;
const loadModule = createRequire(import.meta.url);
const calculate = loadModule('xlsx-calc') as {
  (workbook: XLSX.WorkBook): void;
  xlsx_Fx: { INDEX: IndexFunction };
  set_fx(name: string, evaluate: IndexFunction): void;
};
// Excel treats the second argument as the position for a one-row range.
const index = calculate.xlsx_Fx.INDEX;
calculate.set_fx('INDEX', (range, row, column) => (
  range.length === 1 && column === undefined ? index(range, 1, row) : index(range, row, column)
));
const SHEET = 'Sheet1';
const ROWS = [3, 4, 5];
const COLUMNS = [4, 5, 6, 7];
const TARGET = new Set(ROWS.map(row => `H${row}`));

export type Group = 'example' | 'values' | 'formulas';
export type Verdict = 'pass' | 'agent-error' | 'missing-artifact' | 'invalid-artifact'
  | 'wrong-sheet' | 'outside-target' | 'formula-required' | 'wrong-values' | 'wrong-recalculation';

export async function readWorkbook(file: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  return workbook;
}

function targetCells(workbook: ExcelJS.Workbook) {
  return ROWS.map(row => workbook.getWorksheet(SHEET)!.getCell(row, 8));
}

function values(workbook: ExcelJS.Workbook) {
  return targetCells(workbook).map(cell => cell.formula ? cell.result : cell.value);
}

function outsideTarget(workbook: ExcelJS.Workbook) {
  return workbook.worksheets.map(sheet => {
    const cells = new Map<string, unknown>();
    sheet.eachRow({ includeEmpty: true }, row => {
      row.eachCell({ includeEmpty: true }, cell => {
        if (sheet.name === SHEET && TARGET.has(cell.address)) return;
        if (cell.value !== null || Object.keys(cell.style).length > 0 || cell.note) {
          cells.set(cell.address, { value: cell.value, style: cell.style, note: cell.note });
        }
      });
    });
    return { name: sheet.name, merges: sheet.model.merges, cells };
  });
}

function replaceInputs(workbook: ExcelJS.Workbook) {
  const sheet = workbook.getWorksheet(SHEET)!;
  // Give each row a new winning column and each column a new title.
  const winners = ROWS.map(row => {
    const inputs = COLUMNS.map(column => Number(sheet.getCell(row, column).value));
    return (inputs.indexOf(Math.max(...inputs)) + 1) % COLUMNS.length;
  });
  const labels = COLUMNS.map(column => `recalc-${column}`);
  COLUMNS.forEach((column, index) => {
    sheet.getCell(2, column).value = labels[index];
    ROWS.forEach((row, rowIndex) => {
      sheet.getCell(row, column).value = index === winners[rowIndex] ? 100 : 0;
    });
  });
  return winners.map(index => labels[index]);
}

async function recalculate(workbook: ExcelJS.Workbook) {
  const calculated = XLSX.read(await workbook.xlsx.writeBuffer(), { type: 'buffer', sheetStubs: true });
  const sheet = calculated.Sheets[SHEET];
  for (const address of TARGET) {
    // A submitted cache must never stand in for a computed formula value.
    if (sheet[address]?.f) delete sheet[address].v;
  }
  try {
    calculate(calculated);
  } catch {
    return undefined;
  }
  return ROWS.map(row => sheet[`H${row}`]?.v);
}

export async function grade(
  input: ExcelJS.Workbook, outputPath: string, answerPath: string, group: Group,
): Promise<Verdict> {
  const artifact = await fs.lstat(outputPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!artifact) return 'missing-artifact';
  if (!artifact.isFile()) return 'invalid-artifact';
  const output = await readWorkbook(outputPath).catch(() => undefined);
  if (!output) return 'invalid-artifact';
  if (!output.getWorksheet(SHEET)) return 'wrong-sheet';
  if (!isDeepStrictEqual(outsideTarget(input), outsideTarget(output))) return 'outside-target';
  const hasFormulas = targetCells(output).some(cell => cell.formula);
  if (group === 'formulas' && targetCells(output).some(cell => !cell.formula)) return 'formula-required';

  const expected = values(await readWorkbook(answerPath));
  if (expected.some(value => typeof value !== 'string' || !value)) {
    throw new Error('59196 answer workbook has an empty or invalid target cell');
  }
  const actual = hasFormulas ? await recalculate(output) : values(output);
  if (!isDeepStrictEqual(actual, expected)) return 'wrong-values';
  if (group === 'formulas') {
    const changedExpected = replaceInputs(output);
    const changedActual = await recalculate(output);
    if (!isDeepStrictEqual(changedActual, changedExpected)) return 'wrong-recalculation';
  }
  return 'pass';
}
