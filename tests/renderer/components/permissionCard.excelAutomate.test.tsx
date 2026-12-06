// @vitest-environment jsdom
// ============================================================================
// ExcelAutomate 审批卡：按操作说清楚对哪个工作簿做什么；通用逐参数预览里的内部动作名
// （「操作: automate」「详情: run_macro」）和工具名不上卡。
// 请求形状照 web 构建真跑里的 permission_request（N-FIX-EXCEL-READ-APPROVAL-PER-CALL-REDESIGN-FU1 att6）。
// ============================================================================
import React from 'react';
import { cleanup, fireEvent, render as mount, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';

const storeState = vi.hoisted(() => ({
  request: null as ContractPermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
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
  }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (s: { currentSessionId: string | null }) => unknown) =>
    selector({ currentSessionId: null }),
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

function renderExpanded(language: 'zh' | 'en', request: ContractPermissionRequest): string {
  cleanup();
  storeState.language = language;
  storeState.request = request;
  const { container } = mount(React.createElement(PermissionCard));
  fireEvent.click(screen.getByRole('button', { name: /更多选项与详情|More options & details/ }));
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
});
