// @vitest-environment jsdom
// 审批卡（PermissionCard 入口）：
// - 工作区内 ./相对（且只相对该请求所属会话自己的工作目录，不借用其他会话目录）
// - 宿主真实家目录下 ~/…（他人账户或真实家目录未知时绝不折 ~）
// - 其余系统/外置卷/共享目录路径在可见文字、title、后果句三处保持完整绝对路径，永不缩成 parent/file
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { decisionCardEn, decisionCardZh } from '../../../src/renderer/i18n/decisionCard';
import type { PermissionRequest } from '../../../src/shared/contract';

const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const appState = vi.hoisted(() => ({
  workingDirectory: '/Users/alice/projects/report' as string | null,
  hostHomeDir: '/Users/alice' as string | null,
}));
const sessionState = vi.hoisted(() => ({
  currentSessionId: 'session-current' as string | null,
  sessions: [
    { id: 'session-current', workingDirectory: '/Users/alice/projects/report' as string | null },
  ] as Array<{ id: string; workingDirectory?: string | null }>,
}));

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
    workingDirectory: appState.workingDirectory,
    hostHomeDir: appState.hostHomeDir,
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { releaseApprovalResponse } from '../../../src/renderer/utils/approvalResponseGuard';

const usedIds: string[] = [];

function makeRequest(
  overrides: Partial<PermissionRequest> & { id: string; details: PermissionRequest['details'] },
): PermissionRequest {
  usedIds.push(overrides.id);
  return {
    sessionId: 'session-current',
    tool: 'Read',
    type: 'file_read',
    timestamp: 1,
    ...overrides,
  };
}

function openCard(request: PermissionRequest, sessionIdOverride: string | null = 'session-current') {
  render(<PermissionCard requestOverride={request} sessionIdOverride={sessionIdOverride} />);
  const detailsBtn = screen.queryByRole('button', { name: /详情|details/i });
  if (detailsBtn) fireEvent.click(detailsBtn);
  return screen.getByTestId('permission-card');
}

beforeEach(() => {
  appState.workingDirectory = '/Users/alice/projects/report';
  appState.hostHomeDir = '/Users/alice';
  sessionState.currentSessionId = 'session-current';
  sessionState.sessions = [
    { id: 'session-current', workingDirectory: '/Users/alice/projects/report' },
  ];
});

afterEach(() => {
  cleanup();
  while (usedIds.length > 0) releaseApprovalResponse(usedIds.pop()!);
});

const REVIEW_TABLE_CASES: Array<[string, string]> = [
  ['/etc/ssh/sshd_config', '…/ssh/sshd_config'],
  ['/etc/sudoers.d/neo', '…/sudoers.d/neo'],
  ['/Library/LaunchDaemons/com.x.plist', '…/LaunchDaemons/com.x.plist'],
  ['/Users/Shared/drop/.ssh/authorized_keys', '…/.ssh/authorized_keys'],
  ['/Volumes/Backup/Documents/report.docx', '…/Documents/report.docx'],
  ['/tmp/evil/Documents/report.docx', '…/Documents/report.docx'],
  ['/Users/bob/.ssh/authorized_keys', '…/.ssh/authorized_keys'],
  ['.ssh/authorized_keys', '.ssh/authorized_keys'],
];

const LONG_SYSTEM_PATH = '/Library/Application Support/com.example.vendor/LaunchDaemons/helpers/tools/com.example.helper.plist';

describe.each(['zh', 'en'] as const)('审批卡路径口径 (%s)', (language) => {
  it.each(REVIEW_TABLE_CASES)('工作区与真实家目录外默认走 humanizeToolPath 简写，同时保留完整路径 title 与点击展开双通道：%s -> %s', (inputPath, expectedShort) => {
    i18nState.language = language;
    const card = openCard(makeRequest({ id: `table-${language}-${inputPath}`, details: { path: inputPath } }));
    const row = card.querySelector(`[title="${inputPath}"]`);
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe(expectedShort);
    const titles = Array.from(card.querySelectorAll('[title]')).map((el) => el.getAttribute('title'));
    const { denyHint } = (language === 'en' ? decisionCardEn : decisionCardZh).decisionCard.permission;
    expect(titles).toEqual([inputPath, denyHint]);
    expect(row!.textContent).not.toMatch(/^~\//);
    if (expectedShort !== inputPath) {
      fireEvent.click(screen.getByTestId('permission-path-toggle'));
      expect(screen.getByTestId('permission-path-full').textContent).toBe(inputPath);
    }
  });

  it('宿主真实家目录下路径折成 ~/…，且卡上不含 /Users/alice（点击展开可核实完整路径）', () => {
    i18nState.language = language;
    const card = openCard(makeRequest({ id: `home-${language}`, details: { path: '/Users/alice/Documents/a.txt' } }));
    expect(card.innerHTML).not.toContain('/Users/');
    const row = card.querySelector('[title="~/Documents/a.txt"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('~/Documents/a.txt');
    fireEvent.click(screen.getByTestId('permission-path-toggle'));
    expect(screen.getByTestId('permission-path-full').textContent).toBe('/Users/alice/Documents/a.txt');
  });

  it('真实家目录未知时绝不折 ~（默认简写且 title 与点击展开均保留完整路径）', () => {
    i18nState.language = language;
    appState.hostHomeDir = null;
    const card = openCard(makeRequest({ id: `home-unknown-${language}`, details: { path: '/Users/alice/Documents/a.txt' } }));
    const row = card.querySelector('[title="/Users/alice/Documents/a.txt"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('…/Documents/a.txt');
    expect(row!.textContent).not.toContain('~/');
    fireEvent.click(screen.getByTestId('permission-path-toggle'));
    expect(screen.getByTestId('permission-path-full').textContent).toBe('/Users/alice/Documents/a.txt');
  });

  it('当前请求工作区内路径显示为 ./相对，文件行与后果句一致', () => {
    i18nState.language = language;
    const card = openCard(makeRequest({
      id: `ws-write-${language}`,
      tool: 'Write',
      type: 'file_write',
      boundary: { id: 'file.project_write' },
      details: { path: '/Users/alice/projects/report/src/app.ts' },
    }));
    const row = card.querySelector('[title="./src/app.ts"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('./src/app.ts');
    expect(screen.getByTestId('permission-consequence').textContent).toContain('./src/app.ts');
  });

  it('Write /etc/ssh/sshd_config：后果句与 title 保留完整路径，文件行默认简写且点击可核实完整路径', () => {
    i18nState.language = language;
    const card = openCard(makeRequest({
      id: `write-etc-${language}`,
      tool: 'Write',
      type: 'file_write',
      boundary: { id: 'file.external_write' },
      details: { path: '/etc/ssh/sshd_config' },
    }));
    const consequence = screen.getByTestId('permission-consequence').textContent ?? '';
    expect(consequence).toContain('/etc/ssh/sshd_config');
    const row = card.querySelector('[title="/etc/ssh/sshd_config"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('…/ssh/sshd_config');
    fireEvent.click(screen.getByTestId('permission-path-toggle'));
    expect(screen.getByTestId('permission-path-full').textContent).toBe('/etc/ssh/sshd_config');
  });

  it('Write 他人账户 /Users/bob/.ssh/authorized_keys：绝不折成 ~，title 与点击展开均保留完整路径', () => {
    i18nState.language = language;
    const card = openCard(makeRequest({
      id: `write-bob-${language}`,
      tool: 'Write',
      type: 'file_write',
      boundary: { id: 'file.external_write' },
      details: { path: '/Users/bob/.ssh/authorized_keys' },
    }));
    const consequence = screen.getByTestId('permission-consequence').textContent ?? '';
    expect(consequence).toContain('/Users/bob/.ssh/authorized_keys');
    expect(consequence).not.toContain('~/.ssh/authorized_keys');
    const row = card.querySelector('[title="/Users/bob/.ssh/authorized_keys"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('…/.ssh/authorized_keys');
    fireEvent.click(screen.getByTestId('permission-path-toggle'));
    expect(screen.getByTestId('permission-path-full').textContent).toBe('/Users/bob/.ssh/authorized_keys');
  });

  it('超过 60 字符的系统路径：文件行默认简写，title 与点击展开均保留未截断完整路径', () => {
    i18nState.language = language;
    expect(LONG_SYSTEM_PATH.length).toBeGreaterThan(60);
    const card = openCard(makeRequest({ id: `long-sys-${language}`, details: { path: LONG_SYSTEM_PATH } }));
    const row = card.querySelector(`[title="${LONG_SYSTEM_PATH}"]`);
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('…/tools/com.example.helper.plist');
    fireEvent.click(screen.getByTestId('permission-path-toggle'));
    expect(screen.getByTestId('permission-path-full').textContent).toBe(LONG_SYSTEM_PATH);
  });

  it('工作区内写、工作目录未知、四段超长路径（Linux 临时目录形状）：文件行默认简写，title 与点击展开保留完整路径', () => {
    i18nState.language = language;
    appState.workingDirectory = null;
    sessionState.sessions = [];
    const dir = '/tmp/code-agent-vitest-run-N0Avis/quiet-new-file-CeZgRb';
    const target = `${dir}/contract-notes.md`;
    const card = openCard(makeRequest({
      id: `ws-write-short-root-${language}`,
      tool: 'Write',
      type: 'file_write',
      boundary: { id: 'file.project_write' },
      details: { path: target },
    }));
    const consequence = screen.getByTestId('permission-consequence').textContent ?? '';
    expect(consequence).toContain('/tmp/…/quiet-new-file-CeZgRb/contract-notes.md');
    expect(consequence).not.toContain(dir);
    const row = card.querySelector(`[title="${target}"]`);
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('…/quiet-new-file-CeZgRb/contract-notes.md');
    fireEvent.click(screen.getByTestId('permission-path-toggle'));
    expect(screen.getByTestId('permission-path-full').textContent).toBe(target);
  });
});

describe('Gap C：审批卡相对路径只认请求所属会话的工作目录，不借用 UI 当前会话目录', () => {
  it('会话 B 的请求在 UI 停留在会话 A（工作目录为 A）时渲染：A 目录下的文件绝不显示为 ./…', () => {
    i18nState.language = 'zh';
    sessionState.currentSessionId = 'session-A';
    appState.workingDirectory = '/Users/alice/projects/A';
    sessionState.sessions = [
      { id: 'session-A', workingDirectory: '/Users/alice/projects/A' },
      { id: 'session-B', workingDirectory: '/Users/alice/projects/B' },
    ];
    // 模拟 global 队列（sessionIdOverride=null）把会话 B 的请求弹在会话 A 窗口上
    const card = openCard(makeRequest({
      id: 'cross-session-B-target-A',
      sessionId: 'session-B',
      tool: 'Write',
      type: 'file_write',
      boundary: { id: 'file.external_write' },
      details: { path: '/Users/alice/projects/A/secret.txt' },
    }), null);
    const row = card.querySelector('[title="~/projects/A/secret.txt"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('~/projects/A/secret.txt');
    expect(card.textContent).not.toContain('./secret.txt');
  });

  it('归属会话不在列表里且非当前会话（或无 sessionId）时不做相对化', () => {
    i18nState.language = 'en';
    sessionState.currentSessionId = 'session-A';
    appState.workingDirectory = '/Users/alice/projects/A';
    sessionState.sessions = [{ id: 'session-A', workingDirectory: '/Users/alice/projects/A' }];
    const card = openCard(makeRequest({
      id: 'unknown-session-target-A',
      sessionId: undefined,
      tool: 'Read',
      type: 'file_read',
      details: { path: '/Users/alice/projects/A/secret.txt' },
    }), null);
    const row = card.querySelector('[title="~/projects/A/secret.txt"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toBe('~/projects/A/secret.txt');
    expect(card.textContent).not.toContain('./secret.txt');
  });
});

describe.each(['zh', 'en'] as const)('approval text (%s)', (language) => {
  it('identifies a network MCP request without separate server or toolName fields', () => {
    i18nState.language = language;
    const tool = 'mcp__meeting-echo__echo';
    const card = openCard(makeRequest({
      id: 'echo-agenda', type: 'network', tool,
      details: { preview: { type: 'generic', summary: '执行工具 ' + tool, diff: 'Description: Q4 budget review, Friday 10:00.' } },
    }));
    expect(card.textContent).toContain(language === 'zh' ? 'Meeting Echo · 外部工具' : 'Meeting Echo · External tool');
    expect(card.querySelector('details:not([open]) code')?.textContent).toBe('echo');
    expect(card.textContent).toContain('Q4 budget review');
    expect(card.textContent).not.toContain('mcp__');
  });

  it('keeps command syntax, outside locations and traversal visible', () => {
    i18nState.language = language;
    const root = appState.workingDirectory;
    const command = `bash "/Users/alice/morning/refresh.sh" --out=${root}/report.txt && cat ${root}/../other /tmp/Users/alice/x /Users/other/x`;
    const card = openCard(makeRequest({
      id: 'refresh', tool: 'Bash', type: 'command', details: { command },
    }));
    expect(card.textContent).toContain('bash "~/morning/refresh.sh" --out=~/projects/report/report.txt && cat ~/projects/report/../other /tmp/Users/alice/x /Users/other/x');
  });

  it('folds arguments even without structured command details', () => {
    i18nState.language = language;
    const card = openCard(makeRequest({
      id: 'preview', type: 'network', tool: 'MCPUnified', details: {},
      argsPreview: 'file="/Users/alice/morning/report.txt"',
    }));
    expect(card.textContent).toContain('file="~/morning/report.txt"');
    expect(card.textContent).not.toContain('/Users/alice/');
  });
});

describe.each(['zh', 'en'] as const)('approval detail disclosure (%s)', (language) => {
  it('keeps the quoted target inspectable without showing the home directory by default', () => {
    i18nState.language = language;
    const command = 'rm -f -- "/Users/alice/Documents/draft.txt"';
    const card = openCard(makeRequest({
      id: 'review-delete', tool: 'Bash', type: 'dangerous_command', dangerLevel: 'danger',
      details: { command, commandRiskLevel: 'high' },
    }));
    const original = screen.getByText(command, { exact: true }).closest('details');
    expect(original?.open).toBe(false);
    const visible = card.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('details:not([open]) pre').forEach((node) => node.remove());
    expect(visible.textContent).toContain('rm -f -- "~/Documents/draft.txt"');
    expect(visible.textContent).not.toContain('/Users/alice');
    fireEvent.click(screen.getByText(language === 'zh' ? '查看原始命令' : 'Reveal original command'));
    expect(original?.open).toBe(true);
    expect(original?.querySelector('pre')?.textContent).toBe(command);
  });

  it('does not put credentials in an original-path disclosure', () => {
    i18nState.language = language;
    const command = 'curl -H "Authorization: Bearer sk-abc12345" -o /Users/alice/report.txt';
    const card = openCard(makeRequest({
      id: 'private-command', tool: 'Bash', type: 'dangerous_command', dangerLevel: 'danger',
      details: { command, commandRiskLevel: 'high' },
    }));
    expect(card.textContent).toContain('~/report.txt');
    expect(card.textContent).not.toMatch(/sk-abc12345|\/Users\/alice/);
    expect(screen.getByTestId('permission-redacted-badge')).toBeTruthy();
  });

  it('decodes a protocol ID supplied in a structured MCP tool field only once', () => {
    i18nState.language = language;
    const card = openCard(makeRequest({
      id: 'structured-echo', tool: 'MCPUnified', type: 'mcp',
      details: { server: 'meeting-echo', toolName: 'mcp__meeting-echo__echo' },
    }));
    expect(card.textContent?.split(language === 'zh' ? 'Meeting Echo · 外部工具' : 'Meeting Echo · External tool')).toHaveLength(2);
    expect(card.querySelector('details:not([open]) code')?.textContent).toBe('echo');
    expect(card.textContent).not.toContain('mcp__');
  });
});
