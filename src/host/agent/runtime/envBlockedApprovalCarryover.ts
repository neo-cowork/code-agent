// ============================================================================
// Env-blocked batch approval carryover
// ----------------------------------------------------------------------------
// Converts one successful machine withdrawal into a narrow same-process resume
// credential. The permission island owns the user-facing resolution; this module
// is the conservative boundary that decides whether the withdrawn request may
// continue without a duplicate card.
// ============================================================================

import type { PermissionRequest, PermissionRequestOrigin } from '../../../shared/contract/permission';
import { recordEnvBlockedSiblingApproval } from '../../permissions/parkedCallApproval';
import {
  envBlockedBatchCalendarReadScopeCovers,
  envBlockedSiblingCarryoverContext,
  envBlockedToolBatchApprovalArgs,
} from './envBlockedToolBatch';

/** Record the interrupted sibling only when batch provenance, exact args, and the existing grant-eligibility policy all agree. */
export function recordEnvBlockedSiblingCarryover(input: {
  toolBatch?: PermissionRequestOrigin['toolBatch'];
  request: Pick<PermissionRequest, 'sessionId' | 'tool' | 'parentToolUseId' | 'forceConfirm' | 'details'>;
}): boolean {
  const toolBatch = input.toolBatch;
  if (!toolBatch) return false;
  const carryover = envBlockedSiblingCarryoverContext(toolBatch);
  if (input.request.tool !== carryover?.toolName) return false;
  if (input.request.parentToolUseId !== toolBatch.toolCallId) return false;
  if (input.request.forceConfirm === true || input.request.details?.grantEligible !== true) return false;
  const args = envBlockedToolBatchApprovalArgs(toolBatch);
  if (args === undefined) return false;
  // Cancellation and grant eligibility are not consent. The approved blocker and the
  // interrupted sibling must both be inside the exact read scopes that were placed on
  // the batch confirmation card before the user clicked it.
  if (!envBlockedBatchCalendarReadScopeCovers(toolBatch, carryover.blockerArgs)) return false;
  if (!envBlockedBatchCalendarReadScopeCovers(toolBatch, args)) return false;
  return recordEnvBlockedSiblingApproval({
    sessionId: input.request.sessionId,
    runId: toolBatch.runId,
    tool: input.request.tool,
    args,
    blockerClass: carryover.blockerClass,
  });
}
