// ============================================================================
// excel_generate (native ToolModule) Tests — P1 Wave 4 D2b
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

// -----------------------------------------------------------------------------
// Mocks
// -----------------------------------------------------------------------------

const existsSyncMock = vi.fn().mockReturnValue(true);
const mkdirSyncMock = vi.fn();
const statSyncMock = vi.fn().mockReturnValue({ size: 8192 });

vi.mock('fs', () => ({
  existsSync: (...args: unknown[]) => existsSyncMock(...args),
  mkdirSync: (...args: unknown[]) => mkdirSyncMock(...args),
  statSync: (...args: unknown[]) => statSyncMock(...args),
}));

const { writeFileMock } = vi.hoisted(() => ({
  writeFileMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('exceljs', () => {
  class FakeCell {
    value: unknown = '';
    numFmt = '';
    font: unknown = {};
    border: unknown = {};
  }
  class FakeColumn {
    width = 10;
    eachCell(_opts: unknown, _cb: (c: FakeCell) => void) {
      // no-op
    }
  }
  class FakeRow {
    font: unknown = {};
    fill: unknown = {};
    height = 0;
    getCell() {
      return new FakeCell();
    }
  }
  class FakeWorksheet {
    rowCount = 3;
    addRow() {
      this.rowCount++;
      return new FakeRow();
    }
    getRow() {
      return new FakeRow();
    }
    getColumn() {
      return new FakeColumn();
    }
    getCell() {
      return new FakeCell();
    }
    mergeCells() {
      /* no-op */
    }
  }
  class FakeWorkbook {
    creator = '';
    created = new Date();
    xlsx = { writeFile: (p: string) => writeFileMock(p) };
    addWorksheet() {
      return new FakeWorksheet();
    }
  }
  return { default: { Workbook: FakeWorkbook } };
});

import { excelGenerateModule } from '../../../../../src/host/tools/modules/network/excelGenerate';

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: '/tmp/work',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext = makeCtx(),
  canUseTool: CanUseToolFn = allowAll,
  onProgress?: (p: { stage: string }) => void,
) {
  const handler = await excelGenerateModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

beforeEach(() => {
  existsSyncMock.mockReset().mockReturnValue(true);
  mkdirSyncMock.mockReset();
  statSyncMock.mockReset().mockReturnValue({ size: 8192 });
  writeFileMock.mockReset().mockResolvedValue(undefined);
});

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

describe('excelGenerateModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(excelGenerateModule.schema.name).toBe('excel_generate');
      expect(excelGenerateModule.schema.category).toBe('network');
      expect(excelGenerateModule.schema.permissionLevel).toBe('write');
      expect(excelGenerateModule.schema.inputSchema.required).toEqual(['title', 'data']);
    });

    it('exposes 5 themes via enum', () => {
      const themeProp = (excelGenerateModule.schema.inputSchema.properties as Record<string, { enum?: string[] }>).theme;
      expect(themeProp.enum).toEqual(['professional', 'colorful', 'minimal', 'dark', 'financial']);
    });
  });

  describe('validation & error gates', () => {
    it('rejects missing title', async () => {
      const result = await run({ data: '[]' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects missing data', async () => {
      const result = await run({ title: 'T' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const result = await run({ title: 'T', data: [{ a: 1 }] }, makeCtx(), denyAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when signal aborted', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const ctx = makeCtx({ abortSignal: ctrl.signal });
      const result = await run({ title: 'T', data: [{ a: 1 }] }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });

    it('rejects non-array non-string data', async () => {
      const result = await run({ title: 'T', data: 123 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('数据格式错误');
    });

    it('rejects empty parsed data', async () => {
      const result = await run({ title: 'T', data: [] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('未能解析出有效数据');
    });
  });

  describe('input format parsing', () => {
    it('accepts JSON array directly', async () => {
      const result = await run({ title: 'T', data: [{ name: 'a', age: 1 }] });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const meta = result.meta as Record<string, unknown>;
        expect(meta.rowCount).toBe(1);
        expect(meta.columnCount).toBe(2);
        expect(meta.artifact).toMatchObject({
          kind: 'spreadsheet',
          sourceTool: 'excel_generate',
          path: expect.stringMatching(/^\/tmp\/work\/spreadsheet-\d+\.xlsx$/),
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: 8192,
          metadata: {
            title: 'T',
            rowCount: 1,
            columnCount: 2,
            sheetName: 'Sheet1',
            theme: 'professional',
          },
        });
      }
    });

    it('parses Markdown table', async () => {
      const md = '| name | age |\n|---|---|\n| Lin | 30 |';
      const result = await run({ title: 'T', data: md });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const meta = result.meta as Record<string, unknown>;
        expect(meta.rowCount).toBe(1);
        expect(meta.columnCount).toBe(2);
      }
    });

    it('parses CSV', async () => {
      const csv = 'name,age\nLin,30\nDad,55';
      const result = await run({ title: 'T', data: csv });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const meta = result.meta as Record<string, unknown>;
        expect(meta.rowCount).toBe(2);
      }
    });

    it('parses TSV', async () => {
      const tsv = 'name\tage\nLin\t30';
      const result = await run({ title: 'T', data: tsv });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const meta = result.meta as Record<string, unknown>;
        expect(meta.rowCount).toBe(1);
      }
    });
  });

  describe('happy path', () => {
    it('returns expected metadata + attachment', async () => {
      const result = await run({ title: '员工', data: [{ 姓名: '张三', 部门: '技术部' }] });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('Excel 表格已生成');
        const meta = result.meta as Record<string, unknown>;
        expect(meta.theme).toBe('professional');
        expect(meta.fileSize).toBe(8192);
        const att = meta.attachment as Record<string, string | number>;
        expect(att.mimeType).toBe(
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        expect(att.category).toBe('document');
        expect(String(att.id).startsWith('xlsx-')).toBe(true);
      }
    });

    it('respects custom output_path', async () => {
      await run({
        title: 'T',
        data: [{ a: 1 }],
        output_path: '/tmp/work/custom.xlsx',
      });
      expect(writeFileMock).toHaveBeenCalledWith('/tmp/work/custom.xlsx');
    });

    it('resolves a relative output_path inside ctx.workingDir and writes there', async () => {
      const workingDir = await mkdtemp(join(tmpdir(), 'excel-generate-'));
      const expectedPath = join(workingDir, 'report.xlsx');
      try {
        writeFileMock.mockImplementationOnce((filePath: string) => writeFile(filePath, Buffer.from('xlsx')));
        const result = await run({ title: 'T', data: [{ a: 1 }], output_path: 'report.xlsx' }, makeCtx({ workingDir }));
        expect(result.ok).toBe(true);
        expect(writeFileMock).toHaveBeenCalledWith(expectedPath);
        expect(await readFile(expectedPath, 'utf8')).toBe('xlsx');
        if (result.ok) expect(result.output).toContain(expectedPath);
      } finally {
        await rm(workingDir, { recursive: true, force: true });
      }
    });

    it('creates output directory if missing', async () => {
      existsSyncMock.mockReturnValue(false);
      await run({ title: 'T', data: [{ a: 1 }] });
      expect(mkdirSyncMock).toHaveBeenCalledTimes(1);
    });

    it('honors all 5 themes', async () => {
      for (const theme of ['professional', 'colorful', 'minimal', 'dark', 'financial']) {
        const result = await run({ title: 'T', data: [{ a: 1, '%占比': 0.5 }], theme });
        expect(result.ok).toBe(true);
        if (result.ok) {
          const meta = result.meta as Record<string, unknown>;
          expect(meta.theme).toBe(theme);
        }
      }
    });
  });

  describe('error handling', () => {
    it('returns failure when xlsx.writeFile throws', async () => {
      writeFileMock.mockRejectedValueOnce(new Error('disk full'));
      const result = await run({ title: 'T', data: [{ a: 1 }] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('disk full');
    });
  });

  describe('onProgress', () => {
    it('emits starting and completing stages', async () => {
      const onProgress = vi.fn();
      await run({ title: 'T', data: [{ a: 1 }] }, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
      expect(stages).toContain('completing');
    });
  });

  describe('real row and column ranges', () => {
    it('returns sheet name, header row, data row range, and per-column A1 ranges for 12 orders', async () => {
      const orders = Array.from({ length: 12 }, (_, idx) => ({
        订单号: `ORD-${idx + 1}`,
        区域: idx % 2 === 0 ? '华东' : '华北',
        销售额: (idx + 1) * 1000,
      }));
      const result = await run({
        title: '季度销售明细',
        sheet_name: '订单明细',
        data: orders,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.output).toContain('工作表: 订单明细');
      expect(result.output).toContain('表头第 3 行');
      expect(result.output).toContain('数据第 4–15 行');
      expect(result.output).toContain('A (订单号): A4:A15');
      expect(result.output).toContain('B (区域): B4:B15');
      expect(result.output).toContain('C (销售额): C4:C15');

      const meta = result.meta as Record<string, unknown>;
      expect(meta.sheetName).toBe('订单明细');
      expect(meta.headerRow).toBe(3);
      expect(meta.firstDataRow).toBe(4);
      expect(meta.lastDataRow).toBe(15);
      expect(meta.columns).toEqual([
        { letter: 'A', header: '订单号', range: 'A4:A15' },
        { letter: 'B', header: '区域', range: 'B4:B15' },
        { letter: 'C', header: '销售额', range: 'C4:C15' },
      ]);
    });

    it('handles multi-letter column names beyond Z (column 27 = AA)', async () => {
      const wideRow: Record<string, number> = {};
      for (let i = 1; i <= 27; i += 1) wideRow[`C${i}`] = i;
      const result = await run({ title: 'Wide', data: [wideRow, wideRow] });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const cols = (result.meta as { columns: Array<{ letter: string; range: string }> }).columns;
      expect(cols[25]).toMatchObject({ letter: 'Z', range: 'Z4:Z5' });
      expect(cols[26]).toMatchObject({ letter: 'AA', range: 'AA4:AA5' });
    });
  });
});
