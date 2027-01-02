import { RoutineControls } from '../../workbench/DemoRoutine';
// ============================================================================
// CronJobDetail —— 自动化中心右侧任务详情。
// 头部两行摘要（调度+下次运行 / 状态+动作）取代早期四磁贴；重试/超时等工程参数
// 收在「高级参数」折叠区；无描述时显示引导文案（入口样式，不接功能）。
// ============================================================================

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CronJobDefinition } from '@shared/contract';
import type { AwaitingApprovalRun } from '@shared/contract/sessionAutomation';
import { Activity, ChevronRight, Copy, LockKeyhole, Pencil, Play, Power, Sparkles, Trash2 } from 'lucide-react';
import { useCronStore } from '../../../stores/cronStore';
import { useI18n } from '../../../hooks/useI18n';
import {
  formatActionSummary,
  redactCronDisplayText,
  formatScheduleSummary,
  getLatestExecutionStatus,
} from './types';
import { formatDateTime } from '../../../utils/formatDateTime';
import {
  cronJobUsesDifferentTimeZone,
  formatCronJobDateTime,
  formatCronJobLocalDateTime,
  formatCronScheduleLabelWithZone,
} from '../../../utils/formatCronJobTime';
import { CronExecutionList } from './CronExecutionList';
import { CronExecutionDetail } from './CronExecutionDetail';
import { cronMailboxDigest, formatMailboxDigestScope } from '../../../i18n/cronMailboxDigest';
import { MORNING_TRIAGE_READ_ONLY_EN, MORNING_TRIAGE_READ_ONLY_ZH } from '../../../i18n/morningTriageReadOnly';
import { CLOUD_ROLE_BOUND_ERROR } from './CronCloudRoleRestriction';
import { FlatFeeBudgetNote } from './FlatFeeBudgetNote';
import { CronRunsOnPill } from './CronRunsOnSelector';
import { CronResultChannelSummary } from './CronResultChannel';
import { useEventScheduleNames } from './useChannelCatalog';
import { CronGroupListenCheck } from './CronGroupListenCheck';
import { CronWebhookLinkBlock } from './CronWebhookLinkBlock';
import { CronEventDecisionsPanel } from './CronEventDecisionsPanel';
import { CronJobApprovalHint } from './CronJobApprovalHint';
import { getJobDisplayName, getBuiltinJobDisplay, isBuiltinMaintenanceJob, getVisibleJobTags, getRoleWakeJobDescription } from './builtinJobDisplay';
import { isWebhookCronJob } from '@shared/cronWebhookJob';
import { getCronLoginWallPause } from '@shared/utils/cronLoginWallPause';
import { openCronLoginWallSite } from './cronLoginWallNotice';
import { CronWriteScopePanel } from './CronWriteScopePanel';
import { CronArchiveProjectDetail } from './CronArchiveProject';
import { CronJobWorkingFolderStatus } from './CronWorkingFolderStatus';
import { formatDetailDuration } from './formatDetailDuration';
import { requestConfirm } from '../../../services/confirmPrompt';
import { getMailDeniedRecovery } from '../../../utils/connectorDeniedRecovery';
import { ConnectorSystemSettingsButton } from '../../composites/ConnectorSystemSettingsButton';
import { Button } from '../../primitives/Button';
import { IPC_DOMAINS } from '@shared/ipc/domains';
import { ipcService } from '../../../services/ipcService';

interface CronJobDetailProps {
  job: CronJobDefinition | null;
  revealLatestRun?: boolean;
  notificationSessionId?: string;
  /** 等批准运行（N-CRON-UNATTENDED-BASH-PARK-STUCK）：头 chip 换 amber 徽章 + 一句提示 + 去处理。 */
  awaitingRun?: AwaitingApprovalRun | null;
  onReviewAwaiting?: () => void;
  onApprovalResolved?: () => Promise<void>;
}

export const CronJobDetail: React.FC<CronJobDetailProps> = ({
  job, revealLatestRun, notificationSessionId, awaitingRun = null, onReviewAwaiting, onApprovalResolved,
}) => {
  const { t, language } = useI18n();
  const cc = t.cronCenter;
  const {
    executionsByJobId,
    latestExecutions,
    loadExecutions,
    openEditEditor,
    openCopyEditor,
    updateJob,
    deleteJob,
    resumeJob,
    triggerJob,
  } = useCronStore();
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [isTriggering, setIsTriggering] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const approvalEntry = useRef<HTMLDivElement>(null);
  const awaitingByJobId = useMemo(
    () => job && awaitingRun ? new Map([[job.id, awaitingRun]]) : undefined,
    [job, awaitingRun],
  );
  // event 摘要的账号/群显示名（通道目录）；目录没有的回落 id。挂在早退 return 之前（hook 不得条件调用）。
  const eventNamesFor = useEventScheduleNames();

  useEffect(() => {
    if (!job) return;
    loadExecutions(job.id);
  }, [job, loadExecutions]);

  useEffect(() => {
    if (revealLatestRun) return;
    const executions = job ? executionsByJobId[job.id] ?? [] : [];
    setSelectedExecutionId((current) =>
      current && executions.some((execution) => execution.id === current)
        ? current
        : executions[0]?.id ?? null,
    );
  }, [job, executionsByJobId, revealLatestRun]);

  const executions = job ? executionsByJobId[job.id] || [] : [];
  const notifiedExecution = notificationSessionId
    ? executions.find((execution) => execution.sessionId === notificationSessionId)
    : undefined;
  const selectedId = selectedExecutionId
    ?? notifiedExecution?.id
    ?? (revealLatestRun && job ? latestExecutions[job.id]?.id : undefined);
  const selectedExecution = useMemo(
    () => executions.find((execution) => execution.id === selectedId) ?? (revealLatestRun ? executions[0] : undefined) ?? null,
    [executions, selectedId, revealLatestRun]
  );

  // The templates and job settings can put the requested run below the fold.
  const historyHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (notificationSessionId && notifiedExecution?.id && selectedExecutionId === null) {
      historyHeading.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [notificationSessionId, notifiedExecution?.id, selectedExecutionId]);

  if (!job) {
    return (
      <div className="flex h-full items-center justify-center bg-zinc-900/40">
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 px-6 py-8 text-center">
          <div className="text-sm text-zinc-300">{cc.detailEmptyTitle}</div>
          <div className="mt-2 text-xs text-zinc-500">{cc.detailEmptySub}</div>
        </div>
      </div>
    );
  }

  const latest = latestExecutions[job.id];
  const loginWallPause = getCronLoginWallPause(job);
  const mailIssue = job.enabled && !loginWallPause ? job.mailSourceIssue : undefined;
  const latestMeta = getLatestExecutionStatus(latest, cc, t.cronWakeCadence);
  const latestLabel = latestMeta.label;
  const awaitingApproval = awaitingRun != null;
  const builtinDisplay = getBuiltinJobDisplay(job, language);
  const displayName = getJobDisplayName(job, language);
  const displayDescription = builtinDisplay?.description ?? getRoleWakeJobDescription(job, language) ?? job.description;
  const displayTags = getVisibleJobTags(job);
  const isBuiltin = isBuiltinMaintenanceJob(job);
  const actionSummary = formatActionSummary(job, language);
  const brief = job.action.type === 'agent' ? redactCronDisplayText(job.action.prompt) : '';
  const hasTriageReadOnlyCopy = (
    brief.includes(MORNING_TRIAGE_READ_ONLY_ZH) || brief.includes(MORNING_TRIAGE_READ_ONLY_EN)
  );
  const cronTimeZone = job.schedule.type === 'cron' ? job.schedule.timezone : undefined;
  const scheduleSummary = job.schedule.type === 'cron'
    ? formatCronScheduleLabelWithZone(job.schedule.expression, job.schedule.timezone, language)
    : formatScheduleSummary(job, language, eventNamesFor(job));

  const handleToggleEnabled = async () => {
    setToggleError(null);
    try {
      await updateJob(job.id, { enabled: !job.enabled });
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setToggleError(job.action.type === 'demonstration' ? cc.simpleCreateFailed : message.includes(CLOUD_ROLE_BOUND_ERROR) ? cc.cloudRoleBoundHint : message || cc.simpleCreateFailed);
    }
  };

  const handleDelete = async () => {
    if (!await requestConfirm({
      title: t.confirmPrompts.deleteCronTask,
      message: cc.confirmDelete.replace('{name}', displayName),
      confirmText: t.common.delete,
      variant: 'danger',
    })) return;
    await deleteJob(job.id);
  };

  const handleResume = async () => {
    setToggleError(null);
    setIsResuming(true);
    try {
      await resumeJob(job.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setToggleError(message || cc.simpleCreateFailed);
    } finally {
      setIsResuming(false);
    }
  };

  const handleTrigger = async () => {
    setIsTriggering(true);
    try {
      const run = await triggerJob(job.id);
      if (job.runsOn === 'cloud' && run?.status === 'failed') setSelectedExecutionId(run.id);
    } finally {
      setIsTriggering(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col bg-zinc-900/40" data-testid="cron-job-detail">
      <div className="border-b border-zinc-800 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-semibold text-zinc-100">{displayName}</h3>
              {awaitingApproval ? (
                <span
                  className="shrink-0 whitespace-nowrap rounded-full border border-badge-warning/40 bg-amber-500/15 px-2 py-1 text-xs text-badge-warning"
                  data-testid="cron-detail-awaiting-approval"
                >
                  {cc.awaitingApprovalBadge}
                </span>
              ) : (
                <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-1 text-xs ${latestMeta.className}`}>
                  {cc.latest.replace('{label}', latestLabel)}
                </span>
              )}
            </div>
            {awaitingRun && (
              <div ref={approvalEntry} tabIndex={-1}>
                <CronJobApprovalHint
                  key={awaitingRun.requestId}
                  run={awaitingRun}
                  onReview={onReviewAwaiting}
                  onResolved={onApprovalResolved}
                />
              </div>
            )}
            {(job.maxRunBudget ?? 0) > 0 && <div className="mt-2"><FlatFeeBudgetNote variant="center" /></div>}
            <div className="mt-2 max-w-3xl text-sm">
              {job.action.type === 'demonstration' ? new URL(job.action.startUrl).host : displayDescription ? (
                <p className="text-zinc-400">{displayDescription}</p>
              ) : (
                // 引导文案 + 入口样式（不接功能）：虚线描边 = 可补全的占位，不是报错
                <span
                  className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg border border-dashed border-zinc-700 px-2.5 py-1 text-xs text-zinc-500"
                  data-testid="cron-detail-description-guide"
                >
                  <Sparkles className="h-3 w-3" />
                  {cc.descriptionGuide}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {job.action.type === 'demonstration' ? <RoutineControls id={job.id} refresh={job} /> : !isBuiltin && <button /* ds-allow:button: 详情头部超小文本按钮组（py-1.5 text-xs），primitive 最小 sm 仍更大 */
              onClick={() => openEditEditor(job.id)}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Pencil className="h-3.5 w-3.5" />
              {cc.edit}
            </button>}
            <button /* ds-allow:button: 同上，超小文本按钮组 */
              onClick={handleToggleEnabled}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Power className="h-3.5 w-3.5" />
              {job.enabled ? cc.disable : cc.enable}
            </button>
            <button /* ds-allow:button: 同上，超小文本按钮组（蓝色语义） */
              onClick={handleTrigger}
              disabled={isTriggering || (job.action.type === 'demonstration' && (!job.enabled || !!loginWallPause))}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-badge-info transition-colors hover:bg-blue-500/10 hover:text-badge-info disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {isTriggering ? cc.triggering : cc.trigger}
            </button>
            {!isBuiltin && <button /* ds-allow:button: 同上，超小文本按钮组（红色语义） */
              onClick={handleDelete}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-zinc-500 transition-colors hover:bg-red-500/10 hover:text-badge-danger"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {cc.delete}
            </button>}
          </div>
        </div>
        {isBuiltin && (
          <div className="mt-2 text-xs text-zinc-500" data-testid="cron-detail-builtin-note">
            {cc.builtinMaintenanceNote}
          </div>
        )}
        {toggleError && (
          <div role="alert" data-testid="cron-detail-toggle-error" className="mt-2 text-xs text-badge-danger">
            {toggleError}
          </div>
        )}

        {/* 四磁贴 → 两行摘要：调度+下次运行讲「什么时候跑」，状态+动作讲「跑什么」，
            同一件事不再拆成四张卡各说一遍 */}
        <div className="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/50 px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-1.5">
            <SummaryItem label={cc.cardSchedule} value={scheduleSummary} />
            <SummaryItem
              label={cc.cardNextRun}
              value={job.enabled && !loginWallPause && job.nextRunAt != null
                ? formatCronJobDateTime(job.nextRunAt, cronTimeZone, language)
                : '—'}
              testId="cron-detail-next-run"
            />
            {job.enabled && !loginWallPause && job.nextRunAt != null && cronJobUsesDifferentTimeZone(cronTimeZone) && (
              <div className="basis-full text-xs text-zinc-500" data-testid="cron-detail-local-next-run">
                {cc.localNextRun.replace('{time}', formatCronJobLocalDateTime(job.nextRunAt, language))}
              </div>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-8 gap-y-1.5 border-t border-zinc-800/70 pt-2">
            <SummaryItem
              label={cc.cardEnabledState}
              value={loginWallPause
                ? cc.loginWallPausedBadge.replace('{site}', loginWallPause.siteOrigin)
                : mailIssue === 'authorization-pending' ? t.cronMailAccess.pending
                  : mailIssue === 'not-authorized' ? t.cronMailAccess.lost : job.enabled ? cc.enabled : cc.disabled}
              warning={!!mailIssue}
              testId="cron-detail-enabled-state"
            />
            {hasTriageReadOnlyCopy ? (
              // The limit appears near the end of the brief; a single truncated line never shows it.
              <details className="min-w-0 basis-full text-sm" data-testid="cron-detail-action">
                <summary className="cursor-pointer text-xs text-zinc-500">{cc.cardAction}</summary>
                <p className="mt-1 whitespace-pre-wrap break-words text-zinc-200">{brief}</p>
              </details>
            ) : <SummaryItem label={cc.cardAction} value={actionSummary} testId="cron-detail-action" />}
            <CronResultChannelSummary value={job.resultChannel} />
          </div>
          {job.runsOn === 'local' && job.action.type === 'agent' && job.action.mailboxDigest?.enabled && (
            <div
              className="mt-2 border-t border-zinc-800/70 pt-2"
              data-testid="cron-detail-mailbox-digest"
            >
              <SummaryItem
                label={cronMailboxDigest[language].detailLabel}
                value={formatMailboxDigestScope(job.action.mailboxDigest, language)}
              />
            </div>
          )}
          {mailIssue && <MailAccessRecovery key={`${job.id}:${mailIssue}`} issue={mailIssue} />}
          {loginWallPause && (
            <div
              className="mt-2 space-y-2 rounded-lg border border-badge-warning/30 bg-amber-500/10 px-3 py-2.5"
              data-testid="cron-detail-login-wall-pause"
            >
              <div className="text-xs font-medium text-badge-warning">
                {cc.loginWallPausedBadge.replace('{site}', loginWallPause.siteOrigin)}
              </div>
              <p className="text-xs text-zinc-300">
                {cc.loginWallPausedHint.replace('{site}', loginWallPause.siteOrigin)}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button /* ds-allow:button: 详情页暂停条内联操作按钮（py-1 text-xs），primitive 最小 sm 仍过大 */
                  type="button"
                  onClick={() => openCronLoginWallSite(loginWallPause.siteOrigin, job.id)}
                  className="shrink-0 whitespace-nowrap inline-flex items-center rounded-md border border-badge-warning/40 bg-amber-500/15 px-2.5 py-1 text-xs text-badge-warning transition-colors hover:bg-amber-500/25"
                  data-testid="cron-detail-login-wall-open"
                >
                  {cc.loginWallOpenSite}
                </button>
                <button /* ds-allow:button: 同上，详情页暂停条内联操作按钮 */
                  type="button"
                  onClick={() => { void handleResume(); }}
                  disabled={isResuming}
                  className="shrink-0 whitespace-nowrap inline-flex items-center rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs text-badge-success transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                  data-testid="cron-detail-login-wall-resume"
                >
                  {isResuming ? cc.loginWallResuming : cc.loginWallResume}
                </button>
              </div>
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-zinc-800/70 pt-2">
            <span className="text-xs text-zinc-500">{cc.cardExecutionLocation}</span>
            <CronRunsOnPill runsOn={job.runsOn} localLabel={cc.locationLocal} cloudLabel={cc.locationCloud} />
            <LockKeyhole className="h-3.5 w-3.5 text-zinc-500" />
            <span className="text-xs text-zinc-500">{cc.locationCreatedImmutable}</span>
            {!isBuiltin && job.action.type !== 'demonstration' && <button
              type="button"
              onClick={() => openCopyEditor(job.id)}
              className="ml-auto inline-flex items-center gap-1 text-xs text-badge-info hover:text-badge-info"
              data-testid="cron-copy-by-location"
            >
              <Copy className="h-3.5 w-3.5" />
              {cc.copyByLocation}
            </button>}
          </div>
        </div>

        {job.enabled && job.runsOn === 'local' && job.schedule.type === 'event'
          && job.schedule.source === 'channel' && job.schedule.chatId && (
          <CronGroupListenCheck key={`${job.id}:${job.updatedAt}`} jobId={job.id} />
        )}

        {isWebhookCronJob(job) && <CronWebhookLinkBlock key={`${job.id}:${job.enabled}`} job={job} />}

        {job.schedule.type === 'event' && <CronEventDecisionsPanel job={job} />}

        {/* 写授权面板：只有本地 agent 任务有「agent 写文件」这回事（shell 动作走 Bash、
            云端任务不在本机写），其余动作面不渲染。 */}
        {job.runsOn === 'local' && job.action.type === 'agent' && (
          <CronWriteScopePanel job={job} />
        )}
        {job.action.type === 'agent' && job.action.libraryProjectId && (
          <CronArchiveProjectDetail key={job.action.libraryProjectId} projectId={job.action.libraryProjectId} />
        )}
        <CronJobWorkingFolderStatus job={job} showHint />

        <details className="mt-4 group" data-testid="cron-detail-advanced">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-zinc-500 transition-colors hover:text-zinc-300 [&::-webkit-details-marker]:hidden">
            <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
            {cc.advancedSection}
          </summary>
          <div className="mt-3 grid gap-3 lg:grid-cols-5">
            <InfoCard label={cc.cardCreatedAt} value={formatDateTime(job.createdAt, language)} />
            <InfoCard label={cc.cardUpdatedAt} value={formatDateTime(job.updatedAt, language)} />
            <InfoCard label={cc.cardMaxRetries} value={job.maxRetries != null ? String(job.maxRetries) : '0'} />
            <InfoCard label={cc.cardRetryDelay} value={formatDetailDuration(job.retryDelay, cc.detailDurationUnits)} />
            <InfoCard label={cc.cardTimeout} value={formatDetailDuration(job.timeout, cc.detailDurationUnits)} />
          </div>
        </details>

        {displayTags.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {displayTags.map((tag) => (
              <span
                key={tag}
                className="shrink-0 whitespace-nowrap rounded-full bg-zinc-800 px-2.5 py-1 text-xs text-zinc-300"
              >
                #{tag}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="min-h-[200px] p-5">
        <div className="mb-3 flex items-center gap-2">
          <Activity className="h-4 w-4 text-badge-info" />
          <h4 ref={historyHeading} className="text-sm font-medium text-zinc-100">{cc.historyTitle}</h4>
        </div>
        {executions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 px-6 py-8 text-center text-sm text-zinc-500">
            {cc.historyEmpty}
          </div>
        ) : (
          <div className="grid min-h-0 gap-4 xl:grid-cols-[1.4fr_minmax(23rem,1fr)]">
            <section className="min-h-0 overflow-y-auto">
              <CronExecutionList
                executions={executions}
                runsOnByJobId={{ [job.id]: job.runsOn }}
                selectedExecutionId={selectedExecution?.id ?? null}
                awaitingByJobId={awaitingByJobId}
                onSelectExecution={(executionId) => {
                  setSelectedExecutionId(executionId);
                  if (awaitingRun?.executionId === executionId) {
                    approvalEntry.current?.scrollIntoView({ block: 'nearest' });
                    approvalEntry.current?.focus({ preventScroll: true });
                  }
                }}
              />
            </section>
            <section className="min-h-0 overflow-y-auto">
              <CronExecutionDetail
                execution={selectedExecution}
                jobName={displayName}
                runsOn={job.runsOn}
                hasRunBudget={(job.maxRunBudget ?? 0) > 0}
                revealProjectTrustFailure={revealLatestRun && selectedExecutionId === null}
              />
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

const InfoCard: React.FC<{ label: string; value: string; testId?: string }> = ({ label, value, testId }) => (
  <div className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-3" data-testid={testId}>
    <div className="truncate text-xs text-zinc-500" title={label}>{label}</div>
    <div className="mt-1 text-sm text-zinc-200">{value}</div>
  </div>
);

function MailAccessRecovery({ issue }: { issue: CronJobDefinition['mailSourceIssue'] }) {
  const { t } = useI18n();
  const [probing, setProbing] = useState(false);
  const [failed, setFailed] = useState(false);
  const syncIssues = useCronStore((state) => state.syncMailSourceIssues);
  const copy = t.cronMailAccess;
  const allow = async () => {
    setFailed(false);
    setProbing(true);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'probe', { connectorId: 'mail' });
    } catch {
      setFailed(true);
    } finally {
      await syncIssues();
      setProbing(false);
    }
  };
  if (issue === 'authorization-pending') {
    return (
      <div className="mt-2 space-y-1.5">
        <p className="text-xs text-badge-warning">{copy.pendingHint}</p>
        <Button type="button" size="sm" variant="primary" disabled={probing} onClick={() => void allow()}>
          {copy.allow}
        </Button>
        {failed && <p role="alert" className="text-xs text-badge-danger">{copy.allowFailed}</p>}
      </div>
    );
  }
  const recovery = getMailDeniedRecovery(issue, t);
  if (!recovery) return null;

  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-xs text-badge-warning">{t.cronMailAccess.recoveryHint} {recovery.guidance}</p>
      <ConnectorSystemSettingsButton recovery={recovery} />
    </div>
  );
}

// 摘要行内项：标签小字 + 值同行，值可截断（动作摘要可能是一整段 prompt）
const SummaryItem: React.FC<{ label: string; value: string; testId?: string; warning?: boolean }> = ({ label, value, testId, warning }) => (
  <div className="flex min-w-0 items-baseline gap-2 text-sm" data-testid={testId}>
    <span className="shrink-0 text-xs text-zinc-500">{label}</span>
    <span className={`truncate ${warning ? 'text-badge-warning' : 'text-zinc-200'}`}>{value}</span>
  </div>
);

export default CronJobDetail;
