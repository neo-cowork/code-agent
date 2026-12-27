import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { constants } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { logger } from '../services/infra/logger';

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
type GradingError = 'artifact-read-error' | 'artifact-parse-error' | 'unsupported-formula' | 'formula-engine-error';
export type Verdict = GradingError | 'pass' | 'agent-error' | 'missing-artifact' | 'invalid-artifact'
  | 'wrong-sheet' | 'outside-target' | 'formula-required' | 'wrong-values' | 'wrong-recalculation';

function gradingError(reason: GradingError, detail: string) {
  // Raw exceptions can include private paths, cell contents or submitted formulas.
  logger.warn('59196 grading failed', { reason, detail });
  return reason;
}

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

async function recalculate(workbook: ExcelJS.Workbook, phase: 'initial' | 'recalculation') {
  const calculated = XLSX.read(await workbook.xlsx.writeBuffer(), { type: 'buffer', sheetStubs: true });
  const sheet = calculated.Sheets[SHEET];
  for (const address of TARGET) {
    // A submitted cache must never stand in for a computed formula value.
    if (sheet[address]?.f) delete sheet[address].v;
  }
  try {
    calculate(calculated);
  } catch (error) {
    const unsupported = error instanceof Error && /: Function .+ not found$/.test(error.message);
    return gradingError(unsupported ? 'unsupported-formula' : 'formula-engine-error', phase);
  }
  return ROWS.map(row => sheet[`H${row}`]?.v);
}

export async function grade(
  input: ExcelJS.Workbook, outputPath: string, answerPath: string, group: Group,
): Promise<Verdict> {
  let output: ExcelJS.Workbook;
  try {
    const artifact = await fs.lstat(outputPath);
    if (!artifact.isFile()) return 'invalid-artifact';
    output = await readWorkbook(outputPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') return 'missing-artifact';
    if (code && Object.hasOwn(constants.errno, code)) return gradingError('artifact-read-error', code);
    return gradingError('artifact-parse-error', 'invalid-xlsx');
  }
  if (!output.getWorksheet(SHEET)) return 'wrong-sheet';
  if (!isDeepStrictEqual(outsideTarget(input), outsideTarget(output))) return 'outside-target';
  const hasFormulas = targetCells(output).some(cell => cell.formula);
  if (group === 'formulas' && targetCells(output).some(cell => !cell.formula)) return 'formula-required';

  const expected = values(await readWorkbook(answerPath));
  if (expected.some(value => typeof value !== 'string' || !value)) {
    throw new Error('59196 answer workbook has an empty or invalid target cell');
  }
  const actual = hasFormulas ? await recalculate(output, 'initial') : values(output);
  if (typeof actual === 'string') return actual;
  if (!isDeepStrictEqual(actual, expected)) return 'wrong-values';
  if (group === 'formulas') {
    const changedExpected = replaceInputs(output);
    const changedActual = await recalculate(output, 'recalculation');
    if (typeof changedActual === 'string') return changedActual;
    if (!isDeepStrictEqual(changedActual, changedExpected)) return 'wrong-recalculation';
  }
  return 'pass';
}
