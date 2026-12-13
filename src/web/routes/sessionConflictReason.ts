import { hasPendingPlanApproval } from '../../host/services/planning/planApprovalPending';
import { RUN_SESSION_CONFLICT_REASON } from '../../shared/contract/agentRunErrors';
import { hasPendingForegroundPermission } from '../foregroundPermissionRegistry';

export function sessionConflictReason(sessionId: string) {
  return hasPendingForegroundPermission(sessionId) || hasPendingPlanApproval(sessionId)
    ? RUN_SESSION_CONFLICT_REASON.AWAITING_CONFIRMATION
    : RUN_SESSION_CONFLICT_REASON.RUN_UNFINISHED;
}
