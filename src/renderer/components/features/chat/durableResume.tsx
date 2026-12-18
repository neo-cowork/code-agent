import React, { useCallback, useEffect, useRef, useState } from 'react';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../../../services/ipcService';
import { useComposerHasContent } from '../../../stores/composerContentStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { toast } from '../../../hooks/useToast';
import { useI18n } from '../../../hooks/useI18n';
import { Button } from '../../primitives/Button';
import { ConfirmDialog } from '../../composites/ConfirmDialog';
import { hasCalendarAutoRecoveryFallback } from '@shared/contract/durableRun';
import type { DurableResumeState } from '@shared/contract/session';
import { isModelEnvBlockerClass } from '@shared/contract/envAssist';
import { useEnvParkedCardOpen, useEnvTargetLabel } from '../../../hooks/useEnvParkedTarget';
import { selectComposerStatusBarActive, useComposerNoticeStore } from '../../../stores/composerNoticeStore';

type ParkedResume = {
  mode: string;
  canContinue: boolean;
  interruptCause?: string;
  quotaWait?: unknown;
  runId?: string;
  envBlocked?: DurableResumeState['envBlocked'];
};

/** 停靠待「继续」：投影可能滞后于运行态，本轮已在跑时一律让位给「停止」。quota_wait 的取消/重试只在 QuotaWaitNotice。 */
export function isParkedForUser(resume: ParkedResume | undefined, turnActive: boolean): boolean {
  return resume?.mode === 'continue' && resume.canContinue && !turnActive && !resume.quotaWait;
}

/** 环境授权停车会在授权后自动续做，手动「继续」只会误导（N-FIX-STEP-HEADER-AND-STOPPED-ROW-REPEAT ⑤）；模型切换确认后若续跑失败导致卡已收起但仍停靠，恢复手动「继续」。 */
function shouldShowDurableContinue(resume: ParkedResume | undefined, turnActive: boolean, envCardOpen = true): boolean {
  if (!isParkedForUser(resume, turnActive)) return false;
  if (resume?.interruptCause !== 'env_blocked') return true;
  return Boolean(resume.envBlocked && isModelEnvBlockerClass(resume.envBlocked.class) && resume.envBlocked.class !== 'offline' && !envCardOpen);
}

/**
 * 停靠原因行：只说原因，不带按钮（操作入口只在输入框里）。quota_wait 有自己的 QuotaWaitNotice；
 * 输入框上方已有录制条/循环条等状态条时让位，不叠成多行（操作入口仍在输入框里）。
 */
export function shouldShowParkedNotice(
  resume: ParkedResume | undefined,
  turnActive: boolean,
  composerStatusBarActive = false,
): boolean {
  return isParkedForUser(resume, turnActive) && !resume?.quotaWait && !composerStatusBarActive;
}

/** 停住行让位：输入框上方已有录制条/循环条，或这一轮还挂着没收起的授权卡（卡已把话说全）。
 *  日历已允许但重启后自动续查失败/超时时，即使历史里还留着旧授权卡也要露出兜底状态行。 */
export function useParkedNoticeYields(
  resume: Pick<DurableResumeState, 'interruptCause' | 'runId' | 'envBlocked'> | undefined,
): boolean {
  const statusBarActive = useComposerNoticeStore(selectComposerStatusBarActive);
  const envCardOpen = useEnvParkedCardOpen(resume);
  if (resume?.interruptCause === 'env_blocked' && hasCalendarAutoRecoveryFallback(resume.envBlocked)) {
    return statusBarActive;
  }
  return statusBarActive || envCardOpen;
}

/** The durable resume notice is the single recovery action for these modes. */
export function suppressLegacyInterruptionDecision<T>(
  decision: T | null | undefined,
  durableResumeMode: string | undefined,
): T | null {
  if (!decision || durableResumeMode === 'continue' || durableResumeMode === 'auto-resuming' || durableResumeMode === 'queued') {
    return null;
  }
  return decision;
}

/**
 * 投影只在会话列表刷新时更新；运行态翻转时主动刷新一次，
 * 且运行中以 taskStore 为准，续跑期间主按钮必须是「停止」。
 */
export function useDurableContinueVisible(
  resume: ParkedResume | undefined,
  turnActive: boolean,
): boolean {
  const hasResume = Boolean(resume);
  const envCardOpen = useEnvParkedCardOpen(
    resume?.runId ? { interruptCause: resume.interruptCause as DurableResumeState['interruptCause'], runId: resume.runId } : undefined,
  );
  useEffect(() => {
    if (hasResume) void useSessionStore.getState().loadSessions({ silent: true });
  }, [turnActive, hasResume]);
  return shouldShowDurableContinue(resume, turnActive, envCardOpen);
}

export function useDurableResumeContinuation(
  sessionId?: string | null,
  expectedRunId?: string | null,
): () => Promise<void> {
  const inFlightSessionsRef = useRef<Set<string>>(new Set());
  return useCallback(async () => {
    if (!sessionId || inFlightSessionsRef.current.has(sessionId)) return;
    inFlightSessionsRef.current.add(sessionId);
    try {
      const payload = expectedRunId ? { sessionId, expectedRunId } : { sessionId };
      await ipcService.invokeDomain(IPC_DOMAINS.AGENT, 'continue', payload);
      void useSessionStore.getState().loadSessions({ silent: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      inFlightSessionsRef.current.delete(sessionId);
    }
  }, [sessionId, expectedRunId]);
}

/**
 * guard_halt 停靠的 run（外部系统写入结果未知）点「继续」前必须先过模态二次确认：
 * 取消不续跑，确认才调 continue（ADR-075 修订 2026-09-29 ②）。其它停靠原因直接续跑。
 */
export function useGuardedDurableContinue(
  interruptCause: string | undefined,
  onContinue: () => Promise<void>,
): { onContinue: () => void | Promise<void>; confirmDialog: React.ReactNode } {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const guarded = interruptCause === 'guard_halt';
  return {
    onContinue: () => (guarded ? setConfirming(true) : onContinue()),
    confirmDialog: guarded ? (
      <ConfirmDialog
        isOpen={confirming}
        variant="warning"
        title={t.chat.durableGuardContinueTitle}
        message={t.chat.durableGuardContinueMessage}
        confirmText={t.chat.continueInterrupted}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void onContinue();
        }}
      />
    ) : null,
  };
}

export const DurableResumeNotice: React.FC<{ text: string }> = ({ text }) => (
  <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 px-4 text-xs text-zinc-400" data-testid="durable-resume-notice">
    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" aria-hidden="true" />
    <span>{text}</span>
  </div>
);

type EnvBlock = NonNullable<DurableResumeState['envBlocked']>;

/** 停住的任务输入框上方那一句原因：谁/为什么停；环境授权停车说在等什么。
 *  日历已允许但重启后自动续查失败/超时时，在这里给出唯一可点的重试入口。 */
export const DurableParkedNotice: React.FC<{
  interruptCause?: string;
  envBlocked?: EnvBlock;
  canContinue?: boolean;
  onRetry?: () => void | Promise<void>;
}> = ({ interruptCause, envBlocked, canContinue = true, onRetry }) => {
  const { t } = useI18n();
  const target = useEnvTargetLabel(envBlocked);
  const sessionId = useSessionStore(state => state.currentSessionId);
  const hasDraft = useComposerHasContent(sessionId);
  const showsDraftNotice = hasDraft && interruptCause !== 'env_blocked' && interruptCause !== 'guard_halt';
  const s = t.durableStopped;
  const calendarFallback = interruptCause === 'env_blocked' && hasCalendarAutoRecoveryFallback(envBlocked);
  const fallbackStamp = calendarFallback && 'autoRecoveryFallback' in (envBlocked ?? {})
    ? (envBlocked as { autoRecoveryFallback?: { at?: number } }).autoRecoveryFallback?.at
    : undefined;
  const [retrying, setRetrying] = useState(false);
  const retryingRef = useRef(false);
  useEffect(() => {
    retryingRef.current = false;
    setRetrying(false);
  }, [fallbackStamp, calendarFallback]);
  const handleRetry = useCallback(() => {
    if (!onRetry || retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    void Promise.resolve(onRetry()).finally(() => {
      retryingRef.current = false;
      setRetrying(false);
    });
  }, [onRetry]);
  const text = interruptCause === 'env_blocked'
    ? (calendarFallback
      ? s.calendarRestartFallback
      : envBlocked && isModelEnvBlockerClass(envBlocked.class) && envBlocked.class !== 'offline'
      ? s.envWaitingModel
      : envBlocked?.class === 'login_expired'
      ? s.loginWaiting.replace('{target}', target ?? s.loginTargetFallback)
      : (envBlocked?.class === 'runtime_missing' ? s.envPreparing : s.envWaiting).replace('{target}', target ?? s.envTargetFallback))
    : interruptCause === 'guard_halt' ? s.guardHalt
    : interruptCause === 'user_stop' ? (hasDraft ? s.userStopWithDraft : s.userStop)
    : hasDraft ? s.otherStopWithDraft
    : interruptCause === 'budget_exhausted' ? s.budgetExhausted
    : s.otherStop;
  return (
    <div className="mx-auto mb-2 flex max-w-3xl items-center gap-2 px-4 text-xs text-zinc-400" data-testid="durable-stopped-notice">
      <span className={calendarFallback || showsDraftNotice ? 'min-w-0' : 'min-w-0 truncate'} title={text}>{text}</span>
      {calendarFallback && canContinue && onRetry && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="shrink-0"
          disabled={retrying}
          onClick={handleRetry}
          data-testid="calendar-restart-retry-button"
        >
          {s.calendarRestartRetry}
        </Button>
      )}
    </div>
  );
};

/**
 * 停靠待「继续」的 run 的「放弃」入口（N-STOP-ABANDON-ENTRY）：模态二次确认后走
 * 真实取消链路（agent:cancel → web /api/cancel 的 terminalRecoveredWaitingRun）终态化。
 * selector 带 durableResume.runId + abandonParked，web 路由据此终止停靠的那个 run
 * （重复 Stop 不带 abandonParked，对 user_stop 停靠是 no-op）；桌面 appService.cancel
 * 按 sessionId + runId 落到同一 registry 方法。取消（模态的取消）不动 run。
 */
export function useAbandonParkedRun(
  sessionId: string | null | undefined,
  runId: string | null | undefined,
): { onAbandon: () => void; confirmDialog: React.ReactNode } {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const abandon = useCallback(async () => {
    if (!sessionId || !runId) return;
    try {
      // abandonParked 区分「放弃」与重复 Stop：后者对 waiting/user_stop 停靠是 no-op，
      // 不得把「可继续」覆写成 cancelled（N-FIX-STOP-BEFORE-FIRST-RESPONSE-STUCK-RUNNING-FU1）。
      await ipcService.invoke(IPC_CHANNELS.AGENT_CANCEL, { sessionId, runId, abandonParked: true });
      // run 已终态化，但会话行 updatedAt 不动；不乐观清投影的话，
      // loadSessions 的防陈旧快照守卫（preserveParkedContinueOnRefresh）会把
      // 「可继续」投影原样复活，停靠行只能靠整页重载才消失（真跑 Rework r1 撞出）。
      useSessionStore.setState((state) => ({
        sessions: state.sessions.map((session) => (
          session.id === sessionId && session.durableResume?.runId === runId
            ? { ...session, durableResume: undefined }
            : session
        )),
        streamSnapshot: state.streamSnapshot?.sessionId === sessionId && state.streamSnapshot.runId === runId
          ? null
          : state.streamSnapshot,
      }));
      const state = useSessionStore.getState();
      // Invalidate a session load that may already have read the pre-abandon snapshot.
      if (state.currentSessionId === sessionId && state.isHydratingSession) {
        void state.switchSession(sessionId, { force: true });
      }
      void state.loadSessions({ silent: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [sessionId, runId]);
  return {
    onAbandon: () => setConfirming(true),
    confirmDialog: (
      <ConfirmDialog
        isOpen={confirming}
        variant="danger"
        title={t.chat.durableAbandonTitle}
        message={t.chat.durableAbandonMessage}
        confirmText={t.chat.durableAbandon}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void abandon();
        }}
      />
    ),
  };
}
