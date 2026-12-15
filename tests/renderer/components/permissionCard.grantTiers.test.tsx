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

  const read = { tool: 'Read', type: 'file_read', details: { path: '/tmp/weekly-report/summary.md' } };
  it.each([
    ['file read', read, 'allow_run'],
    ['web search', { tool: 'WebSearch', type: 'network', details: { query: 'weather' } }, 'allow_run'],
    ['calendar read', { tool: 'calendar', type: 'network', details: { action: 'list_events' } }, 'allow_run'],
    ['connector read', { tool: 'mcp__lark__list', type: 'mcp', details: { connectorAccess: { connectorId: 'lark', connectorName: '飞书', access: 'read' } } }, 'allow_run'],
    ['connector write', { tool: 'mcp__lark__send', type: 'mcp', details: { connectorAccess: { connectorId: 'lark', connectorName: '飞书', access: 'write' } } }, 'allow'],
    ['file write', {}, 'allow'],
    ['command', { tool: 'Bash', type: 'command', details: { command: 'npm install lodash' } }, 'allow'],
    ['single-file delete', { tool: 'Bash', type: 'command', details: { command: 'rm a.txt' } }, 'allow'],
    ['raw web request', { tool: 'WebFetch', type: 'network', details: { url: 'https://example.com', method: 'POST' } }, 'allow'],
    ['calendar delete', { tool: 'calendar_delete_event', type: 'network', details: {} }, 'allow'],
    ['unknown tool', { tool: 'mystery_tool', type: 'command', details: {} }, 'allow'],
    ['forced confirm read', { ...read, forceConfirm: true }, 'allow'],
  ] as const)('two buttons only; 允许 on %s answers the expected scope by click and by y', async (_name, overrides, wire) => {
    for (const act of [
      () => fireEvent.click(screen.getByRole('button', { name: /^允许$|^创建|^删除/ })),
      () => fireEvent.keyDown(window, { key: 'y' }),
    ]) {
      invoke.mockClear();
      state.request = { ...request, ...overrides } as PermissionRequest;
      render(<PermissionCard />);
      expect(screen.getAllByRole('button').length).toBeLessThanOrEqual(3);
      expect(screen.queryByRole('button', { name: /本次任务|24 小时|始终|更多选项/ })).toBeNull();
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

  it.each(['session', 'always'] as const)('a seeded legacy %s memory still auto-approves', async (level) => {
    if (level === 'session') {
      usePermissionStore.setState({ memory: { session: new Map([['file_write:/tmp/weekly-report', 'allow']]), persistent: {} } });
    } else {
      localStorage.setItem('permission-memory', JSON.stringify({ state: { memory: { persistent: { 'file_write:/tmp/weekly-report': 'allow' } } }, version: 0 }));
      await usePermissionStore.persist.rehydrate();
    }
    render(<PermissionCard />);
    await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, request.id, level === 'session' ? 'allow_session' : 'allow', request.sessionId));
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
