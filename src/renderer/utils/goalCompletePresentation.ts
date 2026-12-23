import type { HostReasonValue } from '@shared/contract';
import type { Translations } from '../i18n';
import { resolveHostReasonCopy } from './hostReasonPresentation';

export interface GoalCompletePresentationData {
  status: 'met' | 'aborted';
  reason?: HostReasonValue;
  turns: number;
  tokensUsed: number;
  degraded?: boolean;
  degradedReason?: string;
}

export interface GoalCompletePresentation {
  stateReason?: string;
}

/**
 * goal_complete 在渲染端只更新目标状态：开始卡与回执都是宿主落库的 system 行，
 * 回执随 message 事件到来。运行失败由紧随其后的 AgentErrorPresentation 承接；
 * 其余中止在这里取一句人话做状态原因，原始原因、轮次和 token 都不进入。
 */
export function projectGoalCompletePresentation(
  data: GoalCompletePresentationData,
  t: Translations,
): GoalCompletePresentation {
  if (data.status === 'met') return {};
  return { stateReason: resolveHostReasonCopy(data.reason, t)?.summary };
}
