import type { ResolvedParkedApprovalReceipt } from '../../../shared/contract/sessionAutomation';
import type { PermissionDecisionRecord } from '../core/repositories/PermissionDecisionRepository';

// Built-in tool schemas with a required command, file_path, path or pattern in
// the legacy ledger. A valid call to one of these can target a literal with
// the same spelling as the tool (e.g. Write creating a file named "Write").
const toolsWithRequiredSummaryArg = new Set([
  'append', 'bash', 'blob', 'docedit', 'edit', 'glob', 'grep', 'local_speech_to_text',
  'lsp', 'ppt_edit', 'read', 'read_docx', 'read_pdf', 'read_xlsx', 'readdocument',
  'request_directory', 'skill', 'write',
]);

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
    // Older recordDecision versions also wrote traces when falling back to
    // toolName. In that shape, only infer a target if the tool required one.
    const summaryIsTarget = summary && decision.trace && (
      summary !== decision.toolName || toolsWithRequiredSummaryArg.has(decision.toolName.toLowerCase())
    );
    return [{
      id: decision.id,
      decision: resolvedDecision,
      toolName: decision.toolName,
      summary,
      ...(summaryIsTarget ? { summaryIsTarget: true as const } : {}),
      resolvedAt: decision.recordedAt,
    }];
  });
}
