// ============================================================================
// sheetSpillPage — 整表一页出图前给伸出已用列的文字留页宽（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修）
//
// LibreOffice 按已用列裁边：说明写得比表格宽时，页图里最后几个字被切掉，而表格应用里整句都看得到。
// 这里核对：只在这种情况下出一份撑宽的副本，占位格在最后一行下面、放得下整句的那一列；真被右边的
// 格子挡住的、换行的、合并的、靠右的不撑；原文件和副本里的其他部件不动。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { withRoomForSpilledText } from '../../../../../src/host/tools/media/sheetSpillPage';
import { openpyxlWorkbook } from '../../../../helpers/openpyxlWorkbook';

const TABLE = {
  A1: '区域', B1: '销售额', C1: '占比',
  A2: '华东', B2: '169000', C2: '42.3%',
  A3: '合计', B3: '400000', C3: '100.0%',
};
const LONG_NOTE = '说明：销售额用 SUMIF 按区域加总「销售明细」第 2–13 行，占比为各区域销售额占合计的比例';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'sheet-spill-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

async function prepare(bytes: Buffer): Promise<{ source: string; printable: string }> {
  const source = path.join(root, 'region-summary.xlsx');
  writeFileSync(source, bytes);
  const printable = await withRoomForSpilledText(source, path.join(root, 'out'));
  expect(readFileSync(source).equals(bytes), 'the delivered file stays untouched').toBe(true);
  return { source, printable };
}

/** 副本里多出来的那一格：地址拆成列号和行号。 */
async function marker(printable: string, part = 'xl/worksheets/sheet1.xml'): Promise<{ column: number; row: number } | null> {
  const zip = await JSZip.loadAsync(readFileSync(printable));
  const xml = await zip.file(part)!.async('string');
  const match = /<c r="([A-Z]+)(\d+)" t="inlineStr"><is><t xml:space="preserve"> <\/t>/.exec(xml);
  return match && { column: [...match[1]].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0), row: Number(match[2]) };
}

async function excelJsWorkbook(build: (sheet: import('exceljs').Worksheet) => void): Promise<Buffer> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  build(workbook.addWorksheet('汇总'));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('withRoomForSpilledText', () => {
  it('a note wider than the table gets a widened copy; the chart and every other part are carried over', async () => {
    const bytes = await openpyxlWorkbook({ sheetName: '区域 & 汇总', cells: { ...TABLE, A5: LONG_NOTE }, chart: true });
    const { source, printable } = await prepare(bytes);
    expect(printable).toBe(path.join(root, 'out', path.basename(source)));
    const at = await marker(printable);
    expect(at?.row).toBe(6);
    // 说明约 45 个全角字，每列 8.43 宽：至少要到第 10 列；上限是已用 3 列再加 24 列。
    expect(at?.column).toBeGreaterThanOrEqual(10);
    expect(at?.column).toBeLessThanOrEqual(27);
    const [before, after] = await Promise.all([bytes, readFileSync(printable)].map((data) => JSZip.loadAsync(data)));
    expect(Object.keys(after.files).sort()).toEqual(Object.keys(before.files).sort());
    for (const name of Object.keys(before.files).filter((entry) => entry !== 'xl/worksheets/sheet1.xml')) {
      expect(await after.file(name)?.async('string'), name).toBe(await before.file(name)?.async('string'));
    }
  });

  it('a centred header that is a little wider than the last column gets room as well', async () => {
    const { source, printable } = await prepare(await excelJsWorkbook((sheet) => {
      sheet.addRow(['区域', '销售额合计（元）']);
      sheet.addRow(['华东', 169000]);
      sheet.getCell('B1').alignment = { horizontal: 'center' };
    }));
    expect(printable).not.toBe(source);
    expect(await marker(printable)).toEqual({ column: 3, row: 3 });
  });

  it.each<[string, (sheet: import('exceljs').Worksheet) => void]>([
    ['every text fits its column', () => undefined],
    ['the next cell has content, so the application cuts the text too', (sheet) => { sheet.getCell('A5').value = LONG_NOTE; sheet.getCell('B5').value = '已核对'; }],
    ['the next cell holds a formula that was never calculated', (sheet) => { sheet.getCell('A5').value = LONG_NOTE; sheet.getCell('B5').value = { formula: 'SUM(B2:B2)' } as import('exceljs').CellFormulaValue; }],
    ['the text wraps inside its cell', (sheet) => { sheet.getCell('A5').value = LONG_NOTE; sheet.getCell('A5').alignment = { wrapText: true }; }],
    ['the text sits in a merged cell', (sheet) => { sheet.getCell('A5').value = LONG_NOTE; sheet.mergeCells('A5:C5'); }],
    ['the text is right aligned', (sheet) => { sheet.getCell('C5').value = LONG_NOTE; sheet.getCell('C5').alignment = { horizontal: 'right' }; }],
    ['a wide number, which never spills', (sheet) => { sheet.getCell('C5').value = 123456789012345; }],
  ])('uses the original file when %s', async (_name, change) => {
    const { source, printable } = await prepare(await excelJsWorkbook((sheet) => {
      sheet.addRow(['区域', '销售额', '占比']);
      sheet.addRow(['华东', 169000, 0.4225]);
      change(sheet);
    }));
    expect(printable).toBe(source);
    expect(existsSync(path.join(root, 'out'))).toBe(false);
  });

  it('widens only the sheet that needs it', async () => {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('明细').addRow(['区域', '金额']);
    const summary = workbook.addWorksheet('汇总');
    summary.addRow(['区域', '金额']);
    summary.getCell('A3').value = LONG_NOTE;
    const { printable } = await prepare(Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(await marker(printable, 'xl/worksheets/sheet1.xml')).toBeNull();
    expect((await marker(printable, 'xl/worksheets/sheet2.xml'))?.row).toBe(4);
  });

  it('a file that cannot be read is rendered as it is', async () => {
    const { source, printable } = await prepare(Buffer.from('not a zip archive'));
    expect(printable).toBe(source);
  });
});
