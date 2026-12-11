import { useEffect, useState } from 'react';
import type { CronEventDecision, CronJobExecution } from '@shared/contract';
import { CRON_EVENT_DECISIONS } from '@shared/constants';
import { useI18n } from '../../../hooks/useI18n';
import { cronRecordedAction } from '../../../i18n/cronRecordedAction';
import { cronClient } from '../../../services/cronClient';
import { useSessionStore } from '../../../stores/sessionStore';

type RunIdentity = Pick<CronJobExecution, 'id' | 'jobId' | 'sessionId' | 'pushNote'>;

const pendingReads = new Map<string, Promise<CronEventDecision[]>>();

function readRetainedDecisions(jobId: string, revision: string): Promise<CronEventDecision[]> {
  const readKey = JSON.stringify([jobId, revision]);
  const pending = pendingReads.get(readKey);
  if (pending) return pending;
  // The transcript, digest and history can be visible at the same time.
  const request = Promise.resolve()
    .then(() => cronClient.getEventDecisions(jobId, CRON_EVENT_DECISIONS.MAX_READ_LIMIT))
    .then((rows) => Array.isArray(rows) ? rows : [])
    .catch(() => [])
    .finally(() => { pendingReads.delete(readKey); });
  pendingReads.set(readKey, request);
  return request;
}

export function useCronRecordedActions(
  run: RunIdentity | undefined,
  revision: CronJobExecution['status'] | undefined,
) {
  const { language } = useI18n();
  const { jobId, id, sessionId, pushNote } = run ?? {};
  const blockedToolCount = useSessionStore((state) => {
    if (!sessionId || state.currentSessionId !== sessionId) return 0;
    return state.messages.reduce((count, message) => count + (message.toolResults?.filter((result) =>
      result.metadata?.code === 'OBSERVE_MODE_RECORDED' && result.metadata.executionStarted === false).length ?? 0), 0);
  });
  const version = JSON.stringify([revision, blockedToolCount, pushNote]);
  const key = jobId && id && sessionId ? JSON.stringify([jobId, id, sessionId]) : undefined;
  const [snapshot, setSnapshot] = useState<{
    key: string;
    version: string;
    rows: CronEventDecision[];
  }>();
  useEffect(() => {
    if (!key || !jobId) return;
    let cancelled = false;
    void readRetainedDecisions(jobId, version).then((decisions) => {
      if (cancelled) return;
      const rows = decisions.filter((row) =>
        row.jobId === jobId && row.runId === id && row.kind === 'action' && row.decision === 'would_act');
      // A refresh can fail or the bounded ledger can age out. Previously read
      // interceptions remain true for this execution even if the next read is empty.
      setSnapshot((previous) => ({
        key, version, rows: rows.length > 0 || previous?.key !== key ? rows : previous.rows,
      }));
    });
    return () => { cancelled = true; };
  }, [key, jobId, id, version]);

  const current = key && snapshot?.key === key ? snapshot : undefined;
  const rows = current?.rows ?? [];
  const copy = cronRecordedAction[language];
  return {
    rows,
    disposition: rows.length > 0 ? copy.disposition
      : (key && blockedToolCount > 0) || pushNote === 'observe-mode' ? copy.blockedWithoutRecord : undefined,
    loading: Boolean(key && current?.version !== version),
  };
}
