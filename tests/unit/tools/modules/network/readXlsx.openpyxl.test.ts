// read_xlsx 读模型自己用 openpyxl 写出的表格：带图表或批注时也要给出单元格内容。
// 用真实读取器和真实压缩包，不打桩；产品自带的 Python 没有 pandas，不能指望那条兜底。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { executeReadXlsx } from '../../../../../src/host/tools/modules/network/readXlsx';
import { openpyxlWorkbook } from '../../../../helpers/openpyxlWorkbook';

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'read-xlsx-openpyxl-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function makeCtx() {
  const warn = vi.fn();
  const ctx = {
    sessionId: 'session-1',
    workingDir: dir,
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    emit: vi.fn(),
  } as unknown as ToolContext;
  return { ctx, warn };
}

const CELLS = { A1: '区域', B1: '销售额', A2: '华东', B2: '169000', A3: '合计', B3: '400000' };

describe('read_xlsx on workbooks written by openpyxl', () => {
  it.each([
    ['a chart', { chart: true }],
    ['a cell note', { cellNote: true }],
    ['a chart and a cell note', { chart: true, cellNote: true }],
  ])('returns the cells of a workbook that carries %s', async (_title, parts) => {
    const file = path.join(dir, 'region-summary.xlsx');
    writeFileSync(file, await openpyxlWorkbook({ sheetName: '区域汇总', cells: CELLS, ...parts }));
    const { ctx, warn } = makeCtx();

    const result = await executeReadXlsx({ file_path: file }, ctx, async () => ({ allow: true }));

    expect(result.ok ? '' : result.error).toBe('');
    if (!result.ok) return;
    expect(result.output).toContain('华东');
    expect(result.output).toContain('169000');
    expect(result.output).toContain('400000');
    expect(warn.mock.calls.some(([message]) => String(message).includes('pandas'))).toBe(false);
  });

  it('still reports a damaged file as unreadable', async () => {
    const file = path.join(dir, 'damaged.xlsx');
    writeFileSync(file, 'not a zip archive');
    const { ctx } = makeCtx();

    const result = await executeReadXlsx({ file_path: file }, ctx, async () => ({ allow: true }));

    expect(result).toMatchObject({ ok: false, code: 'FS_ERROR' });
  });
});
