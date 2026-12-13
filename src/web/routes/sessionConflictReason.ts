import { hasPendingPlanForRun } from '../../host/services/planning/planApprovalPending';
import { RUN_SESSION_CONFLICT_REASON } from '../../shared/contract/agentRunErrors';
import { hasPendingForegroundPermission } from '../foregroundPermissionRegistry';

export async function sessionConflictReason(sessionId: string, runId?: string) {
  return hasPendingForegroundPermission(sessionId) || await hasPendingPlanForRun(sessionId, runId)
    ? RUN_SESSION_CONFLICT_REASON.AWAITING_CONFIRMATION
    : RUN_SESSION_CONFLICT_REASON.RUN_UNFINISHED;
}
