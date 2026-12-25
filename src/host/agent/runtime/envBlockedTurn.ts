import { OFFLINE_RESUME_TIMEOUT_MS } from '../../../shared/constants/envResume';
import { classifyError } from '../../model/errorClassifier';
import { resolveProviderBaseUrl } from '../../model/providers/providerResolution';
import { probeOfflineNetwork } from '../../permissions/envAssist/probes/offlineProbe';
import type { RunEnvelope } from '../../../shared/contract/durableRun';
import type { AgentEvent, ModelConfig, ToolCall } from '../../../shared/contract';
import { EnvBlockedError } from '../../permissions/envAssist/EnvBlockedError';
import { resolveLoginExpiredTarget } from '../../permissions/envAssist/loginRecovery';
import { hasFreshNativeRefusal } from '../../permissions/envAssist/nativeToolPermission';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import { isQuotaWaitParkableRun } from '../../runtime/quotaWaitParkability';
import { callKey, recordParkedCallApproval } from '../../permissions/parkedCallApproval';
import { createLogger } from '../../services/infra/logger';
import { envBlockedNotes as notes } from './envBlockedNotes';
import { withdrawEnvBlockedToolBatch } from './envBlockedToolBatch';

export { peekEnvBlockedNote, clearEnvBlockedNote } from './envBlockedNotes';
export { executeEnvBlockedToolBatch, wasEnvBlockedSiblingWithdrawn } from './envBlockedToolBatch';
const logger = createLogger('EnvBlockedTurn');

export function settleEnvBlockedTool(error: unknown, input: {
  runId?: string; toolCallId: string; markCancelled: () => void; toolName?: string; args?: unknown; sessionId?: string; attended?: () => boolean;
}): boolean {
  if (!(error instanceof EnvBlockedError)) return false;
  if (!input.runId || error.toolCallId !== input.toolCallId
    || !isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), input.runId)) {
    logger.warn('Environment block cannot park this run', { runId: input.runId, reason: 'run_not_parkable_or_call_mismatch' });
    return false;
  }
  // A parallel batch can encounter several blockers; the first owns this park.
  const firstBlocker = !notes.has(input.runId);
  if (firstBlocker) notes.set(input.runId, {
    class: error.class, target: error.target, toolCallId: error.toolCallId,
    ...(error.class === 'perm_automation' && input.toolName === 'mail_draft' && error.approvedCallArgs !== undefined
      ? { approvedCallKey: callKey(input.toolName, error.approvedCallArgs) }
      : {}),
    ...(input.attended?.() ? { attended: true as const } : {}),
  });
  if (firstBlocker) withdrawEnvBlockedToolBatch({
    runId: input.runId,
    toolCallId: input.toolCallId,
    carryover: {
      approved: error.approvedCallArgs !== undefined,
      toolName: input.toolName,
      blockerClass: error.class,
      blockerArgs: error.approvedCallArgs,
    },
  });
  // The user already confirmed this call and it never ran: keep a one-shot credential for the resumed run (parkedCallApproval.ts).
  if (input.toolName && error.approvedCallArgs !== undefined) recordParkedCallApproval({ sessionId: input.sessionId, runId: input.runId, tool: input.toolName, args: error.approvedCallArgs, blockerClass: error.class });
  input.markCancelled();
  return true;
}

export async function settleOfflineInference(error: unknown, input: {
  config: ModelConfig; runId?: string; sessionId?: string;
  shouldStop: () => boolean; markCancelled: () => void; onEvent: (event: AgentEvent) => void;
}): Promise<boolean> {
  const kind = classifyError(error);
  if (kind !== 'network' && kind !== 'unavailable') return false;
  const { runId, sessionId, config } = input;
  if (!runId || !sessionId || !isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), runId)) return false;
  const endpoint = URL.parse(resolveProviderBaseUrl(config));
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol)) return false;
  const target = { endpoint: endpoint.origin, provider: config.provider };
  if (await probeOfflineNetwork(target) || input.shouldStop()) return false;
  const now = Date.now();
  const deadlineAt = now + OFFLINE_RESUME_TIMEOUT_MS;
  if (!settleEnvBlockedModel({ runId, block: { class: 'offline', target: 'network', ...target, deadlineAt }, markCancelled: input.markCancelled })) return false;
  logger.info('Network unavailable; parking model inference', { runId, sessionId });
  try {
    const { publishEnvAssistNotice } = await import('../../permissions/envAssist/toolNotice');
    await publishEnvAssistNotice({
      id: `${runId}|offline|network`, sessionId, runId, class: 'offline', phase: 'fixing',
      sentenceKey: 'env.offline.waiting', resume: { mode: 'auto', parkId: runId, deadlineAt }, updatedAt: now,
    }, input.onEvent);
  } catch {
    logger.warn('Could not publish offline notice', { runId, sessionId });
  }
  return true;
}

/**
 * Park a model-call-level environment blocker (no toolCallId; shared by S6 quota/capability and S8 offline).
 * Non-parkable runs (sub-agents, non-durable hosts) return false so the error stays on the ordinary failure path.
 */
export function settleEnvBlockedModel(input: {
  runId?: string;
  block: Extract<NonNullable<RunEnvelope['envBlocked']>, { toolCallId?: never }>;
  markCancelled: () => void;
}): boolean {
  if (!input.runId || !input.block.target.trim()
    || !isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), input.runId)) {
    logger.warn('Model environment block cannot park this run', { runId: input.runId, blockerClass: input.block.class, reason: 'run_not_parkable' });
    return false;
  }
  if (!notes.has(input.runId)) {
    notes.set(input.runId, input.block);
  }
  input.markCancelled();
  return true;
}

/** Keep dispatched operations open for native recovery; close only unstarted calls. */
export function envBlockedCancelledClosures(runId: string | undefined, toolCalls: ToolCall[]): ToolCall[] {
  if (!runId || !notes.has(runId)) return toolCalls;
  const operations = getConfiguredApplicationRunRegistry()?.getDurableEnvelope(runId)?.pendingOperations ?? [];
  return toolCalls.filter((call) => !operations.some((op) => op.operationId === `tool:${call.id}`
    && !['succeeded', 'failed', 'abandoned'].includes(op.status)));
}

/**
 * A previously refused Calendar read or Mail draft write on a parkable run parks (EnvBlockedError) instead of
 * failing. Calendar replays the same call once the grant lands; mail_draft is never replayed in place (the
 * continuation records a "not run" result and the model re-issues it once). Non-parkable runs (sub-agents,
 * non-durable hosts) keep the ordinary failure and its card + model guidance.
 * Helper-identity permissions park after notice classification in helperEnvBlock. Other native permissions keep the ordinary failure.
 */
export function envBlockForToolFailure(input: {
  toolName: string; code: unknown; metadata?: Record<string, unknown>; runId?: string; toolCallId?: string;
}): EnvBlockedError | null {
  if (!input.toolCallId) return null;
  if (!isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), input.runId)) return null;
  if (input.code === 'not_authorized' && (input.toolName === 'calendar' || input.toolName === 'mail_draft')) {
    const target = input.toolName === 'calendar' ? 'calendar' : 'mail';
    if (hasFreshNativeRefusal(input.runId, target)) return null;
    return new EnvBlockedError(target === 'calendar' ? 'perm_calendars' : 'perm_automation', target, input.toolCallId);
  }
  const login = resolveLoginExpiredTarget(input.toolName, input.code, input.metadata);
  if (login) return new EnvBlockedError('login_expired', login.target, input.toolCallId);
  return null;
}
