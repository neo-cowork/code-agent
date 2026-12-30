import { getDisplaySessionTitle } from '../../../utils/sessionPresentation';
import React, { useEffect, useRef, useState } from 'react';
import type { AwaitingApprovalRun } from '@shared/contract/sessionAutomation';
import type { CronJobDefinition, CronJobExecution, CronPermissionDeniedReason } from '@shared/contract';
import { CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR } from '@shared/constants/cronErrors';
import { CRON_RESULT_PUSH_FAILURE_PREFIX } from '@shared/i18n/storedLabels';
import { findConnectorToolMetadata } from '@shared/contract/workbenchTools';
import { CRON_MEMORY_SAVE_DECLINED, CRON_MEMORY_CHANGE_ACTION, CRON_MEMORY_SAVED } from '@shared/i18n/cronMemoryOutcome';
import {
  cronPermissionDeniedRunSentence,
  isCronPermissionDeniedMarker,
} from '@shared/cronPermissionDenied';
import { displayCronResultText } from './displayCronResultText';
import {
  isReplayableUnattendedDenial,
  readDeniedApprovalReplays,
  readUnattendedApprovalDenials,
  splitCronRunReports,
} from '@shared/cronDeniedApprovalReplay';
import { CRON_CLOUD_UNAVAILABLE_MESSAGE_EN, CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH } from '@shared/utils/cronCloudUnavailable';
import { classifyCronFailure, cronTimeLimitSeconds, type CronFailurePresentationKind } from '@shared/utils/cronFailureClassification';
import { ExternalLink, MessageSquareText } from 'lucide-react';
import { useI18n } from '../../../hooks/useI18n';
import { interpolatePlural } from '../../../i18n/interpolate';
import { useAppStore } from '../../../stores/appStore';
import { useCronStore } from '../../../stores/cronStore';
import { CronRunWorkingFolderStatus } from './CronWorkingFolderStatus';
import { CronMailSyncWarning } from './CronMailSyncWarning';
import { CronMailboxDigestResultSection } from './CronMailboxDigestResultSection';
import { useSessionStore } from '../../../stores/sessionStore';
import { sessionAutomationClient } from '../../../services/sessionAutomationClient';
import { Button } from '../../primitives/Button';
import {
  formatDuration,
  formatRunCostUsd,
  getLatestExecutionStatus,
  isPermissionDeniedExecution,
  prettyJson,
} from './types';
import { formatDateTime } from '../../../utils/formatDateTime';
import { FlatFeeBudgetNote } from './FlatFeeBudgetNote';
import { CronRunsOnPill } from './CronRunsOnSelector';
import { cronLoginWallCopy, openCronLoginWallSite } from './cronLoginWallNotice';
import { openCloudCronSettings } from '../../../utils/cronCloudSettingsNavigation';
import { cronFailureSentence } from './cronFailureNotice';
import { wakeSkipSentence } from './wakeSkipSentence';
import { wakeDecisionOf } from './wakeDecision';
import { awaitingApprovalLabel } from './awaitingApprovalLabel';
import { CronRecordedActions } from './CronRecordedActions';
import { useCronRecordedActions } from './useCronRecordedActions';
import { cronRunResultView } from './cronRunResultView';
import { CronRunText } from './CronRunText';
import { DeniedApprovalReplaySection } from './DeniedApprovalReplaySection';
import { localizeParkedApprovalClosureText } from '../../../utils/toolExecutionPresentation';
import { getHumanToolLabel } from '../../../utils/toolHumanLabel';

const CLOUD_NOT_WIRED = 'Cloud execution is not wired yet (N-L3-MINLOOP-SRV).';
const BUDGET_LIMIT = /Cron job run exceeded its \$(\d+(?:\.\d+)?) budget limit(?: \(spent \$(\d+(?:\.\d+)?)\))?\./;

/** 需处理原因一句话（N-CRON-RUN-COMPLETED-BUT-DENIED）：给非程序员看的「为什么没批准」。 */
function permissionDeniedReasonText(
  cc: {
    permissionDeniedReasonUser: string;
    permissionDeniedReasonTimeout: string;
    permissionDeniedReasonCancelled: string;
    permissionDeniedReasonOther: string;
  },
  reason: CronPermissionDeniedReason,
): string {
  switch (reason) {
    case 'user': return cc.permissionDeniedReasonUser;
    case 'timeout': return cc.permissionDeniedReasonTimeout;
    case 'cancelled': return cc.permissionDeniedReasonCancelled;
    default: return cc.permissionDeniedReasonOther;
  }
}

function failureAction(kind: CronFailurePresentationKind): 'model' | 'account' | 'rerun' | null {
  if (kind === 'goal_paused') return null;
  if (kind === 'quota') return 'model';
  if (kind === 'auth') return 'account';
  if (kind === 'rate_limit' || kind === 'timeout' || kind === 'network' || kind === 'cloud_unavailable' || kind === 'runtime_starting') return 'rerun';
  return null;
}

interface CronExecutionDetailProps {
  execution: CronJobExecution | null;
  jobName?: string;
  /** Complete catalog has loaded; otherwise an absent name is not evidence of deletion. */
  jobNamesLoaded?: boolean;
  runsOn?: CronJobDefinition['runsOn'];
  /** 该任务设了单次美元预算时，包月模型下补一句「上限不会触发」。 */
  hasRunBudget?: boolean;
  /** 等批准运行（N-CRON-UNATTENDED-BASH-PARK-STUCK）：状态 chip 换 amber 徽章 + 一句提示 + 去处理。 */
  awaitingRun?: Pick<AwaitingApprovalRun, 'executionId' | 'tool' | 'commandPreview'> | null;
  onReviewAwaiting?: () => void;
  onDeniedReplayed?: () => void;
  revealProjectTrustFailure?: boolean;
}

export const CronExecutionDetail: React.FC<CronExecutionDetailProps> = ({
  execution,
  jobName,
  jobNamesLoaded = true,
  runsOn = 'local',
  hasRunBudget = false,
  awaitingRun = null,
  onReviewAwaiting,
  onDeniedReplayed,
  revealProjectTrustFailure = false,
}) => {
  const { t, language } = useI18n();
  const cc = t.cronCenter;
  const switchSession = useSessionStore((state) => state.switchSession);
  const sessionTitle = useSessionStore((state) => (
    execution?.sessionId
      ? state.sessions.find((session) => session.id === execution.sessionId)?.title
      : undefined
  ));
  const setShowCronCenter = useAppStore((state) => state.setShowCronCenter);
  const [isOpeningSession, setIsOpeningSession] = useState(false);
  const [isRerunning, setIsRerunning] = useState(false);
  const [stopReason, setStopReason] = useState<{ sessionId: string; text: string } | null>(null);
  const projectTrustFailure = useRef<HTMLElement>(null);
  useEffect(() => {
    if (revealProjectTrustFailure) projectTrustFailure.current?.scrollIntoView({ block: 'center' });
  }, [revealProjectTrustFailure, execution?.id, execution?.error]);
  const reasonSessionId = execution && (execution.status === 'interrupted' || execution.status === 'failed')
    ? execution.sessionId
    : undefined;
  useEffect(() => {
    if (!reasonSessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const text = await sessionAutomationClient.getVoidedApprovalReason(reasonSessionId);
        if (!cancelled && text) setStopReason({ sessionId: reasonSessionId, text });
      } catch {
        // 原因只是补充说明；查不到就不显示
      }
    })();
    return () => { cancelled = true; };
  }, [reasonSessionId]);

  const recorded = useCronRecordedActions(
    execution?.trigger?.kind === 'event' || execution?.pushNote === 'observe-mode' ? execution : undefined,
    execution?.status,
  );
  const { disposition } = recorded;

  if (!execution) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-sm text-zinc-500">
        {cc.execSelectHint}
      </div>
    );
  }

  const resultView = cronRunResultView(execution.result);
  const cloudSummaryText = !resultView.summaryText
    && typeof execution.result === 'object' && execution.result !== null
    && typeof (execution.result as { summary?: unknown }).summary === 'string'
    ? displayCronResultText((execution.result as { summary: string }).summary) || undefined
    : undefined;
  const fallbackResultText = resultView.isAgentResult
    ? execution.sessionId ? cc.resultNoSummary : cc.resultNoSummaryNoSession
    : cc.resultNoText;
  // Once an approved step has run, the report from before it is history: it must not read as the outcome.
  const replays = readDeniedApprovalReplays(execution.result);
  const reports = splitCronRunReports(execution.result);
  const unreported = reports.current ? undefined
    : replays.find((replay) => replay.output && !replay.error && (replay.continuationState === 'running' || replay.continuationState === 'stopped'));
  const earlierReports = (reports.earlier.length > 0 ? reports.earlier.map((report) => displayCronResultText(report.text))
    : unreported ? [resultView.summaryText ?? ''] : []).filter(Boolean);
  const unreportedText = unreported
    && (unreported.continuationState === 'running' ? t.cronDeniedReplay.stateRunning : t.cronDeniedReplay.stepDoneRestUnfinished);
  const urgencyLabel = resultView.urgency && {
    must_today: cc.inboxUrgencySectionMustToday,
    can_wait: cc.inboxUrgencySectionCanWait,
    fyi: cc.inboxUrgencySectionFyi,
  }[resultView.urgency];
  const statusMeta = getLatestExecutionStatus(execution, cc, t.cronWakeCadence);
  // 需处理（N-CRON-RUN-COMPLETED-BUT-DENIED）：被拒且无产出的完成运行换琥珀徽章 + 一句话 + 重跑。
  const deniedCandidate = isPermissionDeniedExecution(execution)
    ? (execution.result as { permissionDenied?: unknown }).permissionDenied
    : undefined;
  const permissionDenied = isCronPermissionDeniedMarker(deniedCandidate) ? deniedCandidate : undefined;
  const unattendedDenials = readUnattendedApprovalDenials(execution.result);
  const showPermissionDeniedSection = permissionDenied != null
    && !(permissionDenied.partialReport && unattendedDenials.some(isReplayableUnattendedDenial));
  const memoryOutcome = (execution.status === 'completed' || execution.status === 'incomplete') && runsOn !== 'cloud'
    ? resultView.memoryOutcome : undefined;
  const wakeSkip = wakeSkipSentence(execution, {
    silentLevel: cc.wakeSkipSilentLevel,
    dailyBudget: cc.wakeSkipDailyBudget,
    quietHours: cc.wakeSkipQuietHours,
    connectorLost: t.cronWakeCadence.connectorLost,
    nameLanguage: language,
    noDelta: t.cronWakeCadence.noDelta,
    generic: t.cronWakeCadence.skipGeneric,
  });
  const wakeDecision = wakeDecisionOf(execution);
  const pushNoteText = execution.pushNote && {
    pushed: cc.pushNotePushed,
    'delivery-unconfirmed': cc.pushNoteDeliveryUnconfirmed,
    duplicate: cc.pushNoteDuplicate,
    unchanged: cc.pushNoteUnchanged,
    'empty-body': cc.pushNoteEmptyBody,
    'empty-result': cc.pushNoteEmptyResult,
    'observe-mode': disposition,
    'quiet-watch-round': cc.pushNoteQuietWatchRound,
    'notify-quiet-round': cc.pushNoteNotifyQuietRound,
    no_delivery_channel: undefined, // A job without a push destination keeps the existing detail layout.
  }[execution.pushNote];
  const loginWall = cronLoginWallCopy(execution.error, { error: cc.loginWallError });
  const timeLimitSeconds = cronTimeLimitSeconds(execution.error);
  const budgetMatch = execution.error?.match(BUDGET_LIMIT);
  const isOperatorCancelled = execution.status === 'cancelled'
    && execution.error === CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR;
  const preservedError = loginWall?.message
    ?? (execution.error === 'unsupported_action' ? cc.unsupportedAction
      : execution.error === CLOUD_NOT_WIRED ? cc.cloudExecutionNotWired
        : execution.error === CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR ? cc.cloudRunCancelledByOperator
          : budgetMatch?.[2]
            ? cc.runBudgetStopped.replace('{spent}', budgetMatch[2]).replace('{cap}', budgetMatch[1])
            : budgetMatch?.[1] ? cc.runBudgetExceeded.replace('{amount}', budgetMatch[1])
              : timeLimitSeconds ? cc.runTimeExceeded.replace('{seconds}', timeLimitSeconds) : undefined);
  const unconfirmedPush = execution.status === 'completed' && execution.pushNote === 'delivery-unconfirmed';
  const pushFailed = execution.status === 'completed' && !execution.pushNote
    && execution.error?.startsWith(CRON_RESULT_PUSH_FAILURE_PREFIX);
  const classified = execution.status === 'incomplete' || unconfirmedPush || pushFailed || preservedError || !execution.error
    ? undefined
    : classifyCronFailure(execution.error);
  const failureSentence = classified
    ? cronFailureSentence(classified.kind, classified, cc, language)
    : pushFailed ? cc.pushFailed : undefined;
  const action = classified ? failureAction(classified.kind) : null;
  const handleRerun = async () => {
    if (isRerunning) return;
    setIsRerunning(true);
    try {
      await useCronStore.getState().triggerJob(execution.jobId);
    } finally {
      setIsRerunning(false);
    }
  };
  const handleOpenSession = async () => {
    if (!execution.sessionId || isOpeningSession) return;
    setIsOpeningSession(true);
    try {
      await switchSession(execution.sessionId);
      setShowCronCenter(false);
    } finally {
      setIsOpeningSession(false);
    }
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h4 className="text-sm font-medium text-zinc-100">{cc.execDetailTitle}</h4>
          <p className="mt-1 text-xs text-zinc-500">
            {jobName ?? (jobNamesLoaded ? cc.deletedTask : cc.jobNameUnavailable)} · {formatDateTime(execution.startedAt ?? execution.scheduledAt, language)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {execution.sessionId && (
            <button
              type="button"
              data-testid="cron-exec-detail-open-session"
              onClick={handleOpenSession}
              disabled={isOpeningSession}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              {isOpeningSession ? cc.execOpeningSession : cc.execOpenSession}
            </button>
          )}
          {execution.status === 'running' && awaitingRun != null ? (
            <span
              className="shrink-0 whitespace-nowrap rounded-full border border-badge-warning/40 bg-amber-500/15 px-2.5 py-1 text-xs text-badge-warning"
              data-testid="cron-exec-detail-awaiting-approval"
            >
              {cc.awaitingApprovalBadge}
            </span>
          ) : permissionDenied ? (
            <span
              className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs text-badge-warning bg-amber-500/10"
              data-testid="cron-exec-detail-permission-denied"
            >
              {statusMeta.label}
            </span>
          ) : (
            <span className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs ${statusMeta.className}`}>
              {statusMeta.label}
            </span>
          )}
        </div>
      </div>

      <CronMailSyncWarning result={execution.result} rerunning={isRerunning} onSyncAgain={() => { void handleRerun(); }} />
      <CronRunWorkingFolderStatus sessionId={execution.sessionId} runsOn={runsOn} />

      {execution.status === 'running' && awaitingRun != null && (
        <div
          className="mx-1 mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-badge-warning/30 bg-amber-500/5 px-3 py-2"
          data-testid="cron-exec-detail-awaiting-approval-hint"
        >
          <span className="text-xs text-zinc-400">{awaitingApprovalLabel(cc, awaitingRun, t) ?? cc.awaitingApprovalHint}</span>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={onReviewAwaiting}
            data-testid="cron-exec-detail-awaiting-approval-action"
          >
            {cc.awaitingApprovalAction}
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Info label={cc.execSession} value={execution.sessionId ? (sessionTitle ? getDisplaySessionTitle(sessionTitle, language) : cc.linkedSession) : '—'} />
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3">
          <div className="text-xs text-zinc-500">{cc.execLocation}</div>
          <div className="mt-1">
            <CronRunsOnPill runsOn={runsOn} localLabel={cc.locationLocal} cloudLabel={cc.locationCloud} />
          </div>
        </div>
        {execution.trigger?.kind === 'event' && (
          // 事件 run 的触发源标签（N-TRIGGER-CONNECTOR-MAIL）：channel = 通道消息，connector:mail = 邮件，webhook = Webhook。
          <Info
            label={cc.execTriggerSource}
            value={execution.trigger.source === 'connector' ? cc.triggerSourceMail : execution.trigger.source === 'webhook' ? t.triggerSourceWebhook : cc.triggerSourceChannel}
            testId="cron-exec-trigger-source"
          />
        )}
        <Info label={cc.colScheduledAt} value={formatDateTime(execution.scheduledAt, language)} />
        <Info label={cc.colStartedAt} value={formatDateTime(execution.startedAt, language)} />
        <Info label={cc.execCompletedAt} value={formatDateTime(execution.completedAt, language)} />
        <Info label={cc.colDuration} value={formatDuration(execution.duration, language)} />
        <Info label={cc.colCost} value={formatRunCostUsd(execution.cost, execution.runsOn ?? runsOn, execution.flatFee ? cc.costFlatFee : undefined)} testId="cron-execution-cost" />
      </div>
      {(execution.status === 'failed' || (execution.status === 'completed' && !wakeSkip && !permissionDenied)) && execution.retryAttempt > 0 && (
        <p className="mt-3 text-sm text-zinc-300" data-testid="cron-exec-retry-note">
          {interpolatePlural(
            execution.status === 'failed' ? cc.execRetryFailedNote : cc.execRetrySucceededNote,
            execution.retryAttempt,
          )}
        </p>
      )}
      {/* 重试次数/退出码是工程字段（N-FIX-CRON-EXEC-DETAIL-ENGINEERING-FIELDS-DEFAULT）：默认折叠，排在信息网格后。 */}
      <details className="mt-3" data-testid="cron-exec-technical-fields">
        <summary className="cursor-pointer text-xs text-zinc-400">{cc.failureTechnical}</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <Info label={cc.execRetryCount} value={String(execution.retryAttempt)} />
          <Info label={cc.colExitCode} value={execution.exitCode != null ? String(execution.exitCode) : '—'} />
        </div>
      </details>
      {hasRunBudget && <div className="mt-3"><FlatFeeBudgetNote variant="center" /></div>}

      {stopReason && stopReason.sessionId === reasonSessionId && (
        <section className="mt-4" data-testid="cron-exec-stop-reason">
          <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-400">{cc.execStopReason}</h5>
          <p className="text-sm text-zinc-100" data-testid="cron-exec-stop-reason-text">
            {localizeParkedApprovalClosureText(stopReason.text, t) ?? stopReason.text}
          </p>
        </section>
      )}

      {wakeSkip && (
        <section className="mt-4" data-testid="cron-wake-skip-detail">
          <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-400">{cc.wakeSkipTitle}</h5>
          <p className="text-sm text-zinc-100" data-testid="cron-wake-skip-sentence">{wakeSkip}</p>
        </section>
      )}
      {wakeDecision && (
        <section className="mt-4" data-testid="cron-wake-decision-detail">
          <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-400">{t.cronWakeCadence.decisionTitle}</h5>
          <p className="text-sm text-zinc-100" data-testid="cron-wake-decision-label">{t.cronWakeCadence.decision[wakeDecision]}</p>
        </section>
      )}
      {pushNoteText && (
        <section className="mt-4" data-testid="cron-push-note-detail">
          <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-400">{cc.pushNoteTitle}</h5>
          <p className="text-sm text-zinc-100" data-testid="cron-push-note-sentence">{pushNoteText}</p>
        </section>
      )}
      {memoryOutcome === 'declined' && (
        <section className="mt-4" data-testid="cron-memory-not-saved">
          <p className="text-sm text-zinc-100">
            {CRON_MEMORY_SAVE_DECLINED[language]}
          </p>
        </section>
      )}
      {showPermissionDeniedSection && permissionDenied && (
        <section className="mt-4" data-testid="cron-permission-denied-detail">
          <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-badge-warning">{cc.permissionDeniedTitle}</h5>
          {permissionDenied.partialReport ? (
            <p className="text-sm text-zinc-100" data-testid="cron-permission-denied-sentence">
              {cronPermissionDeniedRunSentence(permissionDenied, language === 'en' ? 'en' : 'zh')}
            </p>
          ) : permissionDenied.steps.map((step, index) => {
            const labels = t.receiptPresentation.humanToolLabels;
            const label = step.tool === 'MemoryWrite' ? CRON_MEMORY_CHANGE_ACTION[language]
              : step.summary === step.tool
              ? findConnectorToolMetadata(step.tool)?.action?.[language] ?? getHumanToolLabel({ toolName: step.tool, labels })
              : step.summary;
            return (
              <p key={`${step.tool}-${index}`} className="text-sm text-zinc-100" data-testid="cron-permission-denied-sentence">
                {cc.permissionDeniedSentence
                  .replace('{summary}', label === step.tool ? labels.unknownTool : label)
                  .replace('{reason}', permissionDeniedReasonText(cc, step.reason))}
              </p>
            );
          })}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={isRerunning}
              data-testid="cron-permission-denied-rerun"
              onClick={() => { void handleRerun(); }}
            >
              {cc.failureActionRunAgain}
            </Button>
            <span className="text-xs text-zinc-500">{cc.permissionDeniedRerunNote}</span>
          </div>
        </section>
      )}
      {preservedError && (
        <section className="mt-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h5 className={`text-xs font-medium uppercase tracking-wide ${isOperatorCancelled ? 'text-zinc-400' : 'text-badge-danger'}`}>
              {isOperatorCancelled ? cc.cloudRunCancelledHeading : cc.execError}
            </h5>
            {loginWall && (
              <div className="flex items-center gap-2">
                <button /* ds-allow:button: 错误区标题旁紧凑警示色链接按钮（px-2 py-1 text-xs），primitive 无警示色 variant 且最小 sm 内边距更大 */
                  type="button"
                  onClick={() => openCronLoginWallSite(loginWall.siteOrigin, execution.jobId)}
                  className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-badge-warning transition-colors hover:bg-amber-500/10"
                  data-testid="cron-execution-open-login-site"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {cc.loginWallOpenSite}
                </button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={isRerunning}
                  data-testid="cron-login-wall-rerun"
                  onClick={() => { void handleRerun(); }}
                >
                  {cc.failureActionRunAgain}
                </Button>
              </div>
            )}
          </div>
          <pre className={`max-h-40 overflow-auto rounded-lg border p-3 text-xs whitespace-pre-wrap ${isOperatorCancelled ? 'border-zinc-800 bg-zinc-900/70 text-zinc-200' : 'border-red-500/20 bg-red-500/10 text-badge-danger'}`}>
            {preservedError}
          </pre>
        </section>
      )}

      {failureSentence && (
        <section
          ref={classified?.kind === 'project_trust' ? projectTrustFailure : undefined}
          className="mt-4"
          data-testid="cron-failure-plain"
        >
          <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-badge-danger">{cc.execError}</h5>
          <p className="text-sm text-zinc-100" data-testid="cron-failure-sentence">{failureSentence}</p>
          {classified?.kind === 'cloud_not_configured' && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-3"
              data-testid="cron-failure-action"
              onClick={() => openCloudCronSettings()}
            >
              {cc.cloudCreate.settings}
            </Button>
          )}
          {action === 'model' && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-3"
              data-testid="cron-failure-action"
              onClick={() => useAppStore.getState().openSettingsTab('model')}
            >
              {cc.failureActionSwitchModel}
            </Button>
          )}
          {action === 'account' && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-3"
              data-testid="cron-failure-action"
              onClick={() => useAppStore.getState().openSettingsTab('model')}
            >
              {cc.failureActionCheckAccount}
            </Button>
          )}
          {action === 'rerun' && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-3"
              data-testid="cron-failure-action"
              loading={isRerunning}
              onClick={() => { void handleRerun(); }}
            >
              {cc.failureActionRunAgain}
            </Button>
          )}
          <details className="mt-3" data-testid="cron-failure-technical">
            <summary className="cursor-pointer text-xs text-zinc-400">{cc.failureTechnical}</summary>
            <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400 whitespace-pre-wrap">
              {classified?.kind === 'project_trust' || classified?.kind === 'cloud_not_configured'
                ? failureSentence
                : classified?.kind === 'cloud_unavailable'
                  ? language === 'en' ? CRON_CLOUD_UNAVAILABLE_MESSAGE_EN : CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH
                  : execution.error}
            </pre>
          </details>
        </section>
      )}

      <section className="mt-4" data-testid="cron-result">
        <h5 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-400">{cc.execResult}</h5>
        {urgencyLabel && (
          <span className="mb-2 inline-flex shrink-0 whitespace-nowrap rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200" data-testid="cron-result-urgency">
            {urgencyLabel}
          </span>
        )}
        <div className="whitespace-pre-wrap break-words text-sm text-zinc-100" data-testid="cron-result-summary">
          {disposition ? <CronRecordedActions rows={recorded.rows} disposition={disposition} />
            : !recorded.loading && (memoryOutcome === 'saved' ? CRON_MEMORY_SAVED[language]
              : <CronRunText text={unreportedText ?? resultView.summaryText ?? cloudSummaryText ?? fallbackResultText} />)}
        </div>
        <CronMailboxDigestResultSection result={execution.result} />
        {memoryOutcome !== 'saved' && resultView.artifacts.length > 0 && (
          <div className="mt-3" data-testid="cron-result-artifacts">
            <h6 className="text-xs text-zinc-400">{cc.resultFiles}</h6>
            <ul className="mt-1 list-inside list-disc text-sm text-zinc-200">
              {resultView.artifacts.map((artifact) => (
                <li className="break-words" key={artifact}>{artifact.split(/[\\/]/).pop() || artifact}</li>
              ))}
            </ul>
          </div>
        )}
        {memoryOutcome !== 'saved' && resultView.alertReason && (disposition || !recorded.loading) && (
          <p className="mt-3 whitespace-pre-wrap break-words text-sm text-zinc-300" data-testid="cron-result-alert-reason">
            {disposition ?? cc.resultAlertReason.replace('{reason}', resultView.alertReason)}
          </p>
        )}
        <DeniedApprovalReplaySection
          executionId={execution.id}
          denials={unattendedDenials}
          replays={replays}
          onReplayed={() => {
            void useCronStore.getState().loadRecentExecutions();
            void useCronStore.getState().loadExecutions(execution.jobId);
            onDeniedReplayed?.();
          }}
        />
        {!disposition && !recorded.loading && earlierReports.length > 0 && (
          <details className="mt-3" data-testid="cron-result-earlier">
            <summary className="cursor-pointer text-xs text-zinc-400">{t.cronDeniedReplay.earlierReport}</summary>
            {earlierReports.map((report, index) => (
              <div key={index} className="mt-2 whitespace-pre-wrap break-words text-xs text-zinc-300"><CronRunText text={report} /></div>
            ))}
          </details>
        )}
        {!disposition && !recorded.loading && (
          <ResultDetails label={cc.failureTechnical} result={execution.result} />
        )}
      </section>
    </div>
  );
};

function ResultDetails({ label, result }: { label: string; result: unknown }) {
  const [expanded, setExpanded] = useState(false);
  // Native toggle fires after opening. Keep the folded record hidden until the display copy is ready.
  return (
    <details className="mt-3" data-testid="cron-result-technical" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-zinc-400">{label}</summary>
      <pre hidden={!expanded} className="mt-2 max-h-56 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-300 whitespace-pre-wrap">
        {prettyJson(result, expanded ? 'display' : 'folded')}
      </pre>
    </details>
  );
}

const Info: React.FC<{ label: string; value: string; testId?: string }> = ({ label, value, testId }) => (
  <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3" data-testid={testId}>
    <div className="text-xs text-zinc-500">{label}</div>
    <div className="mt-1 text-sm text-zinc-200">{value}</div>
  </div>
);

export default CronExecutionDetail;
