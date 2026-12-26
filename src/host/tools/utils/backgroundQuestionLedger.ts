import type { ExpiredDecisionKind } from '../../../shared/ipc/handlers';
import type { UserQuestionRequest } from '../../../shared/contract/question';
import type { BackgroundUserQuestionPayload } from '../../../shared/contract/pendingApproval';
import { getDatabase } from '../../services/core/databaseService';
import type { PendingApprovalRepository } from '../../services/core/repositories/PendingApprovalRepository';

export const USER_QUESTION_DECISION_KIND: ExpiredDecisionKind = 'user_question';

const live = new Map<string, { helperId: string; abort: () => void }>();
const shutdownHelpers = new Set<string>();
let shuttingDown = false;

export function beginBackgroundQuestionShutdown(): void {
  shuttingDown = true;
  for (const { helperId } of live.values()) shutdownHelpers.add(helperId);
}

export function hasBackgroundQuestionAtShutdown(agentId: string): boolean {
  return shutdownHelpers.has(agentId);
}

export function hasLiveBackgroundQuestion(helperId: string): boolean {
  return [...live.values()].some((question) => question.helperId === helperId);
}

export function abortBackgroundQuestionsForHelper(helperId: string): void {
  for (const question of live.values()) {
    if (question.helperId === helperId) question.abort();
  }
}

export function persistBackgroundQuestion(
  request: UserQuestionRequest,
  requesterName: string,
  abort: () => void,
): ((outcome: 'answered' | 'declined' | 'cancelled' | 'expired') => void) | undefined {
  const { sessionId } = request;
  const helperId = request.agentId ?? request.requesterTaskId;
  const db = getDatabase();
  if (!helperId || !sessionId || shuttingDown || !db.isReady || db.isDegradedMode()) return undefined;
  const repo: PendingApprovalRepository = db.getPendingApprovalRepo();
  const payload: BackgroundUserQuestionPayload = {
    request: { ...request, sessionId },
    requesterName,
    sessionId,
    askedAt: request.timestamp,
  };
  repo.insert({
    id: request.id,
    kind: 'user_question',
    agentId: helperId,
    agentName: requesterName,
    coordinatorId: sessionId,
    payload,
    submittedAt: request.timestamp,
  });
  live.set(request.id, { helperId, abort });
  return (outcome) => {
    if (!shuttingDown || outcome === 'answered' || outcome === 'declined') {
      repo.resolve({
        id: request.id,
        status: outcome === 'answered' ? 'approved' : 'rejected',
        feedback: outcome,
        resolvedAt: Date.now(),
      });
    }
    live.delete(request.id);
  };
}
