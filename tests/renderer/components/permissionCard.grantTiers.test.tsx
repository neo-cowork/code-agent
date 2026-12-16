// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PermissionRequest } from '../../../src/shared/contract';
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
    pendingPermissionRequest: state.request, pendingPermissionSessionId: 'session-current',
    setPendingPermissionRequest: vi.fn(), recordPermissionDecision: vi.fn(),
    language: state.language, setLanguage: vi.fn(), cloudUIStrings: undefined,
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) => selector({ currentSessionId: 'session-current' }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { isAvailable: () => true, invoke, invokeDomain } }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

import PermissionGrantList from '../../../src/renderer/components/features/settings/tabs/PermissionGrantList';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { usePermissionStore } from '../../../src/renderer/stores/permissionStore';
import { releaseApprovalResponse } from '../../../src/renderer/utils/approvalResponseGuard';

const originalSaveMemory = usePermissionStore.getState().saveMemory;
const saveMemory = vi.fn(originalSaveMemory);
const request: PermissionRequest = {
  id: 'permission-tier', sessionId: 'session-current', tool: 'Write', type: 'file_write',
  details: { path: '/tmp/weekly-report/summary.md' }, timestamp: 1,
};

describe('PermissionCard grant tiers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockResolvedValue({ success: true });
    state.language = 'zh';
    state.request = request;
    usePermissionStore.setState({ memory: { session: new Map(), persistent: {} }, saveMemory });
  });
  afterEach(() => {
    cleanup();
    releaseApprovalResponse(request.id);
    usePermissionStore.setState({ memory: { session: new Map(), persistent: {} }, saveMemory: originalSaveMemory });
    localStorage.clear();
  });

  it.each([
    ['command', { tool: 'Bash', type: 'command', details: { command: 'pip install pandas', alwaysAllow: true, folderGrant: '/tmp/周报' } }, '以后在「周报」里联网下载不再问。删除文件、往外发送仍会问。'],
    ['save', { details: { path: '/tmp/周报/a.md', alwaysAllow: true, folderGrant: '/tmp/周报' } }, '以后存到「周报」不再问。'],
  ] as const)('a folder approval says which folder it covers (%s)', (_name, overrides, text) => {
    state.request = { ...request, ...overrides } as unknown as PermissionRequest;
    render(<PermissionCard />);
    expect(screen.getByText(text, { exact: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: '始终允许' })).toBeTruthy();
  });

  it.each([
    ['remembered', { details: { alwaysAllow: true } }, '始终允许', 'allow_standing'],
    ['remembered app control', { tool: 'computer_use', type: 'command', details: { alwaysAllow: true, targetApp: { name: '备忘录' } } }, '始终允许', 'allow_standing'],
    ['not rememberable', {}, '允许', 'allow'],
    ['forced confirm with a forged flag', { type: 'dangerous_command', dangerLevel: 'danger', details: { command: 'rm -rf x', alwaysAllow: true } }, '允许', 'allow'],
  ] as const)('two buttons only; the allow label says what is remembered (%s)', async (_name, overrides, label, wire) => {
    for (const act of [
      () => fireEvent.click(screen.getByRole('button', { name: label })),
      () => fireEvent.keyDown(window, { key: 'y' }),
    ]) {
      invoke.mockClear();
      state.request = { ...request, ...overrides } as unknown as PermissionRequest;
      render(<PermissionCard />);
      expect(screen.getByRole('button', { name: '不允许' })).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /允许/ })).toHaveLength(2);
      expect(screen.queryByRole('button', { name: /本次任务|24 小时|更多选项/ })).toBeNull();
      act();
      await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, request.id, wire, request.sessionId));
      expect(saveMemory).not.toHaveBeenCalled();
      cleanup();
      releaseApprovalResponse(request.id);
    }
  });

  it.each([
    ['zh', '对象：'],
    ['en', 'Target: '],
  ] as const)('shows the exact terminal command on the %s grant row', async (language, targetLabel) => {
    const command = "echo '$& : 你好 🌿'";
    state.language = language;
    state.request = { ...request, tool: 'terminal_write', type: 'command', details: {
      commandGrantTarget: command, preview: { type: 'command', summary: command },
    } };
    invokeDomain.mockResolvedValue([{
      id: 'terminal-grant', kind: 'tool-timed', label: 'terminal_write', source: '24h',
      detail: command, grantedAt: Date.now(), expiresAt: Date.now() + 86_400_000,
    }]);
    render(<PermissionGrantList />);
    const row = await screen.findByTestId('permission-grant-row');
    expect(row.textContent).toContain(targetLabel + command);
  });

  it.each([
    ['zh', 'run', '本次任务', '限时放行'],
    ['zh', '24h', '24 小时内', '限时放行'],
    ['en', 'run', 'This task', 'Temporary allow'],
    ['en', '24h', '24 hours', 'Temporary allow'],
  ] as const)('grant row names its scope and prefix (%s, %s)', async (language, source, scope, prefix) => {
    state.language = language;
    invokeDomain.mockResolvedValue([{
      id: `grant-${source}`, kind: 'tool-timed', label: 'Write', source,
      grantedAt: Date.now(), expiresAt: source === 'run' ? null : Date.now() + 86_400_000,
    }]);
    render(<PermissionGrantList />);
    const row = await screen.findByTestId('permission-grant-row');
    const metadata = row.querySelector('.text-zinc-500')?.textContent;
    expect(metadata).toBeTruthy();
    expect(metadata).toContain(scope);
    expect(metadata).toMatch(new RegExp(`^${source === 'run' ? scope : `${prefix} · ${scope}`} · `));
    if (source === 'run') {
      expect(row.textContent).not.toMatch(/限时放行|Temporary allow|Time-boxed allow/);
    } else {
      expect(row.textContent).toContain(prefix);
    }
    expect(invokeDomain).toHaveBeenCalledWith('domain:settings', 'listPermissionGrants');
  });

  it.each([
    ['plain write', {}],
    ['forceConfirm', { forceConfirm: true }],
    ['danger', { type: 'dangerous_command', dangerLevel: 'danger' }],
    ['editable', { tool: 'mail_send', details: { to: ['team@example.test'], subject: 'Weekly report', body: 'Ready for review' } }],
    ['sandbox-escalation', { details: { action: 'sandbox_escalate_once', deniedPath: '/tmp/report.md' } }],
  ] as const)('the removed s/a shortcuts do nothing for %s', (_name, overrides) => {
    state.request = { ...request, ...overrides } as PermissionRequest;
    render(<PermissionCard />);
    expect(screen.queryByRole('button', { name: /本次任务内允许|24 小时内允许/ })).toBeNull();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.keyDown(window, { key: 'a' });
    expect(invoke).not.toHaveBeenCalled();
    expect(saveMemory).not.toHaveBeenCalled();
  });

  it.each(['session', 'always'] as const)('a seeded legacy %s memory still auto-approves, once only', async (level) => {
    if (level === 'session') {
      usePermissionStore.setState({ memory: { session: new Map([['file_write:/tmp/weekly-report', 'allow']]), persistent: {} } });
    } else {
      localStorage.setItem('permission-memory', JSON.stringify({ state: { memory: { persistent: { 'file_write:/tmp/weekly-report': 'allow' } } }, version: 0 }));
      await usePermissionStore.persist.rehydrate();
    }
    render(<PermissionCard />);
    await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, request.id, 'allow', request.sessionId));
  });

  it.each([
    ['zh', 'read', '允许读取 飞书？', '用途：每周日程汇总'],
    ['zh', 'write', '允许写入 飞书？', '用途：每周日程汇总'],
    ['en', 'read', 'Allow reading Feishu?', 'Purpose: 每周日程汇总'],
    ['en', 'write', 'Allow writing to Feishu?', 'Purpose: 每周日程汇总'],
  ] as const)('connector card names access and host purpose (%s/%s)', (language, access, title, purpose) => {
    state.language = language;
    state.request = { ...request, type: 'mcp', tool: 'mcp__lark__calendar_v4_calendar_primary', details: {
      connectorAccess: { connectorId: 'lark', connectorName: '飞书', access }, purpose: '每周日程汇总',
      preview: { type: 'generic', summary: '执行工具 mcp__lark__calendar_v4_calendar_primary' },
    } };
    render(<PermissionCard />);
    expect(screen.getAllByText(title)).toHaveLength(1);
    expect(screen.getByText(language === 'zh' ? '连接外部服务' : 'Connect to an external service')).toBeTruthy();
    expect(screen.getByTestId('connector-purpose').textContent).toBe(purpose);
    expect(screen.queryByText('执行工具 mcp__lark__calendar_v4_calendar_primary')).toBeNull();
  });

  it('omits unknown purpose and ignores legacy renderer allow memory for classified connector cards', () => {
    state.request = { ...request, type: 'mcp', tool: 'mcp__lark__calendar_v4_calendar_primary', details: {
      server: 'lark', toolName: 'calendar_v4_calendar_primary',
      connectorAccess: { connectorId: 'lark', connectorName: '飞书', access: 'read' },
    } };
    usePermissionStore.setState({ memory: { session: new Map([['mcp:lark/calendar_v4_calendar_primary', 'allow']]), persistent: {} } });
    render(<PermissionCard />);
    expect(screen.queryByTestId('connector-purpose')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

});
