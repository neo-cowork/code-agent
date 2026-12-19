import type { PendingApprovalKind, PendingApprovalRecord } from '../../shared/contract/pendingApproval';
import { getSwarmLaunchApprovalGate } from '../agent/swarmLaunchApproval';
import { getDatabase } from '../services/core/databaseService';
import { getTaskManager } from '../task/TaskManager';
import { listPendingUserQuestions } from '../tools/utils/userQuestionPrompt';

const SESSION_PENDING_APPROVAL_KINDS: readonly PendingApprovalKind[] = [
  'tool_approval',
  'directory_access',
  'user_question',
  'plan',
];

function pendingApprovalRowSessionId(row: PendingApprovalRecord): string | null {
  try {
    const parsed = JSON.parse(row.payloadJson) as {
      sessionId?: unknown;
      argsRef?: { sessionId?: unknown };
      request?: { sessionId?: unknown };
      scope?: { sessionId?: unknown };
    } | null;
    if (typeof parsed?.argsRef?.sessionId === 'string' && parsed.argsRef.sessionId) {
      return parsed.argsRef.sessionId;
    }
    if (typeof parsed?.sessionId === 'string' && parsed.sessionId) {
      return parsed.sessionId;
    }
    if (typeof parsed?.request?.sessionId === 'string' && parsed.request.sessionId) {
      return parsed.request.sessionId;
    }
    // Team plan rows store the run scope; their coordinatorId is a scoped agent id, not a session.
    if (typeof parsed?.scope?.sessionId === 'string' && parsed.scope.sessionId) {
      return parsed.scope.sessionId;
    }
  } catch {
    // Malformed payload falls back to coordinatorId below.
  }
  return row.coordinatorId ?? null;
}

/**
 * Returns true when the session currently has an actionable pending user input:
 * an unresolved permission request, ask_user_question, team launch gate, or
 * persisted parked approval. A merely parked durable run waiting for Continue
 * does not count.
 */
export function hasSessionActionablePendingInput(sessionId: string): boolean {
  try {
    if (listPendingUserQuestions().some((request) => request.sessionId === sessionId)) {
      return true;
    }
  } catch {
    // Ignore when question prompt store is unavailable.
  }

  try {
    // As in the inbox, a persisted launch alone cannot accept an answer after restart.
    const gate = getSwarmLaunchApprovalGate();
    if (gate.getPendingRequests().some((request) => request.sessionId === sessionId && gate.hasLiveWaiter(request.id))) {
      return true;
    }
  } catch {
    // Ignore when swarm launch gate is unavailable.
  }

  try {
    if (getTaskManager().listPendingPermissionRequests().some((request) => request.sessionId === sessionId)) {
      return true;
    }
  } catch {
    // Ignore when TaskManager is not initialized in stripped unit harnesses.
  }

  try {
    const db = getDatabase();
    if (!db.isReady) return false;
    const repo = db.getPendingApprovalRepo();
    for (const kind of SESSION_PENDING_APPROVAL_KINDS) {
      if (repo.listByKindAndStatus(kind, 'pending').some((row) => pendingApprovalRowSessionId(row) === sessionId)) {
        return true;
      }
    }
  } catch {
    // Ignore when database is unavailable.
  }

  return false;
}
