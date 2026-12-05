// @vitest-environment jsdom
// 「收到的任务」：delegate_task 的任务标题 + 从派活说明收成的一句人话目标；
// 说明原文是模型写给模型的（插件 id、命令模板、守则），不能原样出现在成员页。

import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import type { Message } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';

const invokeMock = vi.fn();
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: zh }) }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: (...args: unknown[]) => invokeMock(...args), invokeDomain: () => Promise.resolve(null) },
}));

import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const BRIEF = [
  '用 Neo 自带的浏览器面板（builtin.browserControl 插件里的 Playwright 浏览器工具）打开读书会报名页 http://127.0.0.1:9/ ，留给用户自己填写。',
  '',
  '硬性要求：',
  '1. 严禁执行 `open <url>`、`open -a "Google Chrome"` 或 `osascript` 打开浏览器。',
].join('\n');
const TASK: Task = {
  id: 'session-work-1', sessionId: 'session-1', toolCallId: 'call-delegate', source: 'session_command_center',
  title: '在 Neo 浏览器面板打开读书会报名页', summary: '报名页已经打开，留给你填写。', status: 'completed',
  createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
};
const DELEGATING_TURN: Message = {
  id: 'assistant-1', role: 'assistant', content: '', timestamp: 1,
  toolCalls: [{ id: 'call-delegate', name: 'delegate_task', arguments: { title: TASK.title, short_name: '报名页', prompt: BRIEF } }],
};

describe('member view 「收到的任务」 for a delegate_task background task', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
    useBackgroundTaskStore.setState({ tasks: [TASK] });
    useMemberViewStore.setState({ viewingMemberId: TASK.id });
  });
  afterEach(() => {
    cleanup();
    useSessionStore.setState({ messages: [] });
    useBackgroundTaskStore.setState({ tasks: [] });
    useMemberViewStore.setState({ viewingMemberId: null });
  });

  it('shows the title plus the plain goal, never the brief internals', async () => {
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [DELEGATING_TURN] });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-dispatched-task')).toBeTruthy());
    const section = screen.getByTestId('member-dispatched-task').textContent ?? '';
    expect(section).toContain(zh.expert.workRecord.receivedTask);
    expect(section).toContain(TASK.title);
    expect(screen.getByTestId('member-dispatched-goal').textContent)
      .toBe('用 Neo 自带的浏览器面板打开读书会报名页 http://127.0.0.1:9/，留给用户自己填写。');
    for (const term of ['builtin.browserControl', 'Playwright', 'open -a', 'open <url>', 'osascript', '严禁']) {
      expect(screen.getByTestId('member-conversation-view').textContent).not.toContain(term);
    }
  });

  it('falls back to the title alone when the delegating call is not loaded', async () => {
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [] });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-dispatched-task')).toBeTruthy());
    expect(screen.getByTestId('member-dispatched-task').textContent).toContain(TASK.title);
    expect(screen.queryByTestId('member-dispatched-goal')).toBeNull();
  });
});
