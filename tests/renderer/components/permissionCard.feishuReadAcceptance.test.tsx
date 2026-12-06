// @vitest-environment jsdom
// ============================================================================
// N-PERM-CONNECTOR-RW-FU1 — 飞书只读授权链的渲染端验收（与 host 侧
// feishuReadGrantAcceptance.test.ts 配对，owner decision A 2026-11-29）
//
//   ① attended 会话的读卡：标题问句来自 connectorRead（zh「允许读取 飞书？」），
//      自动化标题由来源行承载（zh「由定时任务「…」启动」，生产定时任务会话 origin
//      带 kind='cron'，「用途：」行被同值标题顶掉），24h 选项描述来自
//      connectorReadScope（zh「飞书的所有只读工具」）。
//   ③ PermissionGrantList 渲染 listGrants 行：连接器名「飞书」+ 只读词 + 剩余 N 小时。
//   ④ 卡面与授权行都绝不出现 connectorWrite / connectorWriteScope 文案
//      （zh「允许写入」「仅这个写入操作」）。
//
// PermissionCard 的 request 与 host 测试发出的 permission_request 同形；
// PermissionGrantList 的行与 host grantLedger.listGrants() 同形。
// ============================================================================
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PermissionGrantEntry, PermissionRequest } from '../../../src/shared/contract';
import { TOOL_GRANT_TIERS } from '../../../src/shared/constants/timeouts';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const state = vi.hoisted(() => ({ request: null as PermissionRequest | null, language: 'zh' as 'zh' | 'en' }));
const invoke = vi.hoisted(() => vi.fn());
const invokeDomain = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: state.language === 'zh' ? zh : en, language: state.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: state.request, pendingPermissionSessionId: 'session-feishu-read',
    setPendingPermissionRequest: vi.fn(), recordPermissionDecision: vi.fn(),
    language: state.language, setLanguage: vi.fn(), cloudUIStrings: undefined,
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) => selector({ currentSessionId: 'session-feishu-read' }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { isAvailable: () => true, invoke, invokeDomain } }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

import PermissionGrantList from '../../../src/renderer/components/features/settings/tabs/PermissionGrantList';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { usePermissionStore } from '../../../src/renderer/stores/permissionStore';
import { releaseApprovalResponse } from '../../../src/renderer/utils/approvalResponseGuard';

const originalSaveMemory = usePermissionStore.getState().saveMemory;
const saveMemory = vi.fn(originalSaveMemory);
const AUTOMATION_TITLE = 'weekly schedule digest';

/** 与 host feishuReadGrantAcceptance.test.ts ① 发出的 permission_request 同形。 */
const feishuReadRequest: PermissionRequest = {
  id: 'perm-feishu-read-ask',
  sessionId: 'session-feishu-read',
  runId: 'weekly-run',
  tool: 'mcp__lark__calendar_v4_calendarEvent_list',
  type: 'mcp',
  timestamp: 1,
  details: {
    connectorAccess: { connectorId: 'lark', connectorName: '飞书', access: 'read' },
    purpose: AUTOMATION_TITLE,
    // 生产形态：会话 origin.kind='cron' 时 withUserRequestQuote 置这两个字段，
    // 卡面改显示「由定时任务「…」启动」，「用途：」行被同值标题顶掉不渲染。
    startedByAutomation: true,
    scheduledTaskName: AUTOMATION_TITLE,
  },
};

/** 与 host grantLedger.listGrants() ③ 的行同形。 */
const feishuGrantRow: PermissionGrantEntry = {
  id: 'tool-24h:connector-read%3Alark',
  kind: 'tool-timed',
  label: '飞书',
  connectorAccess: 'read',
  source: '24h',
  grantedAt: Date.now(),
  expiresAt: Date.now() + TOOL_GRANT_TIERS.TIER_24H_MS,
};

function expandCardDetails(): void {
  const expander = screen.queryByRole('button', { name: /更多选项与详情|More options & details/ });
  if (expander) fireEvent.click(expander);
}

describe('PermissionCard Feishu read acceptance (N-PERM-CONNECTOR-RW-FU1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockResolvedValue({ success: true });
    state.language = 'zh';
    state.request = feishuReadRequest;
    usePermissionStore.setState({ memory: { session: new Map(), persistent: {} }, saveMemory });
  });
  afterEach(() => {
    cleanup();
    releaseApprovalResponse(feishuReadRequest.id);
    usePermissionStore.setState({ memory: { session: new Map(), persistent: {} }, saveMemory: originalSaveMemory });
    localStorage.clear();
  });

  it('① zh read card: connectorRead question, automation-title origin row, connectorReadScope on the 24h option', () => {
    render(<PermissionCard />);
    expandCardDetails();
    expect(screen.getByText('连接外部服务')).toBeTruthy();
    expect(screen.getByText('允许读取 飞书？')).toBeTruthy();
    // 生产定时任务来源会话的卡：自动化标题由来源行承载（由定时任务「…」启动）；
    // 「用途：」行因 purpose === scheduledTaskName 被藏（PermissionCard.tsx:719-725）。
    expect(screen.getByTestId('scheduled-task-origin').textContent).toBe(`由定时任务「${AUTOMATION_TITLE}」启动`);
    expect(screen.queryByTestId('connector-purpose')).toBeNull();
    expect(screen.getByText(/飞书的所有只读工具 · 24 小时内同类操作不再询问/)).toBeTruthy();
    // ④ the read card never shows write wording
    expect(screen.queryByText(/允许写入/)).toBeNull();
    expect(screen.queryByText(/仅这个写入操作/)).toBeNull();
  });

  it('③ zh grant row: connector name, read-only word, remaining hours', async () => {
    invokeDomain.mockResolvedValue([feishuGrantRow]);
    render(<PermissionGrantList />);
    const row = await screen.findByTestId('permission-grant-row');
    expect(row.textContent).toContain('飞书');
    expect(row.textContent).toContain('只读');
    expect(row.textContent).toContain('24 小时内');
    expect(row.textContent).toMatch(/剩余 \d+ 小时/);
    expect(row.textContent).not.toContain('仅这个写入操作');
    expect(invokeDomain).toHaveBeenCalledWith('domain:settings', 'listPermissionGrants');
  });

  it('④ answering allow_24h on the read card sends exactly allow_24h', async () => {
    render(<PermissionCard />);
    expandCardDetails();
    fireEvent.click(screen.getByRole('button', { name: /24 小时内允许/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(
      IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, feishuReadRequest.id, 'allow_24h', feishuReadRequest.sessionId,
    ));
  });
});
