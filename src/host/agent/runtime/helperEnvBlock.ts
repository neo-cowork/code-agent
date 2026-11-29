import type { AgentEvent, ToolResult } from '../../../shared/contract';
import type { EnvAssistNotice } from '../../../shared/contract/envAssist';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import {
  EnvBlockedError,
  isHelperEnvBlocker,
  type HelperEnvBlockerClass,
  type HelperEnvBlockerTarget,
} from '../../permissions/envAssist/EnvBlockedError';
import { publishEnvAssistToolNotice } from '../../permissions/envAssist/toolNotice';
import { isQuotaWaitParkableRun } from '../../runtime/quotaWaitParkability';
import { peekEnvBlockedNote } from './envBlockedNotes';

const parkedHelperBlockers = new Map<string, Set<string>>();

function blockerKey(blockerClass: HelperEnvBlockerClass, target: HelperEnvBlockerTarget): string {
  return `${blockerClass}|${target}`;
}

function hasParkedHelperBlocker(
  runId: string,
  blockerClass: HelperEnvBlockerClass,
  target: HelperEnvBlockerTarget,
): boolean {
  return parkedHelperBlockers.get(runId)?.has(blockerKey(blockerClass, target)) === true;
}

function recordHelperBlockerPark(
  runId: string,
  blockerClass: HelperEnvBlockerClass,
  target: HelperEnvBlockerTarget,
): void {
  let seen = parkedHelperBlockers.get(runId);
  if (!seen) {
    seen = new Set<string>();
    parkedHelperBlockers.set(runId, seen);
  }
  seen.add(blockerKey(blockerClass, target));
}

export function clearHelperBlockerParks(runId: string): void {
  parkedHelperBlockers.delete(runId);
}

/**
 * ToolExecutor already closed its durable checkpoint as 'failed' before returning the CUA refusal.
 * Re-open the operation as 'dispatched' before parking so cancellation closures leave it open and
 * NativeRecoveryHost materializes the "not run" result on continuation.
 */
async function reopenFailedPendingToolOperation(runId: string, toolCallId: string): Promise<void> {
  const registry = getConfiguredApplicationRunRegistry();
  if (!registry?.hasDurableOwner(runId)) return;
  const envelope = registry.getDurableEnvelope(runId);
  const operationId = `tool:${toolCallId}`;
  const pendingOperations = envelope?.pendingOperations;
  const existing = pendingOperations?.find((operation) => operation.operationId === operationId);
  if (!envelope || !pendingOperations || existing?.status !== 'failed') return;
  const { resultRef: _resultRef, ...withoutResultRef } = existing;
  const now = Date.now();
  await registry.checkpointDurable(runId, {
    now,
    status: 'running',
    state: registry.getDurableCheckpointState(runId),
    engineCursor: envelope.cursor.engineCursor,
    pendingOperations: pendingOperations.map((operation) => (
      operation.operationId === operationId
        ? { ...withoutResultRef, status: 'dispatched' as const, updatedAt: now }
        : operation
    )),
    childRuns: envelope.childRuns,
    events: [{ type: 'native_tool_operation', payload: { operationId, status: 'dispatched' }, recordedAt: now }],
  });
}

function helperBlockerFromPane(pane: 'screenCapture' | 'accessibility'): {
  class: HelperEnvBlockerClass;
  target: HelperEnvBlockerTarget;
} {
  return pane === 'screenCapture'
    ? { class: 'perm_screen_recording', target: 'helperScreen' }
    : { class: 'perm_accessibility', target: 'helperComputer' };
}

/**
 * Production tool path hook: publishes the env-assist notice once and, when a parkable run hits a
 * computer-control helper denial for the first time in this run, marks the card with parkedToolCallId,
 * re-opens the durable tool operation, and throws EnvBlockedError so the run parks cleanly.
 */
export async function publishToolEnvAssistNoticeOrPark(input: {
  toolName: string;
  toolCallId: string;
  result: Pick<ToolResult, 'success' | 'error' | 'output' | 'metadata'>;
  modelResult?: Pick<ToolResult, 'success' | 'error' | 'output' | 'metadata'>;
  sessionId: string;
  runId?: string;
  onEvent: (event: AgentEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  let parkBlocker: { class: HelperEnvBlockerClass; target: HelperEnvBlockerTarget } | null = null;
  const runId = input.runId;
  const shouldParkNotice = (notice: EnvAssistNotice): boolean => {
    if (!runId || !isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), runId)) return false;
    const candidate = { class: notice.class, target: notice.target?.id };
    if (!isHelperEnvBlocker(candidate)) return false;
    if (hasParkedHelperBlocker(runId, candidate.class, candidate.target)) return false;
    parkBlocker = candidate;
    return true;
  };
  const allowGrantedCuaFallback = runId
    ? (pane: 'screenCapture' | 'accessibility'): boolean => {
      const blocker = helperBlockerFromPane(pane);
      return hasParkedHelperBlocker(runId, blocker.class, blocker.target);
    }
    : undefined;

  await publishEnvAssistToolNotice({
    toolName: input.toolName,
    toolCallId: input.toolCallId,
    result: input.result,
    modelResult: input.modelResult,
    sessionId: input.sessionId,
    runId,
    onEvent: input.onEvent,
    signal: input.signal,
    shouldParkNotice,
    allowGrantedCuaFallback,
  });

  if (!parkBlocker || !runId) return;
  const blocker = parkBlocker as { class: HelperEnvBlockerClass; target: HelperEnvBlockerTarget };
  recordHelperBlockerPark(runId, blocker.class, blocker.target);
  await reopenFailedPendingToolOperation(runId, input.toolCallId);
  const error = new EnvBlockedError(blocker.class, blocker.target, input.toolCallId);
  error.noticePublished = true;
  throw error;
}

/** Catch-branch notice publisher for parked runs; skips when the helper park hook already published the card. */
export async function publishParkedEnvAssistNotice(input: {
  error: unknown;
  toolName: string;
  sessionId: string;
  runId?: string;
  onEvent: (event: AgentEvent) => void;
}): Promise<void> {
  if (input.error instanceof EnvBlockedError && input.error.noticePublished) return;
  await publishEnvAssistToolNotice({
    toolName: input.toolName,
    result: { success: false, metadata: { code: 'not_authorized' } },
    sessionId: input.sessionId,
    runId: input.runId,
    parkedToolCallId: peekEnvBlockedNote(input.runId)?.toolCallId,
    onEvent: input.onEvent,
  });
}
