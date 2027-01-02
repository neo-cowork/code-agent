// ============================================================================
// xlsxCellView — 内置读取器打不开的工作簿按单元格读（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1）
//
// 模型用 openpyxl 写出的表格常带批注或图表，ExcelJS 4.4.0 读取时抛
// `Cannot read properties of undefined (reading 'comments' | 'anchors')`。每条读不了的用例
// 先用内置读取器本身复现这个错（夹具不复现缺陷，「读得开」就证明不了什么），再走生产入口。
// ============================================================================

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openpyxlWorkbook, type OpenpyxlWorkbookInput } from '../../../../helpers/openpyxlWorkbook';
import { loadXlsxCellView } from '../../../../../src/host/tools/modules/network/xlsxCellView';

const CELLS = { A1: '区域', B1: '销售额', A2: '华东', B2: '169000', A3: '合计', B3: '400000' };
const UNREADABLE_NOTE = "Cannot read properties of undefined (reading 'comments')";
const UNREADABLE_CHART = "Cannot read properties of undefined (reading 'anchors')";

let folder: string;

beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'xlsx-cell-view-'));
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

async function writeOpenpyxl(name: string, visual: Pick<OpenpyxlWorkbookInput, 'chart' | 'cellNote'>): Promise<string> {
  const file = path.join(folder, name);
  writeFileSync(file, await openpyxlWorkbook({ sheetName: '区域汇总', cells: CELLS, ...visual }));
  return file;
}

describe('loadXlsxCellView', () => {
  it('a workbook with a cell note and a chart, as openpyxl writes them, is read without them', async () => {
    const file = await writeOpenpyxl('note-and-chart.xlsx', { cellNote: true, chart: true });
    // 两样都读不了时内置读取器先栽在绘图上。
    await expect(new ExcelJS.Workbook().xlsx.readFile(file)).rejects.toThrow(UNREADABLE_CHART);

    const view = await loadXlsxCellView(file);

    expect(view.withoutVisualParts).toBe(true);
    expect(view.firstError).toBe(UNREADABLE_CHART);
    const sheet = view.workbook.getWorksheet('区域汇总');
    expect(sheet?.getCell('A2').value).toBe('华东');
    expect(sheet?.getCell('B3').value).toBe('400000');
    // 与图表、批注无关的关系照旧读出来。
    expect(sheet?.getCell('B1').hyperlink).toBe('https://example.com/report');
  });

  it.each([
    ['a chart', { chart: true, cellNote: false }, UNREADABLE_CHART, 'chart.xlsx'],
    ['a cell note', { chart: false, cellNote: true }, UNREADABLE_NOTE, 'note.xlsx'],
  ] as const)('a workbook with only %s is read the same way', async (_title, visual, reason, name) => {
    const file = await writeOpenpyxl(name, visual);
    await expect(new ExcelJS.Workbook().xlsx.readFile(file)).rejects.toThrow(reason);

    const view = await loadXlsxCellView(file);

    expect(view.withoutVisualParts).toBe(true);
    expect(view.firstError).toBe(reason);
    expect(view.workbook.worksheets.map((sheet) => sheet.name)).toEqual(['区域汇总']);
    expect(view.workbook.getWorksheet('区域汇总')?.getCell('B2').value).toBe('169000');
  });

  it('a workbook the stock reader opens is returned as it is, cell notes included', async () => {
    const file = path.join(folder, 'stock.xlsx');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('数据');
    sheet.getCell('A1').value = '月份';
    sheet.getCell('B1').value = '备注';
    sheet.getCell('B1').note = 'Excel 存的批注，内置读取器读得开';
    await workbook.xlsx.writeFile(file);

    const view = await loadXlsxCellView(file);

    expect(view.withoutVisualParts).toBe(false);
    expect(view.firstError).toBe('');
    expect(view.workbook.getWorksheet('数据')?.getCell('A1').value).toBe('月份');
    expect(view.workbook.getWorksheet('数据')?.getCell('B1').note).toBe('Excel 存的批注，内置读取器读得开');
  });

  it('the file on disk is not touched', async () => {
    const file = await writeOpenpyxl('unchanged.xlsx', { cellNote: true, chart: true });
    const digest = (): string => createHash('sha256').update(readFileSync(file)).digest('hex');
    const before = digest();

    await loadXlsxCellView(file);

    expect(digest()).toBe(before);
  });

  it('a file that stays unreadable without its visual parts reports the first reason', async () => {
    const file = path.join(folder, 'broken.xlsx');
    writeFileSync(file, 'not a zip archive');
    const stockReason = await new ExcelJS.Workbook().xlsx.readFile(file).then(() => '', (error: Error) => error.message);
    expect(stockReason).toMatch(/Can't find end of central directory/);

    await expect(loadXlsxCellView(file)).rejects.toThrow(stockReason);
  });
});
