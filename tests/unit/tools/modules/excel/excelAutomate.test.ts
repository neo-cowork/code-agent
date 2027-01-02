// ============================================================================
// ExcelAutomate (native ToolModule) Tests — P1 Wave 2
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { openpyxlWorkbook } from '../../../../helpers/openpyxlWorkbook';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

// -----------------------------------------------------------------------------
// Mock subordinate executors / legacy tools
// -----------------------------------------------------------------------------

const executeReadXlsxMock = vi.fn();
const executeExcelEditMock = vi.fn();
const excelGenerateExecuteMock = vi.fn();
const xlwingsExecuteMock = vi.fn();
const executePythonScriptMock = vi.fn();

vi.mock('../../../../../src/host/tools/modules/network/readXlsx', () => ({
  executeReadXlsx: (...args: unknown[]) => executeReadXlsxMock(...args),
}));

vi.mock('../../../../../src/host/tools/excel/excelEdit', () => ({
  executeExcelEdit: (...args: unknown[]) => executeExcelEditMock(...args),
}));

vi.mock('../../../../../src/host/tools/modules/network/excelGenerate', () => ({
  executeExcelGenerate: (...args: unknown[]) => excelGenerateExecuteMock(...args),
}));

vi.mock('../../../../../src/host/tools/modules/network/xlwingsExecute', () => ({
  executeXlwingsExecute: (...args: unknown[]) => xlwingsExecuteMock(...args),
}));

vi.mock('../../../../../src/host/tools/utils/pythonBridge', () => ({
  executePythonScript: (...args: unknown[]) => executePythonScriptMock(...args),
}));

import { excelAutomateModule } from '../../../../../src/host/tools/modules/excel/excelAutomate';
import { validateToolArgs } from '../../../../../src/host/agent/runtime/toolArgsValidator';
import { excelAutomateSchema } from '../../../../../src/host/tools/modules/excel/excelAutomate.schema';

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
    agentId: 'test-agent',
    workingDir: '/tmp',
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
  onProgress?: (p: { stage: string; percent?: number; detail?: string }) => void,
) {
  const handler = await excelAutomateModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

beforeEach(() => {
  executeReadXlsxMock.mockReset();
  executeExcelEditMock.mockReset();
  excelGenerateExecuteMock.mockReset();
  xlwingsExecuteMock.mockReset();
  executePythonScriptMock.mockReset();
});

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

describe('excelAutomateModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata aligned with legacy contract', () => {
      expect(excelAutomateModule.schema.name).toBe('ExcelAutomate');
      expect(excelAutomateModule.schema.category).toBe('excel');
      expect(excelAutomateModule.schema.permissionLevel).toBe('write');
      expect(excelAutomateModule.schema.inputSchema.required).toEqual(['action']);
    });

    it('action enum covers all 7 actions', () => {
      const actionEnum =
        (excelAutomateModule.schema.inputSchema.properties as Record<string, { enum?: string[] }>)
          .action.enum;
      expect(actionEnum).toEqual([
        'read',
        'generate',
        'edit',
        'automate',
        'list_sheets',
        'get_range',
        'validate_formulas',
      ]);
    });
  });

  describe('input validation', () => {
    it('returns INVALID_ARGS when action is missing', async () => {
      const r = await run({});
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('INVALID_ARGS');
        expect(r.error).toMatch(/action must be a string/);
      }
    });

    it('returns INVALID_ARGS for unknown action', async () => {
      const r = await run({ action: 'bogus' });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('INVALID_ARGS');
        expect(r.error).toMatch(/Unknown action/);
      }
    });
  });

  describe('permission gate', () => {
    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const r = await run({ action: 'read', file_path: 'a.xlsx' }, makeCtx(), denyAll);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('PERMISSION_DENIED');
      }
      expect(executeReadXlsxMock).not.toHaveBeenCalled();
    });
  });

  describe('abort', () => {
    it('returns ABORTED when abortSignal is already aborted', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const ctx = makeCtx({ abortSignal: ctrl.signal });
      const r = await run({ action: 'read', file_path: 'a.xlsx' }, ctx);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('ABORTED');
      }
      expect(executeReadXlsxMock).not.toHaveBeenCalled();
    });
  });

  describe('action: read', () => {
    it('requires file_path', async () => {
      const r = await run({ action: 'read' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('delegates to executeReadXlsx and forwards result', async () => {
      executeReadXlsxMock.mockResolvedValue({
        ok: true,
        output: 'table content',
        meta: { rowCount: 3 },
      });
      const r = await run({
        action: 'read',
        file_path: 'a.xlsx',
        sheet: 'Sheet1',
        format: 'json',
        max_rows: 100,
      });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.output).toBe('table content');
      expect(executeReadXlsxMock).toHaveBeenCalledTimes(1);
      const [params] = executeReadXlsxMock.mock.calls[0];
      expect(params).toMatchObject({
        file_path: 'a.xlsx',
        sheet: 'Sheet1',
        format: 'json',
        max_rows: 100,
      });
    });
  });

  describe('action: generate', () => {
    it('requires title and data', async () => {
      const r = await run({ action: 'generate', title: 'foo' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('delegates to native executeExcelGenerate', async () => {
      excelGenerateExecuteMock.mockResolvedValue({
        ok: true,
        output: 'Excel ok',
        meta: { filePath: '/tmp/foo.xlsx' },
      });
      const r = await run({
        action: 'generate',
        title: 'Sales',
        data: '[]',
        theme: 'colorful',
      });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.output).toBe('Excel ok');
      expect(excelGenerateExecuteMock).toHaveBeenCalledTimes(1);
    });

    it('propagates native failure as protocol error', async () => {
      excelGenerateExecuteMock.mockResolvedValue({
        ok: false,
        error: '生成失败',
      });
      const r = await run({ action: 'generate', title: 't', data: 'd' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toBe('生成失败');
    });
  });

  describe('action: edit', () => {
    it('requires file_path', async () => {
      const r = await run({ action: 'edit' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('requires operations', async () => {
      const r = await run({ action: 'edit', file_path: 'a.xlsx' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('delegates to executeExcelEdit', async () => {
      executeExcelEditMock.mockResolvedValue({
        success: true,
        output: 'edit done',
        metadata: { changeCount: 1 },
      });
      const r = await run({
        action: 'edit',
        file_path: 'a.xlsx',
        operations: [{ action: 'set_cell', cell: 'A1', value: 1 }],
        dry_run: true,
      });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.meta).toMatchObject({
          changeCount: 1,
          action: 'edit',
          operation: 'excel_edit',
          path: '/tmp/a.xlsx',
          outputPath: '/tmp/a.xlsx',
          operationCount: 1,
          dryRun: true,
          changedFiles: [],
        });
        expect(r.meta?.artifact).toBeUndefined();
      }
      expect(executeExcelEditMock).toHaveBeenCalledTimes(1);
      const [params] = executeExcelEditMock.mock.calls[0];
      expect(params).toMatchObject({ file_path: '/tmp/a.xlsx', dry_run: true });
    });

    it('adds spreadsheet artifact metadata when edit writes a workbook', async () => {
      executeExcelEditMock.mockResolvedValue({
        success: true,
        output: 'edit done',
        metadata: { changeCount: 1 },
      });
      const r = await run({
        action: 'edit',
        file_path: 'a.xlsx',
        operations: [{ action: 'set_cell', cell: 'A1', value: 1 }],
      });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.meta).toMatchObject({
          action: 'edit',
          operation: 'excel_edit',
          path: '/tmp/a.xlsx',
          outputPath: '/tmp/a.xlsx',
          changedFiles: ['/tmp/a.xlsx'],
          artifact: {
            kind: 'spreadsheet',
            sourceTool: 'ExcelAutomate',
            path: '/tmp/a.xlsx',
            metadata: {
              action: 'edit',
              operation: 'excel_edit',
            },
          },
        });
      }
    });

    it('serializes sibling agents editing the same workbook', async () => {
      let releaseFirst!: () => void;
      let markFirstEntered!: () => void;
      const firstEntered = new Promise<void>((resolve) => { markFirstEntered = resolve; });
      const firstMayFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
      executeExcelEditMock.mockImplementation(async (params: { operations: Array<{ cell: string }> }) => {
        if (params.operations[0]?.cell === 'A1') {
          markFirstEntered();
          await firstMayFinish;
        }
        return { success: true, output: 'edit done' };
      });

      try {
        const first = run(
          { action: 'edit', file_path: 'shared.xlsx', operations: [{ action: 'set_cell', cell: 'A1', value: 1 }] },
          makeCtx({ agentId: 'agent-a' }),
        );
        await firstEntered;
        const second = run(
          { action: 'edit', file_path: 'shared.xlsx', operations: [{ action: 'set_cell', cell: 'B1', value: 2 }] },
          makeCtx({ agentId: 'agent-b' }),
        );
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(executeExcelEditMock).toHaveBeenCalledTimes(1);

        releaseFirst();
        expect((await first).ok).toBe(true);
        expect((await second).ok).toBe(true);
        expect(executeExcelEditMock).toHaveBeenCalledTimes(2);
      } finally {
        releaseFirst();
      }
    });

    it('fails loudly when agent identity is unavailable', async () => {
      const result = await run(
        { action: 'edit', file_path: 'a.xlsx', operations: [{ action: 'set_cell', cell: 'A1', value: 1 }] },
        makeCtx({ agentId: undefined }),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('MISSING_AGENT_IDENTITY');
    });
  });

  describe('action: automate', () => {
    it('requires operation', async () => {
      const r = await run({ action: 'automate' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('delegates to native executeXlwingsExecute', async () => {
      xlwingsExecuteMock.mockResolvedValue({
        ok: true,
        output: 'xlwings ok',
      });
      const r = await run({
        action: 'automate',
        operation: 'check',
        file_path: 'a.xlsx',
      });
      expect(r.ok).toBe(true);
      expect(xlwingsExecuteMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('action: list_sheets', () => {
    it('requires file_path', async () => {
      const r = await run({ action: 'list_sheets' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('uses xlwings result when xlwings succeeds', async () => {
      xlwingsExecuteMock.mockResolvedValue({
        ok: true,
        output: 'sheets via xlwings',
      });
      const r = await run({ action: 'list_sheets', file_path: 'a.xlsx' });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.output).toBe('sheets via xlwings');
      // Should not fall through to executeReadXlsx
      expect(executeReadXlsxMock).not.toHaveBeenCalled();
    });

    it('falls back to read_xlsx availableSheets when xlwings fails', async () => {
      xlwingsExecuteMock.mockResolvedValue({ ok: false, error: 'no xlwings' });
      executeReadXlsxMock.mockResolvedValue({
        ok: true,
        output: 'first sheet',
        meta: { availableSheets: ['Sheet1', 'Q1', 'Q2'] },
      });
      const r = await run({ action: 'list_sheets', file_path: 'a.xlsx' });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.output).toContain('📋 工作表列表 (3)');
        expect(r.output).toContain('1. Sheet1');
        expect(r.output).toContain('2. Q1');
        expect(r.output).toContain('3. Q2');
      }
    });
  });

  describe('action: get_range', () => {
    it('requires range', async () => {
      const r = await run({ action: 'get_range', file_path: 'a.xlsx' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('delegates to xlwings read with range', async () => {
      xlwingsExecuteMock.mockResolvedValue({ ok: true, output: 'A1:B2 data' });
      const r = await run({
        action: 'get_range',
        file_path: 'a.xlsx',
        range: 'A1:B2',
      });
      expect(r.ok).toBe(true);
      const [params] = xlwingsExecuteMock.mock.calls[0];
      expect(params).toMatchObject({ operation: 'read', range: 'A1:B2' });
    });
  });

  describe('action: validate_formulas', () => {
    it('requires file_path', async () => {
      const r = await run({ action: 'validate_formulas' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
    });

    it('returns EXCEL_ERROR when python script fails', async () => {
      executePythonScriptMock.mockResolvedValue({
        success: false,
        error: 'libreoffice not found',
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/a.xlsx' });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('EXCEL_ERROR');
        expect(r.error).toBe('libreoffice not found');
      }
    });

    it('formats clean status output', async () => {
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: 5,
        total_errors: 0,
        status: 'clean',
        error_summary: [],
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/a.xlsx' });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.output).toContain('公式总数: 5');
        expect(r.output).toContain('✅ 无错误');
      }
    });

    it('formats error details when found', async () => {
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: 3,
        total_errors: 1,
        status: 'errors',
        error_summary: [
          { sheet: 'Sheet1', cell: 'B2', error_type: '#REF!', formula: '=B1+#REF!' },
        ],
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/a.xlsx' });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.output).toContain('⚠️ 发现错误');
        expect(r.output).toContain('Sheet1!B2: #REF!');
      }
    });

    it('returns recalculated formula values when recalc: true succeeds', async () => {
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: 2,
        total_errors: 0,
        status: 'clean',
        recalc_requested: true,
        recalculated: true,
        error_summary: [],
        formula_values: [
          { sheet: 'Summary', cell: 'B2', formula: '=SUMIF(Sales!B4:B15,"华东",Sales!C4:C15)', value: 169000 },
          { sheet: 'Summary', cell: 'B6', formula: '=SUM(B2:B5)', value: 400000 },
        ],
        omitted_formula_values: 0,
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/region-summary.xlsx', recalc: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.output).toContain('✅ 无错误');
      expect(r.output).toContain('Summary!B2: 169000 (=SUMIF(Sales!B4:B15,"华东",Sales!C4:C15))');
      expect(r.output).toContain('Summary!B6: 400000 (=SUM(B2:B5))');
    });

    // 真跑 zh/r14-xlsx-3：结果里只有 C3: 101500 这样的格子号，回复把华北和华南的数写反了。
    it('names the row each value belongs to, so region totals are not matched by guessing the row order', async () => {
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: 2,
        total_errors: 0,
        status: 'clean',
        recalc_requested: true,
        recalculated: true,
        error_summary: [],
        formula_values: [
          { sheet: '区域汇总', cell: 'C3', formula: '=SUMIF(C2:C13,A3,F2:F13)', value: 101500, row_label: '华北' },
          { sheet: '区域汇总', cell: 'C4', formula: '=SUM(F2:F13)', value: 129500, row_label: null },
        ],
        omitted_formula_values: 0,
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/region-summary.xlsx', recalc: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.output).toContain('区域汇总!C3: 101500 (=SUMIF(C2:C13,A3,F2:F13)) [本行: 华北]\n');
      expect(r.output).toContain('区域汇总!C4: 129500 (=SUM(F2:F13))\n');
    });

    // 真跑 en/r13-xlsx-1、en/r13-xlsx-2、en/r17-xlsx-1：公式只引用第 2–13 行，回复却说新增行会自动更新。
    it.each([
      ['fixed rows on another sheet and on the same sheet', ["=SUMIF(销售明细!$C$2:$C$13,A4,销售明细!$F$2:$F$13)", "=SUMIF('Q4 orders'!C2:C13,A4,'Q4 orders'!F2:F13)", '=SUM(B4:B6)'],
        "公式引用的行是固定的: 销售明细!C2:C13、销售明细!F2:F13、'Q4 orders'!C2:C13、'Q4 orders'!F2:F13、B4:B6。"],
      ['whole-column references and single rows', ['=SUMIF(销售明细!C:C,A4,销售明细!F:F)', '=SUM(B4:D4)', '=B4/B7'], null],
    ])('says which rows the formulas cover, so the reply does not promise that added rows are counted: %s', async (_name, formulas, expected) => {
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: formulas.length,
        total_errors: 0,
        status: 'clean',
        recalc_requested: true,
        recalculated: true,
        error_summary: [],
        formula_values: formulas.map((formula, index) => ({ sheet: '区域汇总', cell: `B${index + 4}`, formula, value: 1, row_label: null })),
        omitted_formula_values: 0,
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/region-summary.xlsx', recalc: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      if (expected === null) {
        expect(r.output).not.toContain('公式引用的行是固定的');
      } else {
        expect(r.output).toContain(expected);
        expect(r.output).toContain('在最后一行下面新增的行不会计入');
        // 真跑 en/r20-xlsx-2：回复写对了，工作表里的说明还留着“新增数据后会自动更新”。
        expect(r.output).toContain('回复和工作表里的说明都要这样写');
      }
    });

    // 真跑 zh/r19-xlsx-1：文件里只有一张柱状图，回复却多说了一张占比饼图。重算和列工作表都报出文件里实际有的图表。
    it.each([
      ['validate_formulas', true, '保存后的文件里有 1 张图表: 区域汇总!G3 柱状图。'],
      ['validate_formulas', false, '保存后的文件里没有图表，回复不要说有图表。'],
      ['list_sheets', true, '保存后的文件里有 1 张图表: 区域汇总!G3 柱状图。'],
      ['list_sheets', false, '保存后的文件里没有图表，回复不要说有图表。'],
    ])('%s states the charts that are in the saved file (chart: %s)', async (action, chart, expected) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'excel-automate-charts-'));
      try {
        const file = path.join(dir, 'region-summary.xlsx');
        writeFileSync(file, await openpyxlWorkbook({ sheetName: '区域汇总', cells: { A1: '区域' }, chart }));
        executePythonScriptMock.mockResolvedValue({
          success: true, total_formulas: 0, total_errors: 0, status: 'clean', recalc_requested: true, recalculated: true, error_summary: [], formula_values: [], omitted_formula_values: 0,
        });
        xlwingsExecuteMock.mockResolvedValue({ ok: false, error: 'no xlwings' });
        executeReadXlsxMock.mockResolvedValue({ ok: true, output: 'first sheet', meta: { availableSheets: ['区域汇总'] } });
        const r = await run({ action, file_path: file, ...(action === 'validate_formulas' ? { recalc: true } : {}) });
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.output).toContain(expected);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // 真跑 en/r21-xlsx-3：占比列有公式、标题格 E3 是空的，回复里却写着 Share。
    it('names a column whose header cell is empty', async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'excel-automate-headers-'));
      try {
        const file = path.join(dir, 'region-summary.xlsx');
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('区域汇总');
        sheet.addRows([['区域', '销售额'], ['华东', 169000, { formula: 'B2/400000' }]]);
        await workbook.xlsx.writeFile(file);
        executePythonScriptMock.mockResolvedValue({
          success: true, total_formulas: 1, total_errors: 0, status: 'clean', recalc_requested: true, recalculated: true, error_summary: [], formula_values: [], omitted_formula_values: 0,
        });
        const r = await run({ action: 'validate_formulas', file_path: file, recalc: true });
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.output).toContain('列标题空着，下面却有数: 区域汇总!C1。补上标题再重新保存。');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('bounds returned formula values and prints a clear more omitted note', async () => {
      const manyValues = Array.from({ length: 55 }, (_, i) => ({
        sheet: 'Summary',
        cell: `B${i + 2}`,
        formula: `=A${i + 2}*2`,
        value: (i + 2) * 2,
      }));
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: 65,
        total_errors: 0,
        status: 'clean',
        recalc_requested: true,
        recalculated: true,
        error_summary: [],
        formula_values: manyValues,
        omitted_formula_values: 10,
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/big.xlsx', recalc: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.output).toContain('Summary!B2: 4');
      expect(r.output).toContain('Summary!B51: 102');
      expect(r.output).not.toContain('Summary!B52:');
      expect(r.output).toContain('15 more omitted');
    });

    it('reports explicitly when recalc: true did not recalculate instead of reporting a clean result', async () => {
      executePythonScriptMock.mockResolvedValue({
        success: true,
        total_formulas: 4,
        total_errors: 0,
        status: 'not_recalculated',
        recalc_requested: true,
        recalculated: false,
        recalc_skipped_reason: 'LibreOffice (soffice) was not found; formulas were not recalculated',
        error_summary: [],
        formula_values: [
          { sheet: 'Summary', cell: 'B6', formula: '=SUM(B2:B5)', value: null },
        ],
        omitted_formula_values: 0,
      });
      const r = await run({ action: 'validate_formulas', file_path: '/tmp/a.xlsx', recalc: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.output).not.toContain('✅ 无错误');
      expect(r.output).toContain('未重算');
      expect(r.output).toContain('LibreOffice (soffice) was not found');
      expect(r.output).toContain('(not calculated yet)');
    });
  });

  describe('progress events', () => {
    it('emits starting + completing for happy path', async () => {
      executeReadXlsxMock.mockResolvedValue({ ok: true, output: 'x' });
      const events: Array<{ stage: string; percent?: number; detail?: string }> = [];
      await run(
        { action: 'read', file_path: 'a.xlsx' },
        makeCtx(),
        allowAll,
        (p) => events.push(p),
      );
      const stages = events.map((e) => e.stage);
      expect(stages[0]).toBe('starting');
      expect(stages[stages.length - 1]).toBe('completing');
    });
  });

  // 2026-09-18 夜跑回归：excelAutomate 的 sheet 参数同样是 union type（旧 schema
  // 用 as unknown as string 强转绕过类型）。真实生产 schema 过 validateToolArgs。
  describe('inputSchema validation (regression for the 2026-09-18 night run)', () => {
    it('sheet 传工作表名（string）通过校验', () => {
      const result = validateToolArgs('ExcelAutomate', excelAutomateSchema.inputSchema, {
        action: 'read',
        file_path: '/abs/data.xlsx',
        sheet: '说明',
      });
      expect(result.ok).toBe(true);
    });

    it('sheet 传工作表索引（number）通过校验', () => {
      const result = validateToolArgs('ExcelAutomate', excelAutomateSchema.inputSchema, {
        action: 'read',
        file_path: '/abs/data.xlsx',
        sheet: 2,
      });
      expect(result.ok).toBe(true);
    });

    // ai-review #1952 R1：handler 读的每个 args 键都要在 schema 里，否则 additionalProperties:false 会把合法调用拒掉。
    it('validate_formulas 带 recalc:true（handler 读、文档列出的参数）通过校验', () => {
      const result = validateToolArgs('ExcelAutomate', excelAutomateSchema.inputSchema, {
        action: 'validate_formulas',
        file_path: '/abs/data.xlsx',
        recalc: true,
      });
      expect(result).toEqual({ ok: true });
    });

    it('未识别参数名被拒，不再静默放行', () => {
      const result = validateToolArgs('ExcelAutomate', excelAutomateSchema.inputSchema, {
        action: 'read',
        file_path: '/abs/data.xlsx',
        sheets: ['说明'],
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.message).toContain('未识别的参数 `sheets`');
    });
  });
});


describe('Excel resolver parity at the actual handler boundary', () => {
  it.each(['edit', 'generate'])('%s forwards exactly the classified destination', async (action) => {
    const { resolveExcelWriteTargets } = await import('../../../../../src/host/tools/modules/excel/resolveExcelWriteTargets');
    const { classifyPermission, getPermissionClassifier } = await import('../../../../../src/host/tools/permissionClassifier');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'excel-handler-parity-'));
    fs.mkdirSync(path.join(root, 'workspace'));
    fs.mkdirSync(path.join(root, 'outside'));
    fs.symlinkSync(path.join(root, 'outside'), path.join(root, 'workspace', 'escape'), 'dir');
    const cwd = path.join(root, 'workspace');
    const key = action === 'edit' ? 'file_path' : 'output_path';
    try {
      for (const raw of ['summary.xlsx', '~/Desktop/parity.xlsx', path.join(root, 'outside', 'a.xlsx'), '../outside/a.xlsx', 'escape/a.xlsx', '.npmrc', undefined]) {
        if (action === 'edit' && raw === undefined) continue;
        const args = { action, [key]: raw, title: 'Summary', data: '[{"Amount":10}]', operations: [{ action: 'set_cell', cell: 'A1', value: 10 }] };
        getPermissionClassifier().clearCache();
        const classified = await classifyPermission('ExcelAutomate', args, { workingDirectory: cwd, workspaceRoot: cwd, permissionLevel: 'write' });
        const [target] = resolveExcelWriteTargets(args, cwd);
        executeExcelEditMock.mockResolvedValue({ success: false, error: 'parity boundary captured' });
        excelGenerateExecuteMock.mockResolvedValue({ ok: false, error: 'parity boundary captured' });
        await run(args, makeCtx({ workingDir: cwd }));
        const forwarded = action === 'edit' ? executeExcelEditMock.mock.lastCall?.[0].file_path : excelGenerateExecuteMock.mock.lastCall?.[0].output_path;
        expect(forwarded).toBe(target);
        if (classified.decision === 'ask') {
          // ~/Desktop may not exist (CI runner): canonicalize the nearest existing ancestor.
          let existing = path.dirname(target);
          while (!fs.existsSync(existing)) existing = path.dirname(existing);
          const canonical = path.join(fs.realpathSync(existing), path.relative(existing, target));
          expect(classified.hostReason?.metadata?.path).toBe(canonical);
        } else {
          expect(raw === 'summary.xlsx' || raw === undefined).toBe(true);
        }
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
