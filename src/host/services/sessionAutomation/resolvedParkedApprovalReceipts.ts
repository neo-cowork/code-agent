import type { ResolvedParkedApprovalReceipt } from '../../../shared/contract/sessionAutomation';
import type { PermissionDecisionRecord } from '../core/repositories/PermissionDecisionRepository';

/**
 * Unattended run approvals enter the parked path before the permission ledger is written.
 * Requiring reason='user' excludes machine timeout/cancellation and policy decisions.
 */
export function projectResolvedParkedApprovals(
  decisions: readonly PermissionDecisionRecord[],
): ResolvedParkedApprovalReceipt[] {
  return decisions.flatMap((decision) => {
    if (decision.reason !== 'user') return [];
    const resolvedDecision = decision.historyOutcome === 'ask-approved'
      ? 'approved'
      : decision.historyOutcome === 'ask-denied'
        ? 'rejected'
        : null;
    if (!resolvedDecision) return [];
    const summary = decision.summary?.trim() ?? '';
    return [{
      id: decision.id,
      decision: resolvedDecision,
      toolName: decision.toolName,
      summary,
      // recordDecision writes a trace together with the command/path/pattern;
      // its summary is never a display fallback. Older untagged data can be.
      ...(summary && decision.trace ? { summaryIsTarget: true as const } : {}),
      resolvedAt: decision.recordedAt,
    }];
  });
}
