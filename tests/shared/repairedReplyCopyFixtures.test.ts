import { describe, expect, it } from 'vitest';
import { en, zh } from '../../src/renderer/i18n';
import {
  humanizeToolError,
  humanizeToolFailureReason,
} from '../../src/renderer/utils/toolExecutionPresentation';
import { createHostReason, HostReasonCode } from '../../src/shared/contract/permission';
import { buildBackgroundTaskOverflowQuestion } from '../../src/shared/i18n/backgroundTaskOverflow';
import { FOREIGN_SLOT_DENIAL_ZH } from '../../src/shared/i18n/foreignSlotDenial';
import {
  describeSessionTaskSlotRecovery,
  formatSessionTaskApprovalWaitFailure,
  formatSessionTaskSlotRecoveryDetail,
} from '../../src/shared/i18n/sessionTaskSlot';
import { formatDelegateTaskReceipt } from '../../src/shared/i18n/sessionTaskStatus';
import { detectReplyEgressLeaks } from '../../src/shared/replyEgressLeakDetect';

const cases = [
  {
    locale: 'zh', t: zh, user: '帮我把会议笔记整理成周报', task: '整理周报',
    banned: /运行槽|槽位|工具面|终态|lane|占位|running|accepted|Explorer/i,
  },
  {
    locale: 'en', t: en, user: 'Turn the meeting notes into a weekly report', task: 'Write the weekly report',
    banned: /\b(?:lane|slot|placeholder|Explorer|accepted|terminal state)\b/i,
  },
] as const;

describe.each(cases)('repaired reply copy ($locale)', ({ locale, t, user, task, banned }) => {
  function checkCopy(text: string, reason: RegExp, nextStep: RegExp) {
    expect(detectReplyEgressLeaks(text, user).categories, text).not.toContain('mechanism_talk');
    expect(text).not.toMatch(banned);
    expect(text).toMatch(reason);
    expect(text).toMatch(nextStep);
  }

  it('scene 1: timeout card explains the stalled task and offers retry', () => {
    const text = formatSessionTaskSlotRecoveryDetail({ locale, taskLabel: task, occupiedMs: 7_200_000 });
    checkCopy(text, /没有进展|made no progress/, /可以重试|You can retry it/);
  });

  it('scene 2: screen, spoken and approval-wait recovery lines explain the wait and offer retry', () => {
    const { screen, spoken } = describeSessionTaskSlotRecovery(locale);
    for (const text of [screen, spoken]) {
      checkCopy(text, /长时间没有回报结束状态|made no progress for a long time/, /请重试|Please retry/);
    }
    const approval = formatSessionTaskApprovalWaitFailure({ locale, waitMs: 7_200_000 });
    checkCopy(approval, /等待你的批准已超过|waited more than .* for your approval/, /可重试|You can retry it/);
  });

  it('scene 3: sub-task denial row explains the limit and offers chat as the next step', () => {
    // The executor's subagent-policy test pins the error and host reason carried by this result.
    const error = 'This background task cannot do this step. Do not retry it; report plainly what was not done and the next step.';
    const text = humanizeToolFailureReason({
      name: 'Read',
      result: {
        toolCallId: 'subtask-denial',
        success: false,
        error,
        metadata: { hostReason: createHostReason(HostReasonCode.SubagentStepDenied, error) },
      },
    }, t);
    checkCopy(text, /后台任务不能执行这一步|background task cannot do this step/, /在聊天里请 Neo|ask Neo to do it in the chat/);
    expect(text).toMatch(/跳过这一步，并告诉你哪些事没做|skip this step and tell you what was left undone/);
    expect(text).not.toContain('Do not retry it');
  });

  it('scene 4: isolated-copy failures explain what failed and offer a way to continue', () => {
    const noRepo = humanizeToolError(undefined, 'delegate_task', t, { code: 'WORKTREE_NO_REPO' });
    const createFailed = humanizeToolError(undefined, 'delegate_task', t, { code: 'WORKTREE_CREATE_FAILED' });
    expect(noRepo?.detail).toBeTruthy();
    expect(createFailed?.detail).toBeTruthy();
    checkCopy(
      [noRepo?.summary, noRepo?.detail].join(' '),
      /文件夹不是 git 仓库|folder is not a git repository/,
      /请改在 git 仓库里做这件事|Do this work in a git repository/,
    );
    checkCopy(
      [createFailed?.summary, createFailed?.detail].join(' '),
      /没能为子任务建隔离副本|Couldn't create an isolated copy for the subtask/,
      /可用的 git 仓库后重试|usable git repository and try again/,
    );
  });

  it('scene 5: overflow questions and unanswered fallback explain capacity and offer queuing', () => {
    const withoutReplace = buildBackgroundTaskOverflowQuestion({ locale, shortName: task, replaceableNames: [] });
    const withReplace = buildBackgroundTaskOverflowQuestion({
      locale, shortName: task, replaceableNames: [locale === 'zh' ? '整理照片' : 'Organize photos'],
    });
    for (const card of [withoutReplace, withReplace]) {
      checkCopy(card.question, /后台同时能做的任务已经满了|Only so many background tasks can run at once/, /排队等前面的做完|wait until an earlier one finishes/);
      expect(card.queueLabel).toMatch(/排队|^Queue$/);
      checkCopy(card.unansweredFallback, /后台同时能做的任务已经满了|Background work is already full/, /请回复“排队”|reply "Queue"/);
    }
    expect(withReplace.question).toMatch(/换掉一件正在做的|replace one that is running/);
    expect(withoutReplace.question).toMatch(/先不做|not start now/);
  });

  it('scene 6: cross-directory denial row explains why reading failed and offers help', () => {
    const text = humanizeToolFailureReason({
      name: 'Read',
      result: { toolCallId: 'foreign-data-denial', success: false, userMessage: FOREIGN_SLOT_DENIAL_ZH },
    }, t);
    checkCopy(text, /独立数据目录，当前不能直接读取|separate Neo data directory and cannot be read/, /直接告诉 Neo 你想找什么|tell Neo what you are looking for/);
  });

  it('scene 7: in-progress receipts explain the task status and say where the result will appear', () => {
    const input = { shortName: task, status: 'running', attempt: 1 };
    const existing = formatDelegateTaskReceipt(locale, { ...input, outcome: 'already_running' });
    const started = formatDelegateTaskReceipt(locale, { ...input, outcome: 'started' });
    const nextStep = /在这里告诉你结果|report the result here/;
    checkCopy(existing, /还在做|is still in progress/, nextStep);
    checkCopy(started, /已开始，尚未完成|has started and is not finished yet/, nextStep);
  });
});
