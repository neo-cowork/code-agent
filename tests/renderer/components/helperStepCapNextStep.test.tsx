// @vitest-environment jsdom
// 并行助手里有人做到步数上限：折叠行、组头和展开详情都说上限和下一步；其他结局的文案不变。
// 渲染真实的 ToolStepGroup（聊天里的生产入口），不另做测试出口。
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { resolveToolTerminalOutcomeKey } from '../../../src/renderer/utils/toolExecutionPresentation';
import { agentFailureCopy } from '../../../src/renderer/utils/agentFailureCopy';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const ui = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/stores/appStore', () => {
  const state = {
    processingSessionIds: new Set<string>(),
    pendingPermissionRequest: null as Record<string, unknown> | null,
    pendingPermissionSessionId: null as string | null,
    queuedPermissionRequests: [] as Array<Record<string, unknown>>,
    openPreview: vi.fn(),
    openSettingsTab: vi.fn(),
    workingDirectory: '/repo',
    get language() { return ui.language; },
    setLanguage: vi.fn(),
    cloudUIStrings: undefined,
  };
  return {
    useAppStore: (selector?: (value: typeof state) => unknown) => (selector ? selector(state) : state),
  };
});

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string | null; messages: never[] }) => unknown) => (
    selector({ currentSessionId: 'session-1', messages: [] })
  ),
}));

import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';

afterEach(() => {
  cleanup();
  ui.language = 'zh';
});

type Outcome = { name: string; success: boolean; failureCode?: string };

const DECK = '演示稿助手';
const MINUTES = '纪要助手';
const MINUTES_DONE = { name: MINUTES, success: true };
const DECK_STEP_CAP = { name: DECK, success: false, failureCode: 'step-cap-reached' };
const MINUTES_TIMEOUT = { name: MINUTES, success: false, failureCode: 'timeout' };
const MINUTES_STEP_CAP = { name: MINUTES, success: false, failureCode: 'step-cap-reached' };

const COPY = {
  zh: {
    title: '纪要助手已完成；演示稿助手未完成',
    badDispatchHeader: '派发 1 次代理任务未成功',
    twoFailed: '2 失败',
    line: '演示稿助手做到步数上限，已停下。在当前对话里告诉我，先接着做剩下的哪一部分。',
    summary: '演示稿助手做到步数上限，已停下',
    nextStep: '在当前对话里告诉我，先接着做剩下的哪一部分。',
    genericDetail: '可以重试一次，或换个做法继续。',
    rawError: '查看原始报错',
    minutesNotDone: '纪要助手未完成',
    minutesTimeout: '纪要助手未完成 — 处理时间超过了限制',
    deckBare: '演示稿助手未完成 — 做到步数上限，已停下',
    minutesBare: '纪要助手未完成 — 做到步数上限，已停下',
    otherReasons: { timeout: '处理时间超过了限制', 'budget-exhausted': '这次任务的额度已经用完', 'weird-internal-state': '失败原因还不明确' },
  },
  en: {
    title: '纪要助手 done; 演示稿助手 not done',
    badDispatchHeader: 'Could not dispatch 1 agent task',
    twoFailed: '2 failed',
    line: '演示稿助手 reached its step limit and stopped. In this chat, tell me which remaining part to do first.',
    summary: '演示稿助手 reached its step limit and stopped',
    nextStep: 'In this chat, tell me which remaining part to do first.',
    genericDetail: 'Try again, or continue with a different approach.',
    rawError: 'View original error',
    minutesNotDone: '纪要助手 not done',
    minutesTimeout: '纪要助手 not done — This task exceeded its time limit',
    deckBare: '演示稿助手 not done — reached its step limit and stopped',
    minutesBare: '纪要助手 not done — reached its step limit and stopped',
    otherReasons: { timeout: 'This task exceeded its time limit', 'budget-exhausted': 'This task used up its budget', 'weird-internal-state': 'The cause of the failure is not yet known' },
  },
} as const;

function spawnNode(outcomes: Outcome[]): TraceNode {
  return {
    id: 'node-spawn',
    type: 'tool_call',
    content: '',
    timestamp: 2,
    toolCall: {
      id: 'call-spawn',
      name: 'spawn_agent',
      args: {
        parallel: true,
        agents: [{ name: MINUTES, role: 'explore', task: '整理会议纪要' }, { name: DECK, role: 'coder', task: '做演示稿' }],
      },
      success: false,
      result: 'Parallel execution failed: 1 errors. 1/2 agents succeeded in 102.8s (1.2x speedup)',
      metadata: { helperOutcomes: outcomes },
    },
  } as unknown as TraceNode;
}

function readNode(): TraceNode {
  return {
    id: 'node-read',
    type: 'tool_call',
    content: '',
    timestamp: 1,
    toolCall: {
      id: 'call-read',
      name: 'Read',
      args: { file_path: '/work/notes.md' },
      success: true,
      result: '会议记录全文',
    },
  } as unknown as TraceNode;
}

function failedBashNode(): TraceNode {
  return {
    id: 'node-bash-fail',
    type: 'tool_call',
    content: '',
    timestamp: 1,
    toolCall: {
      id: 'call-bash-fail',
      name: 'Bash',
      args: { command: 'ls /missing' },
      success: false,
      result: 'Command failed with exit code 1',
    },
  } as unknown as TraceNode;
}

function dispatchFailedSpawnNode(): TraceNode {
  return {
    id: 'node-spawn-dispatch-fail',
    type: 'tool_call',
    content: '',
    timestamp: 2,
    toolCall: {
      id: 'call-spawn-dispatch-fail',
      name: 'spawn_agent',
      args: { parallel: true, agents: [{ name: MINUTES, role: 'coder', task: '整理会议纪要' }] },
      success: false,
      result: 'Failed to dispatch agent',
    },
  } as unknown as TraceNode;
}

function spawnRow(view: ReturnType<typeof render>): HTMLElement {
  const row = view.container.querySelector('[data-testid="tool-call-row-spawn_agent"]');
  if (!(row instanceof HTMLElement)) throw new Error('spawn_agent 行没有渲染');
  return row;
}

/** 展开详情里的提示框：summary 行 + detail 行（"查看原始报错"开关上面的两行）。 */
function detailBoxLines(view: ReturnType<typeof render>): string[] {
  const box = view.getByTestId('tool-raw-error-toggle').parentElement;
  if (!box) throw new Error('提示框没有渲染');
  return Array.from(box.children).slice(0, 2).map((child) => child.textContent);
}

describe('parallel helper stopped at its step limit: the card says what to ask for next', () => {
  it.each(['zh', 'en'] as const)('%s: collapsed row and expanded detail both state the limit and the next step', (language) => {
    ui.language = language;
    const copy = COPY[language];
    const view = render(<ToolStepGroup nodes={[spawnNode([MINUTES_DONE, DECK_STEP_CAP])]} sessionId="session-1" />);

    // 折叠：不用展开就看到是谁停了、为什么、下一步说什么
    expect(view.container.textContent).toContain(copy.title);
    expect(view.getByText(copy.line)).toBeTruthy();
    expect(view.queryByTestId('tool-raw-error-toggle')).toBeNull();
    // 完成的那个兄弟助手没有被读成失败
    expect(view.container.textContent).not.toContain(copy.minutesNotDone);

    // 展开：详情框里核对原因，下一步照旧给出来，不再套「可以重试一次」
    fireEvent.click(spawnRow(view));
    expect(view.getByText(copy.line)).toBeTruthy();
    expect(detailBoxLines(view)).toEqual([copy.summary, copy.nextStep]);
    expect(view.getByTestId('tool-raw-error-toggle')).toBeTruthy();
    expect(view.queryByText(copy.genericDetail)).toBeNull();
    expect(view.container.textContent).toContain(copy.title);
    expect(view.container.textContent).not.toContain(copy.minutesNotDone);
  });

  it.each(['zh', 'en'] as const)('%s: a helper spawned next to other steps shows the same line in the tool group header', (language) => {
    ui.language = language;
    const copy = COPY[language];
    const view = render(<ToolStepGroup nodes={[readNode(), spawnNode([MINUTES_DONE, DECK_STEP_CAP])]} sessionId="session-1" />);

    const groupButton = view.getByTestId('tool-group-head-label').closest('button')!;
    // 组头折叠态：步骤行藏着，组头用结构化结局而不是「派发未成功」，副行点名停下的助手和下一步
    expect(groupButton.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByTestId('tool-call-row-spawn_agent')).toBeNull();
    expect(view.getByTestId('tool-group-head-label').textContent).toContain(copy.title);
    expect(view.getByTestId('tool-group-head-label').textContent).not.toContain(copy.badDispatchHeader);
    expect(view.getByText(copy.line)).toBeTruthy();
    expect(view.container.textContent).not.toContain(copy.minutesNotDone);

    // 组展开：助手行带标题（谁完成、谁没完成）和同一句原因
    fireEvent.click(groupButton);
    expect(view.getAllByText(copy.line)).toHaveLength(2);
    expect(view.container.textContent).toContain(copy.title);

    // 再点开助手行：详情框是同一份原因和下一步
    fireEvent.click(spawnRow(view));
    expect(detailBoxLines(view)).toEqual([copy.summary, copy.nextStep]);
    expect(view.queryByText(copy.genericDetail)).toBeNull();
  });

  it.each(['zh', 'en'] as const)('%s: collapsed group with another unhandled failure still surfaces helper outcomes, step limit, and next step', (language) => {
    ui.language = language;
    const copy = COPY[language];
    const view = render(
      <ToolStepGroup
        nodes={[readNode(), failedBashNode(), spawnNode([MINUTES_DONE, DECK_STEP_CAP])]}
        sessionId="session-1"
      />,
    );

    const groupButton = view.getByTestId('tool-group-head-label').closest('button')!;
    // 折叠态：不用展开就能看到结构化结局（不写派发未成功）+ 步数上限原因与下一步
    expect(groupButton.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByTestId('tool-call-row-spawn_agent')).toBeNull();
    expect(view.getByTestId('tool-group-head-label').textContent).toContain(copy.title);
    expect(view.getByTestId('tool-group-head-label').textContent).not.toContain(copy.badDispatchHeader);
    expect(groupButton.textContent).toContain(copy.twoFailed);
    expect(groupButton.textContent).toContain(copy.line);
    expect(view.container.textContent).not.toContain(copy.minutesNotDone);

    // 展开组：两条失败调用都在，助手行和详情都给出同一份上限与下一步
    fireEvent.click(groupButton);
    expect(groupButton.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.querySelector('[data-testid="tool-call-row-Bash"]')).toBeTruthy();
    expect(spawnRow(view).textContent).toContain(copy.title);

    fireEvent.click(spawnRow(view));
    expect(detailBoxLines(view)).toEqual([copy.summary, copy.nextStep]);
    expect(view.queryByText(copy.genericDetail)).toBeNull();
    expect(view.getByTestId('tool-raw-error-toggle')).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)('%s: grouped failures without a step-cap helper keep count-only subtitle and true dispatch failures keep dispatch copy', (language) => {
    ui.language = language;
    const copy = COPY[language];

    // 另一条未恢复失败 + 助手因超时（非步数上限）未完成：组头仍用结构化结局，副行保持 N 失败，不带步数上限下一步
    const timeoutView = render(
      <ToolStepGroup
        nodes={[failedBashNode(), spawnNode([MINUTES_DONE, { name: DECK, success: false, failureCode: 'timeout' }])]}
        sessionId="session-1"
      />,
    );
    const timeoutButton = timeoutView.getByTestId('tool-group-head-label').closest('button')!;
    expect(timeoutButton.getAttribute('aria-expanded')).toBe('false');
    expect(timeoutView.getByTestId('tool-group-head-label').textContent).toContain(copy.title);
    expect(timeoutView.getByTestId('tool-group-head-label').textContent).not.toContain(copy.badDispatchHeader);
    expect(timeoutView.getByText(copy.twoFailed)).toBeTruthy();
    expect(timeoutView.container.textContent).not.toContain(copy.nextStep);
    cleanup();

    // 真正派发失败（没有 helperOutcomes）：组头保留「派发 1 次代理任务未成功 / Could not dispatch 1 agent task」
    const dispatchView = render(
      <ToolStepGroup
        nodes={[readNode(), dispatchFailedSpawnNode()]}
        sessionId="session-1"
      />,
    );
    expect(dispatchView.getByTestId('tool-group-head-label').textContent).toContain(copy.badDispatchHeader);
    expect(dispatchView.container.textContent).not.toContain(copy.nextStep);
  });

  it.each([
    ['zh', 'minutes timed out + deck hit the step limit', [MINUTES_TIMEOUT, DECK_STEP_CAP], 'minutesTimeout', 'deckBare'],
    ['en', 'minutes timed out + deck hit the step limit', [MINUTES_TIMEOUT, DECK_STEP_CAP], 'minutesTimeout', 'deckBare'],
    ['zh', 'both hit the step limit', [MINUTES_STEP_CAP, DECK_STEP_CAP], 'minutesBare', 'deckBare'],
    ['en', 'both hit the step limit', [MINUTES_STEP_CAP, DECK_STEP_CAP], 'minutesBare', 'deckBare'],
  ] as const)('%s: several helpers did not finish (%s) — each is named with its own reason, the next step comes once', (language, _label, outcomes, first, second) => {
    ui.language = language;
    const copy = COPY[language];
    const reasons = `${copy[first]}${language === 'zh' ? '；' : '; '}${copy[second]}`;
    const view = render(<ToolStepGroup nodes={[spawnNode([...outcomes])]} sessionId="session-1" />);

    const line = view.getByText(`${reasons}${language === 'zh' ? '。' : '. '}${copy.nextStep}`);
    expect(line.textContent?.split(copy.nextStep)).toHaveLength(2);
    fireEvent.click(spawnRow(view));
    expect(detailBoxLines(view)).toEqual([reasons, copy.nextStep]);
  });

  it.each([
    ['zh', 'timeout'],
    ['en', 'timeout'],
    ['zh', 'budget-exhausted'],
    ['en', 'budget-exhausted'],
    ['zh', 'weird-internal-state'],
    ['en', 'weird-internal-state'],
  ] as const)('%s: a helper that stopped for another reason (%s) keeps its existing copy', (language, failureCode) => {
    ui.language = language;
    const copy = COPY[language];
    const view = render(<ToolStepGroup nodes={[spawnNode([MINUTES_DONE, { name: DECK, success: false, failureCode }])]} sessionId="session-1" />);

    expect(view.getByText(copy.otherReasons[failureCode]).textContent).toBe(copy.otherReasons[failureCode]);
    expect(view.container.textContent).not.toContain(copy.nextStep);

    // 展开详情保持原样：通用「可以重试一次」，不带上步数上限的下一步
    fireEvent.click(spawnRow(view));
    expect(view.getByText(copy.genericDetail)).toBeTruthy();
    expect(view.container.textContent).not.toContain(copy.nextStep);
    expect(view.container.textContent).not.toContain(failureCode);
  });

  it('the step-cap failure state itself is unchanged', () => {
    // 助手的失败码仍归到步数上限这个结局
    expect(resolveToolTerminalOutcomeKey({ result: { toolCallId: 'helper', success: false, metadata: { failureCode: AgentFailureCode.StepCapReached } } })).toBe('failed-step-cap');
    // 共用的那句步数上限原因（单发助手、后台任务、检查器徽章都在用）逐字不变
    expect(agentFailureCopy(AgentFailureCode.StepCapReached, zh)).toBe('这次任务做到步数上限，已停下');
    expect(agentFailureCopy(AgentFailureCode.StepCapReached, en)).toBe('This task reached its step limit and stopped');

    // 单发助手撞上限（没有并行结局）只说原因，不带上并行助手的下一步
    const single: TraceNode = {
      id: 'node-single',
      type: 'tool_call',
      content: '',
      timestamp: 1,
      toolCall: {
        id: 'call-single',
        name: 'Task',
        arguments: { description: '做演示稿' },
        success: false,
        result: 'Max iterations reached',
        metadata: { failureCode: AgentFailureCode.StepCapReached },
      },
    } as unknown as TraceNode;
    const view = render(<ToolStepGroup nodes={[single]} sessionId="session-1" />);
    expect(view.getByText('这次任务做到步数上限，已停下')).toBeTruthy();
    expect(view.container.textContent).not.toContain(COPY.zh.nextStep);
  });
});
