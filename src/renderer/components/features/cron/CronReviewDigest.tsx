// ============================================================================
// Inbox digest line. Records that stored artifact paths expand into file rows.
// Older records (count only) stay a plain "{count} artifacts" line.
// ============================================================================

import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { SessionAutomationConfig } from '@shared/contract';
import type { CronStoredArtifact } from '@shared/cronArtifactPath';
import { readCronDigestReason } from '@shared/cronRunDigest';
import { useI18n } from '../../../hooks/useI18n';
import { GhostButton } from '../../primitives';
import { cronClient } from '../../../services/cronClient';
import { CronRecordedActions } from './CronRecordedActions';
import { useCronRecordedActions } from './useCronRecordedActions';
import { CronArtifactRows } from './CronArtifactRows';
import { interpolatePlural } from '../../../i18n/interpolate';

type ReviewDigest = NonNullable<NonNullable<SessionAutomationConfig['pendingReview']>['digest']>;

<<<<<<< HEAD
type ReviewRun = { jobId: string; sessionId: string; executionId?: string };
type Execution = Awaited<ReturnType<typeof cronClient.getExecutionForSession>>;

function useReviewExecution(run: ReviewRun | undefined) {
  const { jobId, sessionId, executionId } = run ?? {};
  const key = jobId && sessionId ? JSON.stringify([jobId, sessionId, executionId]) : undefined;
  const [result, setResult] = useState<{ key: string; execution: Execution }>();
  useEffect(() => {
    if (!key || !jobId || !sessionId) return;
    let live = true;
    void Promise.resolve()
      .then(() => cronClient.getExecutionForSession(jobId, sessionId))
      .then((execution) => execution?.jobId === jobId && execution.sessionId === sessionId
        && (!executionId || execution.id === executionId) ? execution : null)
      .catch(() => null)
      .then((execution) => { if (live) setResult({ key, execution }); });
    return () => { live = false; };
  }, [key, jobId, sessionId, executionId]);
  return { execution: key && result?.key === key ? result.execution : null, loading: Boolean(key && result?.key !== key) };
}

function visibleSummary(summaryLine: string | undefined): string | undefined {
  if (!summaryLine) return undefined;
  const kept = summaryLine
    .split(/\r?\n/)
    .filter((line) => !/^\s*urgency\s*:/i.test(line))
    .join('\n')
    .trim();
  return kept || undefined;
}

=======
>>>>>>> origin/main
function storedArtifacts(digest: ReviewDigest): CronStoredArtifact[] {
  if (!Array.isArray(digest.artifacts)) return [];
  const stored: CronStoredArtifact[] = [];
  for (const item of digest.artifacts) {
    if (!item || typeof item.path !== 'string' || !item.path.trim()) continue;
    stored.push({ path: item.path, openable: item.openable === true });
  }
  return stored;
}

export const CronReviewDigest: React.FC<{
  digest: ReviewDigest;
  trailing?: React.ReactNode;
  run?: ReviewRun;
}> = ({ digest, trailing, run }) => {
  const { t } = useI18n();
  const cc = t.cronCenter;
  const artifacts = storedArtifacts(digest);
<<<<<<< HEAD
  const { execution, loading } = useReviewExecution(run);
  const recorded = useCronRecordedActions(execution ?? undefined, execution?.status);
  const summary = recorded.disposition ?? (loading || recorded.loading
    ? undefined : visibleSummary(digest.summaryText ?? digest.summaryLine));
=======
  // Records persisted by earlier builds still carry machine lines (urgency header, outcome marker).
  const summary = readCronDigestReason({ summary: digest.summaryText ?? digest.summaryLine });
>>>>>>> origin/main
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const label = interpolatePlural(cc.inboxDigestArtifacts, digest.artifactCount);

  return (
    <div data-testid="automation-review-digest">
      <div className="flex min-w-0 items-start gap-1.5 text-[11px] text-zinc-500">
        {artifacts.length > 0 ? (
          <GhostButton
            type="button"
            size="sm"
            data-testid="automation-review-digest-toggle"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            leftIcon={<ChevronRight className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} />}
            className="h-auto shrink-0 px-1 py-0 text-[11px]"
          >
            {label}
          </GhostButton>
        ) : (
          <span className="shrink-0">{label}</span>
        )}
        {summary && (
          <div className="min-w-0 flex-1">
            <div data-testid="automation-review-summary" className={`whitespace-pre-wrap break-words ${summaryOpen ? '' : 'line-clamp-2'}`}>
              {summaryOpen && recorded.disposition
                ? <CronRecordedActions rows={recorded.rows} disposition={recorded.disposition} />
                : <>· {summary}</>}
            </div>
            <GhostButton
              type="button"
              size="sm"
              data-testid="automation-review-summary-toggle"
              aria-expanded={summaryOpen}
              onClick={() => setSummaryOpen((value) => !value)}
              className="h-auto px-1 py-0 text-[11px]"
            >
              {summaryOpen ? cc.inboxDigestCollapse : cc.inboxDigestExpand}
            </GhostButton>
          </div>
        )}
        {trailing}
      </div>
      {open && artifacts.length > 0 && <CronArtifactRows artifacts={artifacts} />}
    </div>
  );
};
