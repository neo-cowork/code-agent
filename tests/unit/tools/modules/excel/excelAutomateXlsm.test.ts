// ============================================================================
// 带宏的工作簿（.xlsm）走 ExcelAutomate 的读动作：和 .xlsx 同一个读取器，宏不读也不执行。
// 读失败会把模型推去 Bash 探环境，用户先看到一张命令卡（N-FIX-EXCEL-READ-APPROVAL-PER-CALL-REDESIGN-FU1 att3）。
// ============================================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';

vi.mock('../../../../../src/host/tools/dataFingerprint', () => ({
  dataFingerprintStore: { record: vi.fn() },
}));

import { executeExcelAutomate } from '../../../../../src/host/tools/modules/excel/excelAutomate';

const workDirs: string[] = [];
const allowAll: CanUseToolFn = async () => ({ allow: true });

function logger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

afterEach(async () => {
  await Promise.all(workDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('ExcelAutomate read on a macro-enabled workbook', () => {
  it('reads budget.xlsm like an .xlsx', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'neo-excel-xlsm-'));
    workDirs.push(workDir);
    const workbookPath = path.join(workDir, 'budget.xlsm');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Totals').addRows([
      ['Item', 'Value'],
      ['Annual Total', 0],
    ]);
    await workbook.xlsx.writeFile(workbookPath);
    const ctx: ToolContext = {
      sessionId: 'session-1',
      workingDir: workDir,
      abortSignal: new AbortController().signal,
      logger: logger(),
      emit: vi.fn(),
    };

    const result = await executeExcelAutomate({ action: 'read', file_path: 'budget.xlsm' }, ctx, allowAll);

    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.ok && result.output).toContain('Annual Total');
  });
});
