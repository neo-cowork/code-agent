// ============================================================================
// GoalNoticeMessage - /goal 生命周期通知卡片
// ============================================================================
// 渲染宿主落库的目标卡片行（metadata.goalNotice）：开启目标 / 目标已完成 / 目标已中止。
// 卡片内容随消息的 metadata 传来，这里按 kind 出不同样式（参考 SkillStatusMessage）。
// ============================================================================

import React, { useCallback } from 'react';
import { Target, CheckCircle2, AlertTriangle, MessageSquarePlus, RotateCcw, Shield, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useI18n } from '../../../../hooks/useI18n';
import type { Translations } from '../../../../i18n';
import { HostReasonCode } from '@shared/contract';
import { useComposerStore } from '../../../../stores/composerStore';
import { parseGoalNoticeMessageId } from '@shared/contract/message';
import type { GoalNoticePayload } from '../goalNotice';
import { resolveHostReasonCopy } from '../../../../utils/hostReasonPresentation';
import { useMessageActionStore } from '../../../../stores/messageActionStore';
import { useSessionStore } from '../../../../stores/sessionStore';

export interface GoalNoticeMessageProps {
  notice: GoalNoticePayload;
  messageId?: string;
  sessionId?: string;
}

/**
 * 中止卡只存稳定原因码：原因与建议按当前界面语言现取，所以切换语言后重开会话也是新语言。
 */
function abortCopy(notice: GoalNoticePayload, t: Translations): { reason: string; suggestion?: string } {
  const copy = notice.reasonCode === undefined
    ? undefined
    : resolveHostReasonCopy({ code: notice.reasonCode, modelText: '' }, t);
  return {
    reason: copy?.summary ?? t.agentError.categories.generic.title,
    suggestion: copy?.detail ?? t.agentError.categories.generic.suggestion,
  };
}

const ACTION_BUTTON_CLASS =
  'flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800/60 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-700 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50';

/** 把 ms 格式化成 "Xm Ys" / "Ys" */
function formatDuration(ms?: number): string | null {
  if (ms == null || ms < 0) return null;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${s}s`;
}

/** 完成时的元信息行（耗时 · 轮次 · token）；中止卡不渲染技术计数。 */
function MetaLine({ notice }: { notice: GoalNoticePayload }) {
  const { t } = useI18n();
  const parts: string[] = [];
  const dur = formatDuration(notice.durationMs);
  if (dur) parts.push(`${t.goalNotice.durationPrefix}${dur}`);
  if (notice.turns != null) parts.push(`${notice.turns}${t.goalNotice.turnsSuffix}`);
  if (notice.tokensUsed != null) parts.push(`${notice.tokensUsed.toLocaleString()} token`);
  if (parts.length === 0) return null;
  return <span className="text-[11px] text-zinc-500">{parts.join(' · ')}</span>;
}

function VerificationCardLine({ notice }: { notice: GoalNoticePayload }) {
  const { t } = useI18n();
  const status = notice.verificationCard?.status;
  const { Icon, tone, message } = status === 'passed'
    ? { Icon: ShieldCheck, tone: 'text-badge-success/90', message: t.goalNotice.checkPassed }
    : status === 'failed'
      ? { Icon: ShieldAlert, tone: 'text-badge-danger/90', message: t.goalNotice.checkFailed }
      : { Icon: Shield, tone: 'text-zinc-400', message: t.goalNotice.checkNotRun };
  return (
    <div className={`mt-1 flex items-center gap-1.5 pl-6 text-[11px] ${tone}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function releaseCopy(code: GoalNoticePayload['reasonCode'], t: Translations) {
  const { goalFollowUp, hostReasons } = t.agentError;
  switch (code) {
    case HostReasonCode.GoalReleasedCheckUnavailable:
      return { action: goalFollowUp.check };
    case HostReasonCode.GoalReleasedCheckFailed:
      return { action: goalFollowUp.fix };
    case HostReasonCode.GoalReleasedReviewUnavailable:
      return { action: goalFollowUp.check, reason: hostReasons[code] };
    case HostReasonCode.GoalReleasedReviewFailed:
    case HostReasonCode.GoalReleasedFileUnfixed:
      return { action: goalFollowUp.fix, reason: hostReasons[code] };
  }
}

function VerificationDetails({ notice, isRunning }: { notice: GoalNoticePayload; isRunning: boolean }) {
  const { t } = useI18n();
  if (!notice.degraded) return <VerificationCardLine notice={notice} />;
  const copy = releaseCopy(notice.reasonCode, t);
  return (
    <>
      <div className="pl-6 flex flex-col gap-0.5">
        <span className="inline-flex w-fit items-center rounded-sm bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-badge-warning/80">
          {t.goalNotice.degradedBadge}
        </span>
        {copy?.reason && (
          <>
            <span className="text-xs text-zinc-300">{copy.reason.summary}</span>
            <span className="text-[11px] text-zinc-400">{copy.reason.detail}</span>
          </>
        )}
      </div>
      <VerificationCardLine notice={notice} />
      {copy && (
        <div className="mt-1.5 pl-6">
          <button /* ds-allow:button: compact goal receipt action */
            type="button"
            className={ACTION_BUTTON_CLASS}
            disabled={isRunning}
            onClick={() => useComposerStore.getState().setPendingComposerPrefill({ text: copy.action.prompt })}
          >
            <MessageSquarePlus className="h-3 w-3" />
            {copy.action.label}
          </button>
        </div>
      )}
    </>
  );
}

export const GoalNoticeMessage: React.FC<GoalNoticeMessageProps> = ({ notice, messageId, sessionId }) => {
  const { t } = useI18n();
  const isRunning = useSessionStore((state) => (
    sessionId ? state.runningSessionIds.has(sessionId) : false
  ));
  // 重试的是开启这个目标的那句话，回执的 id 里带着它。不能从回执往回找最近一问：目标执行中可能
  // 补充过别的话。认不出是哪句（分支会话里复制来的回执）或它已被手动压缩掉时，重试不可用。
  const retryTargetId = messageId ? parseGoalNoticeMessageId(messageId)?.openingMessageId : undefined;
  const canRetry = useSessionStore((state) => state.messages.some((message) => message.id === retryTargetId));
  const handleRetry = useCallback(() => {
    if (retryTargetId) useMessageActionStore.getState().regenerateMessage(retryTargetId);
  }, [retryTargetId]);
  const handleNewSession = useCallback(() => {
    void useSessionStore.getState().createSession();
  }, []);
  if (notice.kind === 'start') {
    return (
      <div className="goal-notice my-1 flex items-center gap-2 rounded-md border border-badge-info/30 bg-sky-500/5 px-3 py-2 text-sm">
        <Target className="h-4 w-4 flex-shrink-0 text-badge-info" />
        <span className="text-zinc-300">
          {t.goalNotice.startPrefix}<span className="font-medium text-zinc-100">{notice.goal}</span>
        </span>
      </div>
    );
  }

  if (notice.kind === 'met') {
    return (
      <div className="goal-notice my-1 flex flex-col gap-0.5 rounded-md border border-badge-success/30 bg-emerald-500/5 px-3 py-2 text-sm">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-badge-success" />
          <span className="text-zinc-300">
            {t.goalNotice.metPrefix}<span className="font-medium text-zinc-100">{notice.goal}</span>
          </span>
        </div>
        <div className="pl-6">
          <MetaLine notice={notice} />
        </div>
        <VerificationDetails notice={notice} isRunning={isRunning} />
      </div>
    );
  }

  // aborted
  const aborted = abortCopy(notice, t);
  return (
    <div className="goal-notice my-1 flex flex-col gap-0.5 rounded-md border border-badge-warning/30 bg-amber-500/5 px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 flex-shrink-0 text-badge-warning" />
        <span className="font-medium text-zinc-100">
          {t.goalNotice.abortedPrefix}{aborted.reason}
        </span>
      </div>
      {aborted.suggestion && (
        <div className="pl-6 text-[11px] leading-relaxed text-badge-warning/80">
          {aborted.suggestion}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-6">
        <button /* ds-allow:button: goal 中止卡的紧凑操作行沿用 AgentErrorCard 小按钮 */
          type="button"
          onClick={handleRetry}
          disabled={!canRetry || isRunning}
          className={ACTION_BUTTON_CLASS}
        >
          <RotateCcw className="h-3 w-3" />
          {t.agentError.actions.retry}
        </button>
        <button /* ds-allow:button: goal 中止卡的紧凑操作行沿用 AgentErrorCard 小按钮 */
          type="button"
          onClick={handleNewSession}
          className={ACTION_BUTTON_CLASS}
        >
          <MessageSquarePlus className="h-3 w-3" />
          {t.agentError.actions.newSession}
        </button>
      </div>
    </div>
  );
};
