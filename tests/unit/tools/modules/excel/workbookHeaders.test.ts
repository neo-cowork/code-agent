// ============================================================================
// describeEmptyHeaders — 有数据的列有没有列标题（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修）
//
// 真跑 en/r21-xlsx-3：第 3 行表头写了“区域、销售额、数量、订单数”，占比列 E4–E7 有公式，E3 却是空的。
// 这里核对：空着的标题格点名；表头齐全、两块内容并排、没有表头的表都不说话；读不出来时不说话。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { describeEmptyHeaders } from '../../../../../src/host/tools/modules/excel/workbookHeaders';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'workbook-headers-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

type Row = Array<ExcelJS.CellValue>;
const share = (row: number): ExcelJS.CellFormulaValue => ({ formula: `B${row}/$B$7` });

async function describeRows(sheets: Record<string, Row[]>, change?: (workbook: ExcelJS.Workbook) => void): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) workbook.addWorksheet(name).addRows(rows);
  change?.(workbook);
  const file = path.join(root, 'region-summary.xlsx');
  await workbook.xlsx.writeFile(file);
  return describeEmptyHeaders(file);
}

describe('describeEmptyHeaders', () => {
  it('names the header cell that is empty above a column of formulas, below a title row', async () => {
    const output = await describeRows({
      区域汇总: [['区域销售汇总'], [], ['区域', '销售额（元）', '数量', '订单数'], ['华东', 169000, 290, 4, share(4)], ['华南', 129500, 160, 4, share(5)]],
      销售明细: [['订单号', '销售额（元）'], ['Q4-001', 32000]],
    });
    expect(output).toBe('⚠️ 列标题空着，下面却有数: 区域汇总!E3。补上标题再重新保存。');
  });

  it('names a gap in the middle of the header row and a date column', async () => {
    expect(await describeRows({ 明细: [['订单号', null, '销售额'], ['Q4-001', new Date('2026-10-03'), 32000]] }))
      .toContain('明细!B1。');
  });

  it.each<[string, Record<string, Row[]>]>([
    ['every column has a header', { 汇总: [['区域', '销售额', '占比'], ['华东', 169000, share(2)]] }],
    ['a figure stands apart from the table', { 汇总: [['区域', '销售额', null, null], ['华东', 169000, null, 400000]] }],
    ['the column without a header holds text', { 汇总: [['区域', '销售额'], ['华东', 169000, '含退货']] }],
    ['a sheet without a header row', { 汇总: [['总额', 400000], ['华东', 169000]] }],
    ['a sheet of notes', { 说明: [['数据来自 sales.xlsx'], ['金额单位为元']] }],
  ])('says nothing when %s', async (_name, sheets) => {
    expect(await describeRows(sheets)).toBe('');
  });

  it('says nothing about a header cell merged with its neighbour', async () => {
    const output = await describeRows({ 汇总: [['区域', '销售额', null], ['华东', 169000, 290]] }, (workbook) => {
      workbook.getWorksheet('汇总')!.mergeCells('B1:C1');
    });
    expect(output).toBe('');
  });

  it('says nothing about a file it cannot read', async () => {
    const file = path.join(root, 'broken.xlsx');
    writeFileSync(file, 'not a zip archive');
    expect(await describeEmptyHeaders(file)).toBe('');
  });
});
