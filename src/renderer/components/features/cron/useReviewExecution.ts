import { useEffect, useState } from 'react';
import { cronClient } from '../../../services/cronClient';

export type ReviewRun = { jobId: string; sessionId: string; executionId?: string };
type Execution = Awaited<ReturnType<typeof cronClient.getExecutionForSession>>;

export function useReviewExecution(run: ReviewRun | undefined) {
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
