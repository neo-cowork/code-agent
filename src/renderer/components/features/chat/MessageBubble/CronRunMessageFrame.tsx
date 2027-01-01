// ============================================================================
// Cron/heartbeat assistant text: hide snapshot blocks, show alert bodies
// without tags, and render each summary as a small card (no urgency line).
// ============================================================================

import React, { useMemo } from 'react';
import { resolveCronArtifactsForReview } from '@shared/cronArtifactPath';
import { splitCronRunReports } from '@shared/cronDeniedApprovalReplay';
import { readableCronRunText, splitCronRunMessage } from '@shared/cronRunMessage';
import { useCronStore } from '../../../../stores/cronStore';
import { useAppStore } from '../../../../stores/appStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { useI18n } from '../../../../hooks/useI18n';
import { CronRecordedActions } from '../../cron/CronRecordedActions';
import { useCronRecordedActions } from '../../cron/useCronRecordedActions';
import { CronArtifactRows } from '../../cron/CronArtifactRows';

export function useIsCronRunSession(sessionId: string | undefined): boolean {
  return useSessionStore((state) => {
    const id = sessionId || state.currentSessionId;
    if (!id) return false;
    const sessions = state.sessions ?? [];
    // Follow fork lineage up to the root session (bounded) so branched follow-up
    // sessions ("接着问这次运行") share the same cron message framing as the
    // original run record.
    let current = sessions.find((session) => session.id === id);
    let hops = 0;
    while (current && hops < 8) {
      const kind = current.origin?.kind;
      if (kind === 'cron' || kind === 'heartbeat') return true;
      const lineage = current.metadata?.forkLineage as { rootSessionId?: string; parentSessionId?: string } | undefined;
      const nextId = lineage?.rootSessionId || current.parentSessionId || lineage?.parentSessionId;
      if (!nextId || nextId === current.id) break;
      current = sessions.find((session) => session.id === nextId);
      hops += 1;
    }
    return false;
  });
}

function useRunWorkingDirectory(sessionId: string | undefined): string | undefined {
  const fromSession = useSessionStore((state) => {
    const id = sessionId || state.currentSessionId;
    if (!id) return undefined;
    return state.sessions?.find((session) => session.id === id)?.workingDirectory;
  });
  const fromApp = useAppStore((state) => state.workingDirectory);
  return fromSession || fromApp || undefined;
}

const CronRunSummaryCard: React.FC<{
  title: string;
  text: string;
  artifacts: ReturnType<typeof resolveCronArtifactsForReview>;
  renderSlice: (text: string) => React.ReactNode;
}> = ({ title, text, artifacts, renderSlice }) => {
  return (
    <div
      className="mt-2 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2"
      data-testid="cron-run-summary"
    >
      <div className="text-[11px] font-medium text-zinc-400">{title}</div>
      {text ? <div className="mt-1">{renderSlice(text)}</div> : null}
      {artifacts.length > 0 && <CronArtifactRows artifacts={artifacts} />}
    </div>
  );
};

export const CronRunMessageFrame: React.FC<{
  source: string;
  sessionId?: string;
  renderSlice: (text: string) => React.ReactNode;
}> = ({ source, sessionId, renderSlice }) => {
  const { t } = useI18n();
  const cwd = useRunWorkingDirectory(sessionId);
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === (sessionId || state.currentSessionId)));
  const execution = useCronStore((state) => session?.origin?.id
    ? state.executionsByJobId[session.origin.id]?.find((item) => item.id === session.sourceRunId)
    : undefined);
  // Executions list loaded for this job: a run missing from it (older than the window, job deleted)
  // can never be settled later, so fall back to the message artifacts instead of showing none.
  const executionsLoaded = useCronStore((state) => Boolean(session?.origin?.id && state.executionsByJobId[session.origin.id]));
  const jobId = session?.origin?.kind === 'cron' ? session.origin.id : undefined;
  const runId = session?.sourceRunId;
  const recorded = useCronRecordedActions(
    jobId && runId && session ? { jobId, id: runId, sessionId: session.id, pushNote: execution?.pushNote } : undefined,
    execution?.status,
  );
  const { disposition } = recorded;
  const result = execution?.result;
  const storedDigest = result && typeof result === 'object' && 'digest' in result ? result.digest : undefined;
  const storedArtifacts = storedDigest && typeof storedDigest === 'object' && 'artifacts' in storedDigest
    && Array.isArray(storedDigest.artifacts) && storedDigest.artifacts.every((item: unknown) => typeof item === 'string')
    ? storedDigest.artifacts as string[] : undefined;
  // A report from before a late approval keeps the files it could name, not the ones made after it.
  const earlierReport = useMemo(() => {
    const text = readableCronRunText(source);
    return text ? splitCronRunReports(result).earlier.find((report) => readableCronRunText(report.text) === text) : undefined;
  }, [source, result]);
  const segments = useMemo(() => splitCronRunMessage(source), [source]);
  return (
    <>
      {disposition && (
        <div data-testid="cron-run-observed-body">
          <CronRecordedActions rows={recorded.rows} disposition={disposition} />
        </div>
      )}
      {segments.map((segment, index) => {
        if (segment.kind === 'summary') {
          return (
            <CronRunSummaryCard
              key={`summary-${index}`}
              title={earlierReport ? t.cronDeniedReplay.earlierReport : t.cronCenter.runSummaryTitle}
              text={disposition ?? (recorded.loading ? '' : segment.text)}
              artifacts={resolveCronArtifactsForReview(
                earlierReport?.artifacts ?? storedArtifacts ?? (session?.sourceRunId && !executionsLoaded ? [] : segment.artifacts), cwd,
              )}
              renderSlice={renderSlice}
            />
          );
        }
        if (disposition && segment.kind === 'alert') {
          return <div key={`alert-${index}`} data-testid="cron-alert-body">{disposition}</div>;
        }
        if (disposition || recorded.loading || !segment.text.trim()) return null;
        return (
          <div
            key={`${segment.kind}-${index}`}
            data-testid={segment.kind === 'alert' ? 'cron-alert-body' : undefined}
          >
            {renderSlice(segment.text)}
          </div>
        );
      })}
    </>
  );
};
