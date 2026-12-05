import type { UserQuestionRequest } from '../../../shared/contract/question';
import type { BackgroundUserQuestionPayload } from '../../../shared/contract/pendingApproval';
import { getDatabase } from '../../services/core/databaseService';
import type { PendingApprovalRepository } from '../../services/core/repositories/PendingApprovalRepository';

export const USER_QUESTION_DECISION_KIND = '用户问题';

const live = new Map<string, { agentId: string; abort: () => void }>();
const shutdownHelpers = new Set<string>();
let shuttingDown = false;

export function beginBackgroundQuestionShutdown(): void {
  shuttingDown = true;
  for (const { agentId } of live.values()) shutdownHelpers.add(agentId);
}

export function hasBackgroundQuestionAtShutdown(agentId: string): boolean {
  return shutdownHelpers.has(agentId);
}

export function abortBackgroundQuestionsForHelper(agentId: string): void {
  for (const question of live.values()) {
    if (question.agentId === agentId) question.abort();
  }
}

export function persistBackgroundQuestion(
  request: UserQuestionRequest,
  requesterName: string,
  abort: () => void,
): ((outcome: 'answered' | 'declined' | 'cancelled' | 'expired') => void) | undefined {
  const { agentId, sessionId } = request;
  const db = getDatabase();
  if (!agentId || !sessionId || shuttingDown || !db.isReady || db.isDegradedMode()) return undefined;
  const repo: PendingApprovalRepository = db.getPendingApprovalRepo();
  const payload: BackgroundUserQuestionPayload = {
    request: { ...request, agentId, sessionId },
    requesterName,
    sessionId,
    askedAt: request.timestamp,
  };
  repo.insert({
    id: request.id,
    kind: 'user_question',
    agentId,
    agentName: requesterName,
    coordinatorId: sessionId,
    payload,
    submittedAt: request.timestamp,
  });
  live.set(request.id, { agentId, abort });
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
