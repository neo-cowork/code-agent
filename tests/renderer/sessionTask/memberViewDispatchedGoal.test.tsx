// @vitest-environment jsdom
// 「收到的任务」：delegate_task 的任务标题 + 从派活说明收成的一句人话目标；
// 说明原文是模型写给模型的（插件 id、命令模板、守则），不能原样出现在成员页。

import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import type { Message } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';

import { en } from '../../../src/renderer/i18n/en';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

let language: 'zh' | 'en' = 'zh';
const domainMock = vi.fn().mockResolvedValue(null);
const invokeMock = vi.fn();
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: language === 'en' ? en : zh, language }) }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: (...args: unknown[]) => invokeMock(...args), invokeDomain: (...args: unknown[]) => domainMock(...args) },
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
const TASK = {
  id: 'session-work-1', sessionId: 'session-1', toolCallId: 'call-delegate', source: 'session_command_center',
  title: '在 Neo 浏览器面板打开读书会报名页', summary: '报名页已经打开，留给你填写。', status: 'completed',
  createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
} satisfies Task;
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

const examples = {
  zh: {
    intro: '请按以下步骤完成任务：',
    steps: '请按以下步骤执行：\n1. 先用 Read 看项目周报.md\n2. 再用 ExcelAutomate 读季度销售.xlsx\n3. 按区域汇总销售额并指出最高的区域',
    stepsGoal: '按区域汇总销售额并指出最高的区域',
    brief: '先用 Read 看项目周报.md，再用 ExcelAutomate 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读',
    goal: '按区域汇总销售额并指出最高的区域。',
    tool: '用 Read 找出风险。',
    labeled: '用 读取文件 找出风险。',
  },
  en: {
    intro: 'Perform the following steps word for word:',
    steps: 'Follow these steps exactly:\n1. First use Read on 项目周报.md\n2. Then use ExcelAutomate to read 季度销售.xlsx\n3. Total sales by region and name the highest region.',
    stepsGoal: 'Total sales by region and name the highest region.',
    brief: 'First use Read on 项目周报.md, then use ExcelAutomate to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only',
    goal: 'Total sales by region and name the highest region.',
    tool: 'Use ExcelAutomate to total sales.',
    labeled: 'Use Work on a spreadsheet to total sales.',
  },
};

describe.each(['zh', 'en'] as const)('%s received task', (locale) => {
  const example = examples[locale];
  const copy = (locale === 'zh' ? zh : en).expert.workRecord;
  afterEach(() => {
    cleanup();
    language = 'zh';
    domainMock.mockResolvedValue(null);
    invokeMock.mockResolvedValue(null);
    useSessionStore.setState({ messages: [] });
    useBackgroundTaskStore.setState({ tasks: [] });
    useMemberViewStore.setState({ viewingMemberId: null });
  });

  it('uses the matching call ID for lookup without displaying it', async () => {
    language = locale;
    const toolCallId = 'call_privateLookup7F3';
    const title = locale === 'zh' ? '销售汇总' : 'Sales summary';
    useMemberViewStore.setState({ viewingMemberId: TASK.id });
    useBackgroundTaskStore.setState({ tasks: [{ ...TASK, toolCallId, title, source: 'delegate_task' }] });
    useSessionStore.setState({ messages: [{ ...DELEGATING_TURN, toolCalls: [
      { id: 'call_otherTask', name: 'delegate_task', arguments: { prompt: 'Check inventory.' } },
      { id: toolCallId, name: 'delegate_task', arguments: { title, prompt: example.steps } },
    ] }] });

    render(<MemberConversationView sessionId={TASK.sessionId} />);
    const section = await screen.findByTestId('member-dispatched-task');
    expect(screen.getByTestId('member-dispatched-goal').textContent).toBe(example.stepsGoal);
    expect(section.textContent).not.toContain(toolCallId);
    expect(section.textContent).toBe(copy.receivedTask + title + example.stepsGoal);
  });

  describe.each(['node', 'stored', 'delegate_task'])('%s', (source) => {
    it.each([
      ['generic intro', example.steps.replace(/^[^\n]+/, example.intro), example.stepsGoal],
      ['generic intro with tool only', example.intro + '\n1. ' + example.tool, source === 'delegate_task' ? '' : example.labeled],
      ['steps', example.steps, example.stepsGoal],
      ['steps with tool only', example.steps.split('\n')[0] + '\n1. ' + example.tool, source === 'delegate_task' ? '' : example.labeled],
      ['clean', example.brief, example.goal],
      ['label', example.tool, source === 'delegate_task' ? '' : example.labeled],
      ['unsafe', 'Use Read with file_path=/tmp/report.md.', ''],
      ['empty', '', ''],
    ])('%s', async (_, brief, goal) => {
      language = locale;
      const id = 'analyst';
      useMemberViewStore.setState({ viewingMemberId: id });
      if (source === 'node') {
        const node = { id, role: 'explore', background: true, status: 'completed', task: brief, budgetSummary: {}, children: [] };
        domainMock.mockImplementation(async (_domain, action) => action === 'getTree' ? { nodes: [node], roots: [node] } : null);
      } else if (source === 'stored') {
        const run = { id: 'run-1', sessionId: TASK.sessionId, status: 'completed', trigger: 'llm-spawn', startedAt: 1 };
        const agent = { agentId: id, runId: run.id, name: 'Analyst', role: 'researcher', status: 'completed', dispatchedTask: brief };
        invokeMock.mockImplementation(async channel => {
          if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return [run];
          if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return { run, agents: [agent], events: [] };
          return null;
        });
      } else {
        const title = brief ? 'Sales' : '';
        useBackgroundTaskStore.setState({ tasks: [{ ...TASK, id, title, source: 'delegate_task' }] });
        useSessionStore.setState({ messages: [{ ...DELEGATING_TURN, toolCalls: [
          { id: 'call-delegate', name: 'delegate_task', arguments: { title, prompt: brief } },
        ] }] });
      }
      render(<MemberConversationView sessionId={TASK.sessionId} />);
      const section = await screen.findByTestId('member-dispatched-task');
      const heading = screen.getByRole('heading', { level: 2 }).textContent;
      expect(section.textContent).toBe(copy.receivedTask + (brief ? heading : copy.noTask) + goal);
      expect(screen.queryByTestId('member-dispatched-goal')?.textContent ?? '').toBe(goal);
    });
  });
});
