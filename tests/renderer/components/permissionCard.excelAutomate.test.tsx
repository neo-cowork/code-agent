// @vitest-environment jsdom
// ============================================================================
// ExcelAutomate 审批卡：按操作说清楚对哪个工作簿做什么；通用逐参数预览里的内部动作名
// （「操作: automate」「详情: run_macro」）和工具名不上卡。
// 请求形状照 web 构建真跑里的 permission_request（N-FIX-EXCEL-READ-APPROVAL-PER-CALL-REDESIGN-FU1 att6）。
// ============================================================================
import React from 'react';
import { cleanup, render as mount } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';

const storeState = vi.hoisted(() => ({
  request: null as ContractPermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
  workingDirectory: '/Users/someone/work' as string | undefined,
  hostHomeDir: '/Users/someone' as string | undefined,
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({
      t: storeState.language === 'en' ? en : zh,
      language: storeState.language,
    }),
  };
});

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: storeState.request,
    pendingPermissionSessionId: null,
    setPendingPermissionRequest: vi.fn(),
    workingDirectory: storeState.workingDirectory,
    hostHomeDir: storeState.hostHomeDir,
  }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (
    selector: (s: {
      currentSessionId: string | null;
      sessions: Array<{ id: string; workingDirectory?: string | null }>;
    }) => unknown,
  ) =>
    selector({
      currentSessionId: 'sess-excel-1',
      sessions: [{ id: 'sess-excel-1', workingDirectory: storeState.workingDirectory ?? null }],
    }),
}));

vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));

const { PermissionCard } = await import('../../../src/renderer/components/PermissionDialog/PermissionCard');

const WORKBOOK = '/Users/someone/work/budget.xlsm';

function excelRequest(details: Record<string, unknown>): ContractPermissionRequest {
  const diffLines = [`文件: ./${String(details.file_path ?? details.output_path ?? '').split('/').pop()}`, `操作: ${String(details.action)}`];
  if (details.operation) diffLines.push(`详情: ${String(details.operation)}`);
  return {
    id: 'perm-excel-1',
    tool: 'ExcelAutomate',
    type: 'file_write',
    forceConfirm: true,
    timestamp: 1,
    details: {
      ...details,
      targetKind: 'regular',
      grantEligible: false,
      preview: { type: 'generic', summary: '执行工具 ExcelAutomate', diff: diffLines.join('\n') },
      userRequest: { text: 'Please run the RefreshTotals macro in budget.xlsm so the totals are recalculated.', truncated: false },
    } as never,
  };
}

function excelReadRequest(
  details: Record<string, unknown>,
  boundaryId: 'file.project_read' | 'file.external_read' = 'file.project_read',
): ContractPermissionRequest {
  const diffLines = [`action: ${String(details.action)}`];
  if (details.file_path) diffLines.push(`file_path: ${String(details.file_path)}`);
  if (details.format) diffLines.push(`format: ${String(details.format)}`);
  if (details.range) diffLines.push(`range: ${String(details.range)}`);
  return {
    id: 'perm-excel-read-1',
    sessionId: 'sess-excel-1',
    tool: 'ExcelAutomate',
    type: 'file_read',
    forceConfirm: true,
    timestamp: 1,
    boundary: {
      id: boundaryId,
      reason: '读取文件内容用于完成当前任务。',
    },
    details: {
      ...details,
      targetKind: 'regular',
      grantEligible: false,
      preview: { type: 'generic', summary: '执行工具 ExcelAutomate', diff: diffLines.join('\n') },
      userRequest: { text: 'Explain what 13-装修工程合同.xlsx is about', truncated: false },
    } as never,
  };
}

function renderExpanded(language: 'zh' | 'en', request: ContractPermissionRequest): string {
  cleanup();
  storeState.language = language;
  storeState.request = request;
  const { container } = mount(React.createElement(PermissionCard));
  return container.textContent ?? '';
}

const RUN_MACRO = { action: 'automate', operation: 'run_macro', macro_name: 'RefreshTotals', file_path: WORKBOOK };

describe('ExcelAutomate 审批卡', () => {
  it('跑宏（zh）：标题、问句、后果都说人话，不露内部名', () => {
    const out = renderExpanded('zh', excelRequest(RUN_MACRO));
    expect(out).toContain('运行宏');
    expect(out).toContain('允许在 budget.xlsm 里运行宏 RefreshTotals？');
    expect(out).toContain('宏会在这台电脑的 Excel 里运行，可能改动这个工作簿。');
    expect(out).toContain('budget.xlsm');
    for (const raw of ['automate', 'run_macro', 'ExcelAutomate', '允许进行以下操作', '操作:', '详情:']) expect(out).not.toContain(raw);
  });

  it('跑宏（en）', () => {
    const out = renderExpanded('en', excelRequest(RUN_MACRO));
    expect(out).toContain('Run a macro');
    expect(out).toContain('Run macro RefreshTotals in budget.xlsm?');
    expect(out).toContain('The macro runs in Excel on this computer and can change this workbook.');
    for (const raw of ['automate', 'run_macro', 'ExcelAutomate', 'Allow the following operation']) expect(out).not.toContain(raw);
  });

  it.each([
    ['check', { action: 'automate', operation: 'check' }, '允许检查这台电脑上的 Excel 能不能用？', 'Check whether Excel works on this computer?'],
    ['write', { action: 'automate', operation: 'write', file_path: WORKBOOK }, '允许通过 Excel 写入 budget.xlsm？', 'Write to budget.xlsm through Excel?'],
    ['create_chart', { action: 'automate', operation: 'create_chart', file_path: WORKBOOK }, '允许通过 Excel 在 budget.xlsm 里插入图表？', 'Insert a chart into budget.xlsm through Excel?'],
    ['get_active', { action: 'automate', operation: 'get_active' }, '允许通过 Excel 读取当前打开的工作簿？', 'Read the open workbook through Excel?'],
    ['run_macro without a macro name', { action: 'automate', operation: 'run_macro', file_path: WORKBOOK }, '允许在 budget.xlsm 里运行宏？', 'Run a macro in budget.xlsm?'],
    ['edit outside the workspace', { action: 'edit', file_path: '/Users/someone/Desktop/sales.xlsx' }, '允许修改 sales.xlsx？', 'Edit sales.xlsx?'],
    ['generate', { action: 'generate', output_path: '/Users/someone/Desktop/summary.xlsx', file_path: '/Users/someone/work/source.xlsx' }, '允许生成 summary.xlsx？', 'Create summary.xlsx?'],
    ['unknown action', { action: 'frobnicate', file_path: WORKBOOK }, '允许操作 Excel 里的 budget.xlsm？', 'Use Excel on budget.xlsm?'],
  ] as const)('%s：问句写明操作与工作簿，不露参数原名', (_label, details, zhQuestion, enQuestion) => {
    const zhOut = renderExpanded('zh', excelRequest(details));
    const enOut = renderExpanded('en', excelRequest(details));
    expect(zhOut).toContain(zhQuestion);
    expect(enOut).toContain(enQuestion);
    for (const out of [zhOut, enOut]) {
      for (const raw of ['ExcelAutomate', 'automate', '操作:', '详情:', 'Action:', 'Details:']) expect(out).not.toContain(raw);
      if ('operation' in details) expect(out).not.toContain(details.operation);
    }
  });

  const CONTRACT_IN_WORKSPACE = '/Users/someone/work/contracts/13-装修工程合同.xlsx';
  const CONTRACT_EXTERNAL = '/Users/someone/Desktop/13-装修工程合同.xlsx';

  it.each([
    ['read', { action: 'read', file_path: CONTRACT_IN_WORKSPACE, format: 'table' }],
    ['list_sheets', { action: 'list_sheets', file_path: CONTRACT_IN_WORKSPACE }],
    ['get_range', { action: 'get_range', file_path: CONTRACT_IN_WORKSPACE, range: 'A1:D10' }],
    ['validate_formulas', { action: 'validate_formulas', file_path: CONTRACT_IN_WORKSPACE }],
  ] as const)('skill 边界升档的只读动作 %s（工作区内）：zh/en 说人话，按工作区相对路径显示，不露原始参数', (_action, details) => {
    const req = excelReadRequest(details, 'file.project_read');
    const zhOut = renderExpanded('zh', req);
    expect(zhOut).toContain('读取工作簿');
    expect(zhOut).toContain('允许 Neo 读取 13-装修工程合同.xlsx 吗？');
    expect(zhOut).toContain('文件');
    expect(zhOut).toContain('./contracts/13-装修工程合同.xlsx');
    expect(zhOut).not.toContain('工作区外');
    expect(zhOut).not.toContain('会改动这个工作簿');
    expect(zhOut).not.toContain('允许进行以下操作');
    expect(zhOut).not.toContain('read');

    const enOut = renderExpanded('en', req);
    expect(enOut).toContain('Read a workbook');
    expect(enOut).toContain('Let Neo read 13-装修工程合同.xlsx?');
    expect(enOut).toContain('File');
    expect(enOut).toContain('./contracts/13-装修工程合同.xlsx');
    expect(enOut).not.toContain('Outside workspace');
    expect(enOut).not.toContain('This changes the workbook');
    expect(enOut).not.toContain('Allow the following operation');

    for (const out of [zhOut, enOut]) {
      for (const raw of [
        'list_sheets',
        'get_range',
        'validate_formulas',
        'ExcelAutomate',
        'format',
        '操作:',
        'Action:',
        '详情:',
        'Details:',
        'action:',
        '/Users/someone/work/',
      ]) {
        expect(out).not.toContain(raw);
      }
    }
  });

  it('skill 边界升档的只读动作（工作区外）：展示 ~/ 路径与工作区外提示', () => {
    const req = excelReadRequest(
      { action: 'list_sheets', file_path: CONTRACT_EXTERNAL, format: 'csv' },
      'file.external_read',
    );
    const zhOut = renderExpanded('zh', req);
    expect(zhOut).toContain('读取工作簿');
    expect(zhOut).toContain('允许 Neo 读取 13-装修工程合同.xlsx 吗？');
    expect(zhOut).toContain('~/Desktop/13-装修工程合同.xlsx');
    expect(zhOut).toContain('工作区外');

    const enOut = renderExpanded('en', req);
    expect(enOut).toContain('Read a workbook');
    expect(enOut).toContain('Let Neo read 13-装修工程合同.xlsx?');
    expect(enOut).toContain('~/Desktop/13-装修工程合同.xlsx');
    expect(enOut).toContain('Outside workspace');

    for (const out of [zhOut, enOut]) {
      for (const raw of ['list_sheets', 'ExcelAutomate', 'format', '操作:', 'Action:', '详情:', 'Details:']) {
        expect(out).not.toContain(raw);
      }
    }
  });

  it('explain 读取工作区外的当前附件时，展开审批卡仍以工作簿名询问，不露原始动作', () => {
    const req = excelReadRequest(
      { action: 'list_sheets', file_path: CONTRACT_EXTERNAL },
      'file.external_read',
    );
    const zhOut = renderExpanded('zh', req);
    const enOut = renderExpanded('en', req);
    expect(zhOut).toContain('允许 Neo 读取 13-装修工程合同.xlsx 吗？');
    expect(enOut).toContain('Let Neo read 13-装修工程合同.xlsx?');
    for (const out of [zhOut, enOut]) {
      for (const raw of ['ExcelAutomate', 'automate', 'list_sheets', '操作:', '详情:', 'Action:', 'Details:', 'action:', 'file_path:']) {
        expect(out).not.toContain(raw);
      }
    }
  });

  it('只读动作缺少路径时：中文紧贴回退词，英文使用 the open workbook', () => {
    const req = excelReadRequest({ action: 'read' }, 'file.project_read');
    const zhOut = renderExpanded('zh', req);
    expect(zhOut).toContain('读取工作簿');
    expect(zhOut).toContain('允许 Neo 读取当前打开的工作簿吗？');

    const enOut = renderExpanded('en', req);
    expect(enOut).toContain('Read a workbook');
    expect(enOut).toContain('Let Neo read the open workbook?');
  });
});

describe('Numbers approvals', () => {
  it.each([
    ['list_documents', '列出', 'List open'],
    ['read', '读取 B2', 'Read B2'],
    ['write', '写入 B2', 'Write to B2'],
    ['set_formula', '在 B2 设置公式', 'Set a formula in B2'],
    ['insert_rows', '第 12 行下方插入 3 行', 'Insert rows below row 12 (count: 3)'],
    ['insert_columns', '第 12 列右侧插入 3 列', 'Insert columns after column 12 (count: 3)'],
    ['delete_rows', '第 12 行开始删除 3 行', 'Delete rows starting at row 12 (count: 3)'],
    ['delete_columns', '第 12 列开始删除 3 列', 'Delete columns starting at column 12 (count: 3)'],
  ])('names the app, operation and target for %s', (operation, zh, en) => {
    const request = excelRequest({
      action: 'automate', app: 'numbers', operation, document: 'Family', sheet: 'December',
      table: 'Expenses', index: 12, count: 3, range: 'B2',
    });
    for (const language of ['zh', 'en'] as const) {
      const out = renderExpanded(language, request);
      expect(out).toContain('Numbers');
      expect(out).toContain(language === 'zh' ? zh : en);
      expect(out).not.toMatch(/Excel|automate|delete_|insert_/);
      if (operation !== 'list_documents') {
        expect(out).toContain(language === 'zh' ? 'Numbers 文稿「Family」' : 'Numbers document “Family”');
        for (const target of ['Family', 'December', 'Expenses']) expect(out).toContain(target);
      }
    }
  });

  it('shows the default count and indicates omitted names must be unique', () => {
    const out = renderExpanded('en', excelRequest({
      action: 'automate', app: 'numbers', operation: 'delete_rows', index: 2,
    }));
    expect(out).toContain('row 2 (count: 1)');
    expect(out.match(/only if unique/g)).toHaveLength(3);
  });
});
