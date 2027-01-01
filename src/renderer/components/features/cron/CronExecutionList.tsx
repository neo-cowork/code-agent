import React from 'react';
import type { AwaitingApprovalRun } from '@shared/contract/sessionAutomation';
import type { CronJobDefinition, CronJobExecution, CronPermissionDeniedMarker } from '@shared/contract';
import { isIncompleteCronExecution, readCronDigestReason } from '@shared/cronRunDigest';
import { readLateApprovalStage } from '@shared/cronDeniedApprovalReplay';
import { cronPermissionDeniedRunSentence, cronRunContinuingSentence } from '@shared/cronPermissionDenied';
import { cronProjectTrustFailureReason } from '@shared/i18n/cronProjectTrustFailure';
import { classifyCronFailure } from '@shared/utils/cronFailureClassification';
import { useI18n } from '../../../hooks/useI18n';
import {
  formatDuration,
  formatRunCostUsd,
  formatRunListTime,
  getLatestExecutionStatus,
  isPermissionDeniedExecution,
} from './types';
import { cronFailureSentence } from './cronFailureNotice';
import { wakeSkipSentence } from './wakeSkipSentence';
import { wakeDecisionOf } from './wakeDecision';
import { CronRunsOnPill } from './CronRunsOnSelector';
import { awaitingApprovalLabel } from './awaitingApprovalLabel';
import { useCronRecordedActions } from './useCronRecordedActions';

function EventRunReason({ execution, text }: { execution: CronJobExecution; text: string }) {
  const { disposition, loading } = useCronRecordedActions(execution, execution.status);
  return disposition ?? (loading ? null : text);
}

interface CronExecutionListProps {
  executions: CronJobExecution[];
  selectedExecutionId: string | null;
  onSelectExecution: (executionId: string) => void;
  /** 跨任务执行流（运行记录 tab）时传入：加一列任务名 */
  jobNameById?: Record<string, string>;
  /** Complete catalog has loaded; otherwise a missing entry is not evidence of deletion. */
  jobNamesLoaded?: boolean;
  /** Immutable execution location keyed by job id. */
  runsOnByJobId?: Record<string, CronJobDefinition['runsOn']>;
  /** jobId → 等批准运行（N-CRON-UNATTENDED-BASH-PARK-STUCK）：running 行状态格换 amber 徽章。 */
  awaitingByJobId?: Map<string, Pick<AwaitingApprovalRun, 'tool' | 'commandPreview' | 'displayAction'>>;
}

const thClass = 'whitespace-nowrap px-1 py-2';
const tdClass = 'px-1 py-2';

function executionColumnCount(hasJob: boolean, hasLocation: boolean): number {
  // 状态、计划、开始、耗时、成本，外加可选的任务名与位置。
  return 5 + (hasJob ? 1 : 0) + (hasLocation ? 1 : 0);
}

export const CronExecutionList: React.FC<CronExecutionListProps> = ({
  executions,
  selectedExecutionId,
  onSelectExecution,
  jobNameById,
  jobNamesLoaded = true,
  runsOnByJobId,
  awaitingByJobId,
}) => {
  const { t, language } = useI18n();
  const cc = t.cronCenter;
  if (executions.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-sm text-zinc-500">
        {cc.execEmpty}
      </div>
    );
  }

  const columnCount = executionColumnCount(Boolean(jobNameById), Boolean(runsOnByJobId));

  return (
    <div
      className="min-w-0 overflow-x-auto rounded-xl border border-zinc-800"
      data-testid="cron-execution-table-scroll"
    >
      <table className="w-full text-sm">
        <thead className="bg-zinc-950/80 text-left text-xs text-zinc-500">
          <tr>
            {jobNameById && <th className={thClass}>{cc.colJob}</th>}
            <th className={thClass}>{cc.colStatus}</th>
            {runsOnByJobId && <th className={thClass}>{cc.colLocation}</th>}
            <th className={thClass}>{cc.colScheduledAt}</th>
            <th className={thClass}>{cc.colStartedAt}</th>
            <th className={thClass}>{cc.colDuration}</th>
            <th className={thClass}>{cc.colCost}</th>
          </tr>
        </thead>
        <tbody>
          {executions.map((execution) => {
            const statusMeta = getLatestExecutionStatus(execution, cc, t.cronWakeCadence);
            // 需处理（N-CRON-RUN-COMPLETED-BUT-DENIED）：被拒且无产出的完成运行换琥珀徽章。
            const permissionDenied = isPermissionDeniedExecution(execution);
            const wakeSkipText = wakeSkipSentence(execution, {
              silentLevel: cc.wakeSkipSilentLevel,
              dailyBudget: cc.wakeSkipDailyBudget,
              quietHours: cc.wakeSkipQuietHours,
              connectorLost: t.cronWakeCadence.connectorLost,
              nameLanguage: language,
              noDelta: t.cronWakeCadence.noDelta,
              generic: t.cronWakeCadence.skipGeneric,
            });
            const wakeDecision = wakeDecisionOf(execution);
            const deniedMarker = permissionDenied
              ? (execution.result as { permissionDenied: CronPermissionDeniedMarker }).permissionDenied
              : undefined;
            const lateApprovalStage = readLateApprovalStage(execution.result);
            const deniedSentence = deniedMarker
              ? cronPermissionDeniedRunSentence(deniedMarker, language, lateApprovalStage)
              : undefined;
            const incompleteReason = !isIncompleteCronExecution(execution)
              ? undefined
              : lateApprovalStage === 'continuing'
                ? cronRunContinuingSentence(language)
                : readCronDigestReason((execution.result as { digest?: unknown } | null | undefined)?.digest);
            const classified = execution.status === 'failed' && execution.error
              ? classifyCronFailure(execution.error)
              : undefined;
            const failureReason = classified?.kind === 'project_trust'
              ? cronProjectTrustFailureReason(language, classified.trustKind, classified.folderName)
              : classified?.kind === 'cloud_not_configured' || classified?.kind === 'cloud_unavailable'
                ? cronFailureSentence(classified.kind, classified, cc, language)
                : undefined;
            const rowReason = deniedSentence ?? wakeSkipText ?? incompleteReason ?? failureReason;
            const costRunsOn = execution.runsOn ?? runsOnByJobId?.[execution.jobId];
            const awaitingLabel = awaitingApprovalLabel(cc, awaitingByJobId?.get(execution.jobId), t);
            const isSelected = execution.id === selectedExecutionId;
            const rowTone = isSelected ? 'bg-zinc-800/80' : 'bg-zinc-900/40 hover:bg-zinc-800/50';
            return (
              <React.Fragment key={execution.id}>
                <tr
                  className={`cursor-pointer border-t border-zinc-800 transition-colors ${rowTone}`}
                  onClick={() => onSelectExecution(execution.id)}
                >
                  {jobNameById && (
                    <td className={`max-w-[200px] truncate text-zinc-200 ${tdClass}`}>
                      {jobNameById[execution.jobId] ?? (jobNamesLoaded ? cc.deletedTask : cc.jobNameUnavailable)}
                    </td>
                  )}
                  <td className={`whitespace-nowrap ${tdClass}`}>
                    {execution.status === 'running' && (awaitingByJobId?.has(execution.jobId) ?? false) ? (
                      <span
                        className="inline-block max-w-[180px] overflow-hidden text-ellipsis whitespace-nowrap rounded-full border border-badge-warning/40 bg-amber-500/15 px-2 py-1 align-middle text-xs text-badge-warning"
                        data-testid="cron-exec-awaiting-approval"
                        title={awaitingLabel ?? undefined}
                      >
                        {awaitingLabel ?? cc.awaitingApprovalBadge}
                      </span>
                    ) : permissionDenied ? (
                      <span
                        className="shrink-0 whitespace-nowrap rounded-full px-2 py-1 text-xs text-badge-warning bg-amber-500/10"
                        data-testid="cron-execution-permission-denied"
                      >
                        {statusMeta.label}
                      </span>
                    ) : (
                      <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-1 text-xs ${statusMeta.className}`}>
                        {statusMeta.label}
                      </span>
                    )}
                    {wakeDecision && (
                      <span className="mt-0.5 block max-w-[120px] truncate text-xs text-zinc-300" title={t.cronWakeCadence.decision[wakeDecision]} data-testid="cron-wake-decision">
                        {t.cronWakeCadence.decision[wakeDecision]}
                      </span>
                    )}
                  </td>
                  {runsOnByJobId && (
                    <td className={tdClass}>
                      <CronRunsOnPill
                        runsOn={execution.runsOn ?? runsOnByJobId[execution.jobId] ?? 'local'}
                        localLabel={cc.locationLocal}
                        cloudLabel={cc.locationCloud}
                      />
                    </td>
                  )}
                  <td className={`whitespace-nowrap text-zinc-300 tabular-nums ${tdClass}`}>{formatRunListTime(execution.scheduledAt, language)}</td>
                  <td className={`whitespace-nowrap text-zinc-400 tabular-nums ${tdClass}`}>{formatRunListTime(execution.startedAt, language)}</td>
                  <td className={`whitespace-nowrap text-zinc-300 ${tdClass}`}>{formatDuration(execution.duration, language)}</td>
                  <td className={`whitespace-nowrap text-zinc-300 tabular-nums ${tdClass}`} data-testid="cron-execution-cost-cell">{formatRunCostUsd(execution.cost, costRunsOn, execution.flatFee ? cc.costFlatFee : undefined)}</td>
                </tr>
                {rowReason && (
                  <tr
                    className={`cursor-pointer transition-colors ${rowTone}`}
                    onClick={() => onSelectExecution(execution.id)}
                  >
                    {/* 原因不进状态格：状态列保持徽章宽度，句子横跨整行，避免折成多行把表头挤竖。 */}
                    <td
                      colSpan={columnCount}
                      className={`px-2 pb-2 text-xs ${failureReason ? 'text-badge-danger' : 'text-zinc-500'}`}
                      data-testid={deniedSentence ? 'cron-execution-permission-denied-reason'
                        : wakeSkipText ? 'cron-wake-skip-reason'
                          : incompleteReason ? 'cron-execution-incomplete-reason'
                            : 'cron-execution-failure-reason'}
                    >
                      {!deniedSentence && !wakeSkipText && incompleteReason && execution.trigger?.kind === 'event'
                        ? <EventRunReason execution={execution} text={rowReason} />
                        : rowReason}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default CronExecutionList;
