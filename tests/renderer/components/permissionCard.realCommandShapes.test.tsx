// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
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
    hostHomeDir: '/Users/example',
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

const fixtures = [
  {
    command: 'cd "/Users/example/Desktop" && rm 草稿2.tmp && echo done && ls -1',
    target: '~/Desktop/草稿2.tmp',
    name: '草稿2.tmp',
  },
  {
    command: 'rm -f -- "/Users/example/Documents/draft-2.txt"; echo "exit=$?"',
    target: '~/Documents/draft-2.txt',
    highRisk: true,
  },
  {
    command: 'rm "/Users/example/Desktop/a.txt" 2>&1; echo "rm_exit=$?"',
    target: '~/Desktop/a.txt',
    name: 'a.txt',
  },
  {
    command: 'rm "/Users/example/Desktop/夏季.txt" /Users/example/Desktop/夏季*.txt',
    target: '~/Desktop/夏季.txt',
    pattern: '~/Desktop/夏季*.txt',
  },
] as const;

describe.each(['zh', 'en'] as const)('PermissionCard real delete commands (%s)', (language) => {
  afterEach(() => {
    cleanup();
    i18nState.language = 'zh';
  });

  it.each(fixtures)('names the target of $command on the face', (fixture) => {
    i18nState.language = language;
    const highRisk = 'highRisk' in fixture;
    const request: PermissionRequest = {
      id: 'delete-request',
      sessionId: 'session-current',
      tool: 'Bash',
      type: highRisk ? 'dangerous_command' : 'command',
      dangerLevel: highRisk ? 'danger' : undefined,
      forceConfirm: highRisk,
      argsPreview: fixture.command,
      reason: highRisk ? 'Recursive/forced deletion of a specific path' : undefined,
      details: {
        command: fixture.command,
        commandRiskLevel: highRisk ? 'high' : 'medium',
        commandSecurityFlags: highRisk ? ['recursive_delete_targeted'] : [],
      },
      timestamp: 1,
    };
    render(<PermissionCard requestOverride={request} sessionIdOverride="session-current" />);

    const card = screen.getByTestId('permission-card');
    const face = card.cloneNode(true) as HTMLElement;
    face.querySelector('[data-testid="permission-card-details-scroll"]')?.remove();
    for (const fragment of [
      'rm_exit', 'exit=$?', '2>&1', 'echo', 'cd ', '&&', '/Users/example', 'recursive_delete_targeted',
      'Recursive/forced deletion of a specific path', '无法自动判定',
    ]) {
      expect(face.textContent).not.toContain(fragment);
    }
    expect(Array.from(face.querySelectorAll('kbd'), (key) => key.textContent?.trim())).not.toContain('y');
    expect(Array.from(face.querySelectorAll('kbd'), (key) => key.textContent?.trim())).not.toContain('n');

    const consequence = within(face).getByTestId('permission-consequence');
    expect(consequence.textContent).toContain(fixture.target);
    if ('name' in fixture) {
      const title = language === 'zh' ? `删除 ${fixture.name}` : `Delete ${fixture.name}`;
      const question = language === 'zh' ? `允许删除 ${fixture.name}？` : `Allow deleting ${fixture.name}?`;
      expect(within(face).getByText(title)).toBeTruthy();
      expect(within(face).getByText(question)).toBeTruthy();
    }
    if ('pattern' in fixture) {
      const expected = language === 'zh'
        ? `将永久删除 ${fixture.target} 和 ${fixture.pattern} 匹配的文件，不进回收站。`
        : `Permanently deletes ${fixture.target} and files matching ${fixture.pattern} without using Trash.`;
      expect(consequence.textContent).toBe(expected);
    }
    if (highRisk) {
      const details = within(card).getByTestId('permission-card-details-scroll');
      expect(details.closest('[data-view-mode]')?.getAttribute('data-view-mode')).toBe('expanded');
      expect(within(details).getByText(fixture.command, { exact: true })).toBeTruthy();
      expect(face.textContent).not.toContain(fixture.command);
    }
  });
});

describe('PermissionCard delete target fallback', () => {
  afterEach(cleanup);

  it.each([
    'cd "~/Desktop" && rm a.log',
    'cd /somedir2>&1 && rm a.log',
    'rm a.log &&',
  ])('keeps the full command when the delete shape is uncertain: %s', (command) => {
    const request: PermissionRequest = {
      id: 'delete-request',
      tool: 'Bash',
      type: 'command',
      argsPreview: command,
      details: { command },
      timestamp: 1,
    };
    render(<PermissionCard requestOverride={request} sessionIdOverride="session-current" />);
    expect(screen.getByText('运行命令', { exact: true })).toBeTruthy();
    const details = screen.getByTestId('permission-card-details-scroll');
    expect(within(details).getByText(command, { exact: true })).toBeTruthy();
  });

  it.each([
    'rm a.log *.log "$LOG"',
    'printf "%s" a.log | rm a.log *.log',
    'rm a.log *.log "$(pwd)"',
    'rm a.log *.log -f',
  ])('keeps the unnamed consequence for %s', (command) => {
    const request: PermissionRequest = {
      id: 'delete-request',
      tool: 'Bash',
      type: 'command',
      argsPreview: command,
      details: { command },
      timestamp: 1,
    };
    render(<PermissionCard requestOverride={request} sessionIdOverride="session-current" />);
    expect(screen.getByTestId('permission-consequence').textContent).toBe('将永久删除多个文件，不进回收站。');
    const details = screen.getByTestId('permission-card-details-scroll');
    expect(within(details).getByText(command, { exact: true })).toBeTruthy();
  });
});

describe.each(['zh', 'en'] as const)('PermissionCard directory-dependent deletes (%s)', (language) => {
  afterEach(() => {
    cleanup();
    i18nState.language = 'zh';
  });

  it.each([
    ['cd /no/such && rm secret.txt; rm *.log',
      '将永久删除 secret.txt 和 *.log 匹配的文件，不进回收站。',
      'Permanently deletes secret.txt and files matching *.log without using Trash.'],
    ['cd /no/such && rm secret.txt; rm other.log',
      '将永久删除 secret.txt、other.log（约 2 个文件），不进回收站。',
      'Permanently deletes secret.txt, other.log (2 files) without using Trash.'],
    ['cd /no/such && ls; rm other.log',
      '将永久删除 other.log（约 1 个文件），不进回收站。',
      'Permanently deletes other.log (1 file) without using Trash.'],
  ])('names the operands without inferring a directory across a semicolon: %s', (command, zh, en) => {
    i18nState.language = language;
    render(<PermissionCard requestOverride={{
      id: 'delete-review-directory',
      tool: 'Bash',
      type: 'command',
      details: { command },
      timestamp: 1,
    }} sessionIdOverride="session-current" />);

    const consequence = screen.getByTestId('permission-consequence').textContent;
    expect(consequence).toBe(language === 'zh' ? zh : en);
    expect(consequence).not.toContain('/no/such/');
    const details = screen.getByTestId('permission-card-details-scroll');
    expect(within(details).getByText(command, { exact: true })).toBeTruthy();
  });
});

describe('PermissionCard delete command disclosure', () => {
  afterEach(cleanup);

  it.each([
    'ls ~/.ssh && rm /tmp/a.txt',
    'echo done && rm /tmp/a.txt',
    'pwd && rm /tmp/a.txt',
    'rm -f -- /tmp/a.txt',
    'rm -v /tmp/a.txt',
  ])('discloses the full command before approval: %s', (command) => {
    render(<PermissionCard requestOverride={{
      id: 'delete-review-disclosure',
      tool: 'Bash',
      type: 'command',
      details: { command, commandRiskLevel: 'medium' },
      timestamp: 1,
    }} sessionIdOverride="session-current" />);

    const card = screen.getByTestId('permission-card');
    expect(card.querySelector('[data-view-mode]')?.getAttribute('data-view-mode')).toBe('expanded');
    const details = within(card).getByTestId('permission-card-details-scroll');
    expect(within(details).getByText(command, { exact: true }).closest('[hidden], [aria-hidden="true"]')).toBeNull();
  });
});
