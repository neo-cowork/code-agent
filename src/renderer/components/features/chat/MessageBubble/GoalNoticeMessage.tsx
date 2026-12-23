// ============================================================================
// GoalNoticeMessage - /goal 生命周期通知卡片
// ============================================================================
// 渲染 source='goal' 的消息：开启目标 / 目标已完成 / 目标已中止。
// content 由 goalNotice.ts 编码，这里解析后按 kind 出不同样式（参考 SkillStatusMessage）。
// ============================================================================

import React, { useCallback } from 'react';
import { Target, CheckCircle2, AlertTriangle, MessageSquarePlus, RotateCcw, Shield, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useI18n } from '../../../../hooks/useI18n';
import { parseGoalNotice, type GoalNoticePayload } from '../goalNotice';
import { useMessageActionStore } from '../../../../stores/messageActionStore';
import { useSessionStore } from '../../../../stores/sessionStore';

export interface GoalNoticeMessageProps {
  content: string;
  messageId?: string;
  sessionId?: string;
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
  const card = notice.verificationCard;
  if (!card) return null;

  const { Icon, tone, message } = card.status === 'passed'
    ? { Icon: ShieldCheck, tone: 'text-badge-success/90', message: t.goalNotice.checkPassed }
    : card.status === 'failed'
      ? { Icon: ShieldAlert, tone: 'text-badge-danger/90', message: t.goalNotice.checkFailed }
      : { Icon: Shield, tone: 'text-zinc-400', message: t.goalNotice.checkNotRun };
  return (
    <div className={`mt-1 flex items-center gap-1.5 pl-6 text-[11px] ${tone}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

/** 到限放行的安静降级标识：小字徽标，不抢完成卡的主视觉 */
function DegradedBadge({ notice }: { notice: GoalNoticePayload }) {
  const { t } = useI18n();
  if (!notice.degraded) return null;
  // Gate 1 reasons can include raw commands and process output.
  const card = notice.verificationCard;
  const commandFailure = card?.status === 'failed'
    || (card?.status === 'not_run' && (card.commands?.length ?? 0) > 0);
  return (
    <div className="pl-6 flex flex-col gap-0.5">
      <span className="inline-flex w-fit items-center rounded-sm bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-badge-warning/80">
        {t.goalNotice.degradedBadge}
      </span>
      {!commandFailure && notice.degradedReason && (
        <span className="text-[11px] text-zinc-500">
          {t.goalNotice.degradedReasonPrefix}{notice.degradedReason}
        </span>
      )}
    </div>
  );
}

export const GoalNoticeMessage: React.FC<GoalNoticeMessageProps> = ({ content, messageId, sessionId }) => {
  const { t } = useI18n();
  const notice = parseGoalNotice(content);
  const isRunning = useSessionStore((state) => (
    sessionId ? state.runningSessionIds.has(sessionId) : false
  ));
  const handleRetry = useCallback(() => {
    if (messageId) useMessageActionStore.getState().regenerateMessage(messageId);
  }, [messageId]);
  const handleNewSession = useCallback(() => {
    void useSessionStore.getState().createSession();
  }, []);
  if (!notice) return null;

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
        <DegradedBadge notice={notice} />
        <VerificationCardLine notice={notice} />
      </div>
    );
  }

  // aborted
  return (
    <div className="goal-notice my-1 flex flex-col gap-0.5 rounded-md border border-badge-warning/30 bg-amber-500/5 px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 flex-shrink-0 text-badge-warning" />
        <span className="font-medium text-zinc-100">
          {t.goalNotice.abortedPrefix}{notice.reason}
        </span>
      </div>
      {notice.suggestion && (
        <div className="pl-6 text-[11px] leading-relaxed text-badge-warning/80">
          {notice.suggestion}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-6">
        <button /* ds-allow:button: goal 中止卡的紧凑操作行沿用 AgentErrorCard 小按钮 */
          type="button"
          onClick={handleRetry}
          disabled={!messageId || isRunning}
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
