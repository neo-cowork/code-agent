import {
  HostReasonCode,
  isHostReasonPayload,
  type HostReasonValue,
} from '@shared/contract';
import type { GoalNoticePayload } from '@shared/contract/goalNotice';
import type { Translations } from '../i18n';
import { resolveHostReasonCopy } from './hostReasonPresentation';

export interface GoalCompletePresentationData {
  status: 'met' | 'aborted';
  reason?: HostReasonValue;
  turns: number;
  tokensUsed: number;
  degraded?: boolean;
}

export interface GoalCompletePresentation {
  stateReason?: string;
  notice: GoalNoticePayload | null;
}

/**
 * Successful receipts arrive as host-owned messages. Runtime failures use the
 * accompanying error card; other aborts get a localized notice.
 */
export function projectGoalCompletePresentation(
  data: GoalCompletePresentationData,
  t: Translations,
): GoalCompletePresentation {
  if (data.status === 'met') return { notice: null };

  const copy = resolveHostReasonCopy(data.reason, t);
  const stateReason = copy?.summary;
  if (
    isHostReasonPayload(data.reason)
    && data.reason.code === HostReasonCode.GoalAbortRuntimeFailure
  ) {
    return { stateReason, notice: null };
  }

  return {
    stateReason,
    notice: {
      kind: 'aborted',
      goal: '',
      reason: stateReason ?? t.agentError.categories.generic.title,
      suggestion: copy?.detail ?? t.agentError.categories.generic.suggestion,
    },
  };
}
