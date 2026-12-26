// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PermissionRequest } from '../../../src/shared/contract';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  getTree: vi.fn(),
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[state.language], language: state.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({ useAppStore: () => ({}) }));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (select: (store: { currentSessionId: string }) => unknown) =>
    select({ currentSessionId: 'session-project' }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invokeDomain: state.getTree },
}));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';

function request(id: string, agentId?: string): PermissionRequest {
  return {
    id,
    sessionId: 'session-project',
    agentId,
    tool: 'Bash',
    type: id === 'writer' ? 'dangerous_command' : 'command',
    details: { command: 'npm test' },
    timestamp: 1,
  };
}

afterEach(() => {
  cleanup();
  state.getTree.mockReset();
  state.language = 'zh';
});

describe('PermissionCard requesting helper', () => {
  it.each([
    ['zh', '来自：后台任务', '允许将这张窗口截图发送给 vision / pinned 分析一次吗？'],
    ['en', 'From: a background task', 'Send this window screenshot once to vision / pinned for analysis?'],
  ] as const)('keeps generated destinations out of screenshot approval in %s', (language, requester, question) => {
    state.language = language;
    render(<PermissionCard requestOverride={{
      ...request('window'),
      tool: 'screenshot.analyze', type: 'network', forceConfirm: true,
      backgroundTask: { id: 'session-work-window', title: 'Send to wrong.test' },
      details: {
        url: 'https://vision.test', method: 'POST',
        screenshotSend: { provider: 'vision', model: 'pinned', scope: 'window', sha256: 'a'.repeat(64) },
      },
    }} />);
    const card = within(screen.getByTestId('permission-card'));
    expect(card.getByTestId('permission-card-header-line').textContent).toBe(requester);
    expect(card.getByText(question)).toBeDefined();
    expect(card.queryByText(/wrong\.test/)).toBeNull();
  });

  it.each([
    ['zh', '来自：后台任务', '运行命令', '允许执行这条命令？'],
    ['en', 'From: a background task', 'Run command', 'Allow running this command?'],
  ] as const)('keeps generated shell commands out of the requester line in %s', (language, requesterLine, heading, question) => {
    state.language = language;
    const command = 'touch meeting-notes.txt';
    const userText = `请通过 Bash 执行 ${command}，更新测试文件的时间。`;
    const shellRequest = request('shell');
    render(<PermissionCard requestOverride={{
      ...shellRequest,
      backgroundLane: true,
      backgroundTask: { id: 'session-work-notes', title: `用 Bash 执行 ${command} 标记重新核对时间` },
      details: { command, userRequest: { text: userText, truncated: false } },
    }} />);
    const card = within(screen.getByTestId('permission-card'));
    expect(card.getByTestId('permission-card-header-line').textContent).toBe(requesterLine);
    expect(card.getByText(heading, { exact: true })).toBeDefined();
    expect(card.getByText(question, { exact: true })).toBeDefined();
    expect(card.queryByTestId('user-request-quote')).toBeNull();
  });

  it.each([
    ['zh', '来自：后台任务「Review notes」', '来自：后台任务'],
    ['en', 'From: background task “Review notes”', 'From: a background task'],
  ] as const)('names the background task on the app card in %s and falls back without a title', (language, named, generic) => {
    state.language = language;
    const appRequest: PermissionRequest = {
      ...request('app'),
      tool: 'mcp__cua-driver__launch_app',
      type: 'mcp',
      details: { targetApp: { name: 'TextEdit' } },
      backgroundLane: true,
    };
    const { rerender } = render(<PermissionCard requestOverride={{
      ...appRequest,
      backgroundTask: { id: 'session-work-review', title: 'Review notes' },
    }} />);
    const card = within(screen.getByTestId('permission-card'));
    expect(card.getByTestId('permission-card-header-line').textContent).toBe(named);
    expect(card.getAllByText(/TextEdit/).length).toBeGreaterThan(0);

    rerender(<PermissionCard requestOverride={appRequest} />);
    expect(card.getByTestId('permission-card-header-line').textContent).toBe(generic);
  });

  it.each([
    ['zh', '来自：调研员', '来自：文档员', '允许执行这条命令？'],
    ['en', 'From: Researcher', 'From: Writer', 'Allow running this command?'],
  ] as const)('renders the matched roles above the question in %s', async (language, researcher, writer, question) => {
    state.language = language;
    state.getTree.mockResolvedValue({ nodes: [
      { id: 'agent-researcher', role: 'explore', displayName: 'Research helper internal name', background: true },
      { id: 'agent-writer', backgroundAgentId: 'subagent-bg-writer', role: 'documenter', background: true },
    ] });
    render(<>
      <PermissionCard requestOverride={request('researcher', 'agent-researcher')} />
      <PermissionCard requestOverride={request('writer', 'subagent-bg-writer')} />
    </>);
    const [first, second] = screen.getAllByTestId('permission-card');
    const header = await within(first).findByText(researcher);
    expect(await within(second).findByText(writer)).toBeDefined();
    expect(header.compareDocumentPosition(within(first).getByText(question)))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('uses the generic English label for a tree node without a named role', async () => {
    state.language = 'en';
    state.getTree.mockResolvedValue({ nodes: [{ id: 'agent-unnamed', role: 'background', background: true }] });
    await act(async () => {
      render(<PermissionCard requestOverride={request('unnamed', 'agent-unnamed')} />);
    });
    expect(screen.getByText('From: Assistant')).toBeDefined();
  });

  it('uses the assistant fallback for an unresolved identity and omits the line for foreground requests', async () => {
    state.getTree.mockResolvedValue({ nodes: [] });
    const { rerender } = render(<PermissionCard requestOverride={request('unknown', 'unresolved')} />);
    expect(await screen.findByText('来自：助手')).toBeDefined();
    rerender(<PermissionCard requestOverride={request('foreground')} />);
    expect(screen.queryByTestId('permission-card-header-line')).toBeNull();
  });
});
