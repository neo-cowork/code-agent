import { describe, expect, it } from 'vitest';
import {
  createHostReason,
  HostReasonCode,
} from '../../../src/shared/contract';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { classifyAgentError } from '../../../src/shared/utils/agentErrorClassification';
import { projectGoalCompletePresentation } from '../../../src/renderer/utils/goalCompletePresentation';

describe('goal abort 单一用户信号', () => {
  it('provider 429 只交给错误行，渲染端不再产出 goal 中止卡', () => {
    const goal = projectGoalCompletePresentation({
      status: 'aborted',
      reason: createHostReason(
        HostReasonCode.GoalAbortRuntimeFailure,
        '运行失败：Too Many Requests',
      ),
      turns: 1,
      tokensUsed: 0,
    }, zh);
    const error = classifyAgentError({
      code: 'RUN_FAILED',
      message: 'Too Many Requests',
      details: { model: 'deepseek-v4-flash' },
      goalAbort: true,
    });

    // 回执是宿主落库的 system 行；goal_complete 在渲染端只剩状态原因，没有卡片载荷。
    expect(goal).toEqual({ stateReason: '运行失败' });
    expect('notice' in goal).toBe(false);
    expect(error).toMatchObject({ category: 'rate_limited', goalAbort: true });
  });

  it('轮次到限的状态原因是一句人话，不带原串、模型、轮数或 token', () => {
    const data = {
      status: 'aborted' as const,
      reason: createHostReason(
        HostReasonCode.GoalAbortTurnLimit,
        '达到轮次上限 5，目标未达成；实际使用 deepseek-v4-flash；Too Many Requests',
      ),
      turns: 5,
      tokensUsed: 0,
    };

    expect(projectGoalCompletePresentation(data, zh)).toEqual({ stateReason: '目标还没完成，已停止继续执行' });
    expect(projectGoalCompletePresentation(data, en)).toEqual({ stateReason: 'The goal is unfinished, so execution stopped' });
  });

  it('目标完成与不带原因的中止只更新状态', () => {
    expect(projectGoalCompletePresentation({ status: 'met', turns: 1, tokensUsed: 10 }, zh)).toEqual({});
    expect(projectGoalCompletePresentation({ status: 'aborted', turns: 1, tokensUsed: 10 }, zh)).toEqual({});
  });
});
