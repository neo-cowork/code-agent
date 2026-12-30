import React, { useEffect, useState } from 'react';
import type {
  DeniedApprovalReplayResult,
  UnattendedApprovalDenial,
} from '@shared/contract/cron';
import { isReplayableUnattendedDenial } from '@shared/cronDeniedApprovalReplay';
import { useI18n } from '../../../hooks/useI18n';
import { cronClient } from '../../../services/cronClient';
import { Button } from '../../primitives/Button';
import { CronRunText } from './CronRunText';
import {
  cleanReplayOutput,
  deniedStepKind,
  describeDeniedStep,
  presentReplayOutput,
} from './deniedReplayPresentation';

interface DeniedApprovalReplaySectionProps {
  executionId?: string;
  denials: readonly UnattendedApprovalDenial[];
  replays: readonly DeniedApprovalReplayResult[];
  onReplayed?: (replay?: DeniedApprovalReplayResult) => void;
  compact?: boolean;
}

const IN_PROGRESS_STATUSES = new Set(['waiting_for_run', 'continuing']);

export const DeniedApprovalReplaySection: React.FC<DeniedApprovalReplaySectionProps> = ({
  executionId,
  denials,
  replays,
  onReplayed,
  compact = false,
}) => {
  const { t, language } = useI18n();
  const copy = t.cronDeniedReplay;
  const lang = language === 'en' ? 'en' : 'zh';

  const [runningById, setRunningById] = useState<Record<string, boolean>>({});
  const [localReplays, setLocalReplays] = useState<Record<string, DeniedApprovalReplayResult>>({});
  const [unavailableById, setUnavailableById] = useState<Record<string, boolean>>({});
  const [failedRequestById, setFailedRequestById] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setRunningById({});
    setLocalReplays({});
    setUnavailableById({});
    setFailedRequestById({});
  }, [executionId]);

  const replayableDenials = denials.filter(isReplayableUnattendedDenial);

  const replaysById = new Map<string, DeniedApprovalReplayResult>();
  for (const [id, item] of Object.entries(localReplays)) replaysById.set(id, item);
  // Stored state from props (including Feishu decisions & completed continuations) supersedes local pending state.
  for (const item of replays) replaysById.set(item.approvalId, item);

  const denialsById = new Map(replayableDenials.map((denial) => [denial.approvalId, denial]));
  const pendingDenials = replayableDenials.filter((denial) => !replaysById.has(denial.approvalId));
  const resolvedReplays = Array.from(replaysById.values());

  const showPending = Boolean(executionId) && pendingDenials.length > 0;
  const showResults = resolvedReplays.length > 0;
  if (!showPending && !showResults) return null;

  const activePendingCount = pendingDenials.filter((denial) => !unavailableById[denial.approvalId]).length;

  const handleApproveAndContinue = async (approvalId: string) => {
    if (!executionId || runningById[approvalId]) return;
    setRunningById((prev) => ({ ...prev, [approvalId]: true }));
    setFailedRequestById((prev) => ({ ...prev, [approvalId]: false }));
    try {
      const outcome = await cronClient.replayDeniedApproval(executionId, approvalId);
      if (outcome.status === 'executed' || outcome.status === 'queued' || outcome.status === 'continuing') {
        setLocalReplays((prev) => ({ ...prev, [approvalId]: outcome.replay }));
        onReplayed?.(outcome.replay);
      } else if (outcome.status === 'already_replayed' || outcome.status === 'declined') {
        const existingReplay = outcome.replay;
        if (existingReplay) {
          setLocalReplays((prev) => ({ ...prev, [approvalId]: existingReplay }));
        } else if (outcome.status === 'declined') {
          setLocalReplays((prev) => ({
            ...prev,
            [approvalId]: {
              approvalId,
              tool: denialsById.get(approvalId)?.tool ?? 'tool',
              status: 'declined',
              executedAt: Date.now(),
              continuationState: 'declined',
            },
          }));
        }
        onReplayed?.(existingReplay);
      } else {
        setUnavailableById((prev) => ({ ...prev, [approvalId]: true }));
      }
    } catch {
      setFailedRequestById((prev) => ({ ...prev, [approvalId]: true }));
    } finally {
      setRunningById((prev) => ({ ...prev, [approvalId]: false }));
    }
  };

  return (
    <div className={compact ? 'mt-2 space-y-2' : 'mt-3 space-y-3'} data-testid="denied-approval-replay-section">
      {showPending && (
        <div
          className={`rounded-lg border border-badge-warning/30 bg-amber-500/5 ${compact ? 'px-2.5 py-2' : 'px-3 py-2.5'}`}
          data-testid="denied-approval-replay-pending"
        >
          {activePendingCount > 0 && (
            <p className="text-xs font-medium text-badge-warning" data-testid="denied-approval-replay-banner">
              {activePendingCount === 1
                ? copy.bannerSingle
                : copy.bannerMultiple.replace('{count}', String(activePendingCount))}
            </p>
          )}
          <div className={activePendingCount > 0 ? 'mt-2 space-y-2' : 'space-y-2'}>
            {pendingDenials.map((denial) => {
              const isRunning = Boolean(runningById[denial.approvalId]);
              const isUnavailable = Boolean(unavailableById[denial.approvalId]);
              const hasFailedRequest = Boolean(failedRequestById[denial.approvalId]);
              const stepText = copy.stepSentence.replace('{step}', describeDeniedStep(denial, copy, lang, t));

              return (
                <div
                  key={denial.approvalId}
                  className="flex flex-wrap items-center justify-between gap-2"
                  data-testid="denied-approval-replay-item"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-zinc-200" data-testid="denied-approval-replay-step">
                      {stepText}
                    </p>
                    {denial.argsPreview && (
                      <details className="mt-1 text-[11px] text-zinc-400" data-testid="denied-approval-replay-preview">
                        <summary className="cursor-pointer">{copy.checkBeforeApprove}</summary>
                        <div className="mt-1 whitespace-pre-wrap break-words">{denial.argsPreview}</div>
                      </details>
                    )}
                    {isUnavailable && (
                      <p className="mt-1 text-xs text-zinc-400" data-testid="denied-approval-replay-unavailable">
                        {copy.unavailable}
                      </p>
                    )}
                    {!isUnavailable && hasFailedRequest && (
                      <p className="mt-1 text-xs text-badge-danger" data-testid="denied-approval-replay-error">
                        {copy.replayFailedGeneric}
                      </p>
                    )}
                  </div>
                  {!isUnavailable && (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      loading={isRunning}
                      disabled={isRunning}
                      onClick={() => { void handleApproveAndContinue(denial.approvalId); }}
                      data-testid="denied-approval-replay-action"
                    >
                      {isRunning ? copy.stateRunning : copy.actionButton}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showResults && (
        <div
          className={`rounded-lg border border-zinc-800 bg-zinc-900/70 ${compact ? 'px-2.5 py-2' : 'px-3 py-2.5'}`}
          data-testid="denied-approval-replay-results"
        >
          <h6 className="text-xs font-medium text-zinc-400" data-testid="denied-approval-replay-results-title">
            {copy.replaySectionTitle}
          </h6>
          <div className="mt-2 space-y-2">
            {resolvedReplays.map((replay) => {
              const isWaiting = replay.status === 'waiting_for_run';
              const isContinuing = replay.status === 'continuing';
              const isInProgress = IN_PROGRESS_STATUSES.has(replay.status);
              const isDeclined = replay.status === 'declined';
              const succeeded = replay.status === 'succeeded';
              const denial = denialsById.get(replay.approvalId);
              const view = presentReplayOutput(replay.output, deniedStepKind(denial));
              const technical = succeeded ? cleanReplayOutput(replay.output) : replay.error?.trim();
              const badgeLabel = isWaiting
                ? copy.stateWaiting
                : isContinuing
                  ? copy.stateRunning
                  : isDeclined
                    ? copy.stateDeclined
                    : succeeded
                      ? copy.stateDone
                      : copy.stateFailed;
              const badgeClass = isInProgress
                ? 'bg-amber-500/10 text-badge-warning'
                : isDeclined
                  ? 'bg-zinc-700/40 text-zinc-300'
                  : succeeded
                    ? 'bg-emerald-500/10 text-badge-success'
                    : 'bg-red-500/10 text-badge-danger';

              return (
                <div
                  key={replay.approvalId}
                  className="rounded-md border border-zinc-800/80 bg-zinc-950/60 p-2"
                  data-testid="denied-approval-replay-result-item"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-zinc-200">
                      {describeDeniedStep(denial ?? replay, copy, lang, t)}
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] ${badgeClass}`}
                      data-testid="denied-approval-replay-status"
                    >
                      {badgeLabel}
                    </span>
                  </div>
                  {isInProgress || isDeclined ? null : succeeded ? (
                    <div className="mt-1.5 text-xs text-zinc-200" data-testid="denied-approval-replay-output">
                      {replay.continuationSummary ? (
                        <p className="whitespace-pre-wrap break-words"><CronRunText text={replay.continuationSummary} /></p>
                      ) : (
                        <>
                          {view.kind === 'listing' && (
                            view.names.length === 0 ? (
                              <p>{copy.resultListingEmpty}</p>
                            ) : (
                              <>
                                <p>
                                  {view.names.length + view.hidden === 1
                                    ? copy.resultListingOne
                                    : copy.resultListingOther.replace('{count}', String(view.names.length + view.hidden))}
                                </p>
                                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                                  {view.names.map((name) => <li key={name} className="break-all">{name}</li>)}
                                </ul>
                                {view.hidden > 0 && (
                                  <p className="mt-1 text-zinc-400">{copy.resultListingMore.replace('{count}', String(view.hidden))}</p>
                                )}
                              </>
                            )
                          )}
                          {view.kind === 'text' && <p className="whitespace-pre-wrap break-words">{view.text}</p>}
                          {view.kind === 'summary' && <p>{copy.resultDoneSummary}</p>}
                          {view.kind === 'empty' && <p>{copy.replayEmptyOutput}</p>}
                        </>
                      )}
                    </div>
                  ) : (
                    <p
                      className="mt-1.5 whitespace-pre-wrap break-words text-xs text-badge-danger"
                      data-testid="denied-approval-replay-failed-text"
                    >
                      {/* The approved step may well have run: say what happened, not "this step failed". */}
                      {replay.continuationSummary?.trim()
                        ? <CronRunText text={replay.continuationSummary.trim()} />
                        : replay.continuationState === 'stopped' && replay.output && !replay.error
                          ? copy.stepDoneRestUnfinished
                          : copy.replayFailedGeneric}
                    </p>
                  )}
                  {!isInProgress && !isDeclined && technical && (
                    <details className="mt-2" data-testid="denied-approval-replay-technical">
                      <summary className="cursor-pointer text-xs text-zinc-400">{copy.technicalDetails}</summary>
                      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] text-zinc-400">
                        {technical}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
