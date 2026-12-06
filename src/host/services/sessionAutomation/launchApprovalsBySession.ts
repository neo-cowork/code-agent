import type { SwarmLaunchRequest } from '../../../shared/contract/swarm';
import { LAUNCH_EXPIRY_FEEDBACK_PREFIX, LAUNCH_RESTART_FEEDBACK_PREFIX } from '../../../shared/constants/pendingApproval';
import { getSwarmLaunchApprovalGate } from '../../agent/swarmLaunchApproval';
import { getDatabase } from '../core/databaseService';
import { createLogger } from '../infra/logger';

const logger = createLogger('LaunchApprovalsBySession');

export function listLaunchApprovalsBySession(sessionId: string): SwarmLaunchRequest[] {
  const rows = getDatabase().getPendingApprovalRepo().listLaunchRowsBySession(sessionId);
  const gate = getSwarmLaunchApprovalGate();
  const requests: SwarmLaunchRequest[] = [];
  for (const row of rows) {
    if (row.status === 'orphaned') continue;
    if (row.status === 'pending' && !gate.hasLiveWaiter(row.id)) {
      logger.warn('Session launch approval skipped: no live waiter', { sessionId, requestId: row.id });
      continue;
    }

    // The query already checks the JSON and session id. Legacy or incomplete payloads
    // without a run scope and task list cannot be replayed as a Swarm event.
    const payload = JSON.parse(row.payloadJson) as Partial<SwarmLaunchRequest>;
    if (!payload.runId || !payload.treeId || !Array.isArray(payload.tasks)) {
      logger.warn('Session launch approval skipped: incomplete payload', { sessionId, requestId: row.id });
      continue;
    }
    const request: SwarmLaunchRequest = {
      ...payload as SwarmLaunchRequest,
      id: row.id,
      status: row.status,
      requestedAt: row.submittedAt,
      resolvedAt: row.resolvedAt ?? undefined,
    };
    if (row.status === 'rejected' && row.feedback?.startsWith(LAUNCH_EXPIRY_FEEDBACK_PREFIX)) {
      const minutes = /^(\d+) minutes\./.exec(row.feedback.slice(LAUNCH_EXPIRY_FEEDBACK_PREFIX.length));
      request.voidReason = 'timeout';
      request.waitedMinutes = minutes ? Number(minutes[1]) : undefined;
      delete request.feedback;
    } else if (row.status === 'rejected' && row.feedback?.startsWith(LAUNCH_RESTART_FEEDBACK_PREFIX)) {
      request.voidReason = 'run_ended';
      delete request.feedback;
    } else if (row.feedback !== null) {
      request.feedback = row.feedback;
    }
    requests.push(request);
  }
  return requests;
}
