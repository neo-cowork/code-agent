// 助手自报 failed / partial（结构化 outcome）时：任务卡、成员栏行、后台任务面板行一律「没做完」，
// 折叠面只有一句本界面语言的话；它名下被掩盖退出码的 Bash 行也不报完成。
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract';
import type { AgentTreeNode } from '../../../src/shared/contract/agentTree';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { getSystemPromptHint, withAutomationPromptTimeoutHint } from '../../../src/shared/i18n/sessionTaskSlot';
import { formatMailSendBlockedReceipt } from '../../../src/shared/constants/sessionCommandCenter';
import { en } from '../../../src/renderer/i18n/en';
import { languages } from '../../../src/renderer/i18n';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { backgroundTaskFailureCopy, notDoneOutcome } from '../../../src/renderer/utils/agentFailureCopy';
import { buildAgentRows } from '../../../src/renderer/utils/agentRows';

afterEach(() => useAppStore.setState({ language: 'zh' }));

const RAW = /cp |No such file|exit|\/Users\/|COMMAND_FAILED/;

function helperTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1', sessionId: 'session-1', source: 'session_command_center', title: '把报告复制到归档文件夹',
    status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    failure: {
      message: '这个后台任务没有做完：中间有一步没做成。补上缺少的内容后，可以让我再试一次。',
      reason: 'session_command_task_failed',
      outcome: { status: 'failed', reason: 'cp: /Users/x/missing-report.txt: No such file or directory' },
    },
    progress: { bashSteps: [{ command: 'cp missing-report.txt archive/; echo "---exit:$?---"', callId: 'call-cp' }] },
    ...overrides,
  };
}

const delegateCall: ToolCall = {
  id: 'call-delegate', name: 'delegate_task', arguments: { title: '把报告复制到归档文件夹' },
  result: {
    toolCallId: 'call-delegate', success: true, output: 'started',
    metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'task-1', shortName: '归档', status: 'running' }] } },
  },
};

describe('helper reported not done', () => {
  it('strips emphasis from the failure summary fallback in cards and background rows', () => {
    const task = helperTask({ failure: undefined, summary: '**Deliverable:** __incomplete__' });
    expect(deriveDelegationPresentation(delegateCall, [task], [], zh)?.failure).toBe('Deliverable: incomplete');
    expect(buildAgentRows({ members: [], nodes: [], tasks: [task] })[0].failureReason).toBe('Deliverable: incomplete');
  });

  it.each([
    ['zh', zh], ['en', en],
  ] as const)('task card, panel row and failure copy say not done in %s without raw internals', (language, t) => {
    useAppStore.setState({ language });
    const task = helperTask();
    const card = deriveDelegationPresentation(delegateCall, [task], [], t);
    expect(card?.state).toBe('failed');
    expect(card?.failure).toBe(t.backgroundPanel.helperNotDone.failed);
    const [row] = buildAgentRows({ members: [], nodes: [], tasks: [task] });
    expect(row.status).toBe('failed');
    expect(row.failureReason).toBe(t.backgroundPanel.helperNotDone.failed);
    for (const collapsed of [card?.failure, row.failureReason, row.name, card?.title]) expect(collapsed).not.toMatch(RAW);
    expect(backgroundTaskFailureCopy(task, t)).toBe(t.backgroundPanel.helperNotDone.failed);
  });

  it.each([
    ['zh', zh, '工作目录里没有 missing-report.txt 这个文件，复制这一步没有做成', '这个后台任务没有做完：工作目录里没有 missing-report.txt 这个文件，复制这一步没有做成。补上缺少的内容后，可以让我再试一次。'],
    ['en', en, 'missing-report.txt is not in the workspace, so the copy step did not run', 'This background task is not done: missing-report.txt is not in the workspace, so the copy step did not run. Add what is missing and I can try again.'],
  ] as const)('a safe helper reason names the failed step on card, rail and panel row in %s', (language, t, reason, sentence) => {
    useAppStore.setState({ language });
    const task = helperTask({ failure: { message: 'x', outcome: { status: 'failed', reason } } });
    expect(deriveDelegationPresentation(delegateCall, [task], [], t)?.failure).toBe(sentence);
    const [row] = buildAgentRows({ members: [], nodes: [], tasks: [task] });
    expect(row.failureReason).toBe(sentence);
    expect(backgroundTaskFailureCopy(task, t)).toBe(sentence);
  });

  it('a reason in the wrong language or with raw command / stderr falls back to the generic sentence', () => {
    for (const reason of ['源文件不存在', 'cp missing-report.txt archive/ failed', 'No such file or directory']) {
      expect(backgroundTaskFailureCopy(helperTask({ failure: { message: 'x', outcome: { status: 'failed', reason } } }), en))
        .toBe(en.backgroundPanel.helperNotDone.failed);
    }
    expect(backgroundTaskFailureCopy(helperTask({ failure: { message: 'x', outcome: { status: 'failed', reason: 'The source file is missing' } } }), zh))
      .toBe(zh.backgroundPanel.helperNotDone.failed);
  });

  it('partial uses the partial sentence', () => {
    const task = helperTask({ failure: { message: 'x', outcome: { status: 'partial' } } });
    expect(backgroundTaskFailureCopy(task, zh)).toBe(zh.backgroundPanel.helperNotDone.partial);
    expect(backgroundTaskFailureCopy(task, en)).toBe(en.backgroundPanel.helperNotDone.partial);
  });

  // 宿主已有更具体的判决（等不到批准 / 工具连续出错）时助手也自报了 failed：折叠句由宿主判决决定，
  // 不被「补上缺少的内容后再试」那句通用话盖掉——用户要做的是去批准，不是补内容。
  it.each([
    ['approval_timeout', 'zh', '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。'],
    ['approval_timeout', 'en', 'The background task could not finish: an action that needed your approval was never approved, so it stopped.'],
    ['repair_exhausted', 'zh', '后台任务没能完成：它调用的工具连续出错，已停止。'],
    ['repair_exhausted', 'en', 'The background task could not finish: a tool it used kept failing, so it stopped.'],
  ] as const)('a host verdict (%s) keeps its own sentence on card, rail and panel row in %s', (verdict, language, sentence) => {
    useAppStore.setState({ language });
    const t = languages[language];
    const task = helperTask({
      failure: { message: sentence, reason: 'session_command_task_failed', outcome: { status: 'failed', reason: '没批准' }, verdict },
    });
    const card = deriveDelegationPresentation(delegateCall, [task], [], t);
    expect(card?.state).toBe('failed');
    expect(card?.failure).toBe(sentence);
    const [row] = buildAgentRows({ members: [], nodes: [], tasks: [task] });
    expect(row.status).toBe('failed');
    expect(row.failureReason).toBe(sentence);
    expect(backgroundTaskFailureCopy(task, t)).toBe(sentence);
    for (const collapsed of [card?.failure, row.failureReason]) {
      expect(collapsed).not.toMatch(/补上缺少的内容|Add what is missing/);
      // the helper wrote its reason in Chinese; none of it may reach the English UI
      if (language === 'en') expect(collapsed).not.toMatch(/[一-鿿]/);
    }
  });

  it.each([false, true])('keeps and localizes the host dismiss hint ahead of host verdict copy (outcome: %s)', (hasOutcome) => {
    const verdictCopy = 'The background task could not finish: a tool it used kept failing, so it stopped.';
    const task = helperTask({
      failure: {
        message: withAutomationPromptTimeoutHint('宿主失败原因', 'zh', true),
        verdict: 'repair_exhausted',
        ...(hasOutcome ? { outcome: { status: 'failed' as const } } : {}),
      },
    });
    const card = deriveDelegationPresentation(delegateCall, [task], [], en);
    expect(card?.failure).toContain(getSystemPromptHint('en'));
    expect(card?.failure).toContain(verdictCopy);
    expect(card?.failure).not.toMatch(/[一-鿿]/);
  });

  it('with a host verdict the helper-owned shell row is still not done: the helper did report failed', () => {
    const task = helperTask({
      failure: { message: 'x', outcome: { status: 'failed', reason: '没批准' }, verdict: 'approval_timeout' },
    });
    const shell: Task = {
      id: 'shell:7', sessionId: 'session-1', source: 'shell', title: 'cp', status: 'completed', toolCallId: 'call-cp',
      createdAt: 1, updatedAt: 2, events: [], outputRefs: [], metadata: { exitCode: 0 },
    };
    const rows = buildAgentRows({ members: [], nodes: [], tasks: [task, shell] });
    expect(rows.find((row) => row.key === 'task-1')?.failureReason).toBe('后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。');
    expect(rows.find((row) => row.key === 'shell:7')?.status).toBe('failed');
  });

  it('a verdict alone (no helper report) is not read as a helper-reported not-done', () => {
    const task = helperTask({ failure: { message: 'x', verdict: 'approval_timeout' } });
    expect(notDoneOutcome(task)).toBeUndefined();
    expect(backgroundTaskFailureCopy(task, en)).toBe('The background task could not finish: an action that needed your approval was never approved, so it stopped.');
  });

  it('member rail: a linked agent node that says completed is overridden to failed', () => {
    const node: AgentTreeNode = {
      id: 'task-1', role: '归档', status: 'completed', statusLabel: '已完成',
      children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [], sources: ['backgroundRegistry'],
    };
    const [row] = buildAgentRows({ members: [], nodes: [node], tasks: [helperTask()] });
    expect(row.status).toBe('failed');
    expect(row.failureReason).toBe(zh.backgroundPanel.helperNotDone.failed);
    expect(row.stoppable).toBe(false);
  });

  it('masked exit: the helper-owned shell row (toolCallId = helper bashSteps callId) does not show done', () => {
    const shell: Task = {
      id: 'shell:7', sessionId: 'session-1', source: 'shell', title: 'cp', status: 'completed', toolCallId: 'call-cp',
      createdAt: 1, updatedAt: 2, events: [], outputRefs: [], metadata: { exitCode: 0 },
    };
    const other: Task = { ...shell, id: 'shell:8', toolCallId: 'call-other' };
    const rows = buildAgentRows({ members: [], nodes: [], tasks: [helperTask(), shell, other] });
    expect(rows.find((row) => row.key === 'shell:7')?.status).toBe('failed');
    expect(rows.find((row) => row.key === 'shell:7')?.failureReason).toBe(zh.backgroundPanel.shellOfNotDoneTask);
    expect(rows.find((row) => row.key === 'shell:7')?.task?.metadata?.exitCode).toBe(0);
    expect(rows.find((row) => row.key === 'shell:8')?.status).toBe('done');
  });

  it('no outcome field: a completed helper stays done, never guessed from text', () => {
    const task = helperTask({ status: 'completed', failure: undefined, summary: 'The copy did not happen.' });
    const [row] = buildAgentRows({ members: [], nodes: [], tasks: [task] });
    expect(row.status).toBe('done');
  });
});

// N-CONNECTOR-PRESET-BLOCK-EXPLAIN r1：发信被拦的判决有三种说法（连接器开关·聊天 / 连接器开关·定时任务 / 其他规则）。
// 任务卡、面板行和失败说明都按宿主写下的那句取同一说法，再换成界面语言；不能一律回到某一种。
describe('host verdict mail_send_blocked', () => {
  it.each(['chat', 'unattended', 'rule'] as const)('%s: a Chinese host sentence shows as the same sentence in English on the card, the panel row and the failure copy', (by) => {
    useAppStore.setState({ language: 'en' });
    const task = helperTask({ failure: { message: formatMailSendBlockedReceipt('zh', by), reason: 'session_command_task_failed', verdict: 'mail_send_blocked' } });
    const sentence = formatMailSendBlockedReceipt('en', by);
    expect(backgroundTaskFailureCopy(task, en)).toBe(sentence);
    expect(deriveDelegationPresentation(delegateCall, [task], [], en)?.failure).toBe(sentence);
    expect(buildAgentRows({ members: [], nodes: [], tasks: [task] })[0].failureReason).toBe(sentence);
    expect(backgroundTaskFailureCopy(task, zh)).toBe(formatMailSendBlockedReceipt('zh', by));
  });

  it('another user rule never reads as the Connectors switch', () => {
    const task = helperTask({ failure: { message: formatMailSendBlockedReceipt('zh', 'rule'), verdict: 'mail_send_blocked' } });
    expect(backgroundTaskFailureCopy(task, en)).toBe('The email was not sent: one of your permission rules blocks sending mail. To send it, first edit or remove that rule under Settings → Permissions & security.');
    expect(backgroundTaskFailureCopy(task, zh)).not.toMatch(/能力中心|「阻止」/);
  });
});
