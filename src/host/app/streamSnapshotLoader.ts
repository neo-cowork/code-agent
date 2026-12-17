import type { Session } from '../../shared/contract';
import { classifyCronFailure } from '../../shared/utils/cronFailureClassification';
import { loadCronExecutionById, loadCronExecutionsForSessions } from '../cron/cronPersistence';
import { loadStreamSnapshot, type PersistedSnapshot } from '../session/streamSnapshot';

type StreamSnapshotSession = Pick<Session, 'id' | 'workingDirectory' | 'sourceRunId' | 'type' | 'origin'>;

function isCronProducedSession(session: StreamSnapshotSession): boolean {
  if (session.sourceRunId?.trim()) return true;
  if (session.type === 'schedule' || session.type === 'heartbeat') return true;
  return session.origin?.kind === 'cron' || session.origin?.kind === 'heartbeat';
}

function hasMatchingTerminalTimeLimitEvidence(session: StreamSnapshotSession, snapshot: PersistedSnapshot): boolean {
  try {
    const sourceRunId = session.sourceRunId?.trim();
    const execution = sourceRunId
      ? loadCronExecutionById(sourceRunId) ?? loadCronExecutionsForSessions([session.id])[session.id]
      : loadCronExecutionsForSessions([session.id])[session.id];
    if (execution?.status !== 'failed') return false;
    if (classifyCronFailure(execution.error).kind !== 'timeout') return false;
    if (sourceRunId && execution.id !== sourceRunId) return false;
    if (sourceRunId && execution.sessionId && execution.sessionId !== session.id) return false;
    const startedAt = execution.startedAt ?? execution.scheduledAt;
    const completedAt = execution.completedAt;
    return completedAt !== undefined && startedAt <= snapshot.updatedAt && snapshot.updatedAt <= completedAt;
  } catch {
    return false;
  }
}

export function loadStreamSnapshotForSession(session: StreamSnapshotSession): PersistedSnapshot | null {
  const snapshot = loadStreamSnapshot({ workingDir: session.workingDirectory, sessionId: session.id });
  if (!snapshot || !isCronProducedSession(session)) return snapshot;
  if (snapshot.interruptionReason && snapshot.interruptionReason !== 'user') return snapshot;
  return hasMatchingTerminalTimeLimitEvidence(session, snapshot) ? null : snapshot;
}
