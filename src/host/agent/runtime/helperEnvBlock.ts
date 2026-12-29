import type { AgentEvent, ToolResult } from '../../../shared/contract';
import type { EnvAssistNotice } from '../../../shared/contract/envAssist';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import {
  EnvBlockedError,
  isHelperEnvBlocker,
  type HelperEnvBlockerClass,
  type HelperEnvBlockerTarget,
} from '../../permissions/envAssist/EnvBlockedError';
import { isAttendedResume } from '../../permissions/envAssist/nativeToolPermission';
import { publishEnvAssistToolNotice } from '../../permissions/envAssist/toolNotice';
import { holdConnectorScriptRefusal } from '../../tools/connectorScriptBypassGate';
import type { RunRegistry } from '../../runtime/runRegistry';
import { isQuotaWaitParkableRun } from '../../runtime/quotaWaitParkability';
import { isUserPresentForegroundTurn } from '../../tools/dispatch/toolResolver';
import { envBlockedNotes, peekEnvBlockedNote } from './envBlockedNotes';
import type { RuntimeContext } from './runtimeContext';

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

/** Reopen the chosen denial using the latest operations inside the registry's mutation lock. */
function reopenFailedToolOperation(registry: RunRegistry, runId: string, toolCallId: string) {
  return registry.checkpointDurable(runId, () => {
    const envelope = registry.getDurableEnvelope(runId);
    const operationId = `tool:${toolCallId}`;
    const operations = envelope?.pendingOperations;
    if (!registry.hasDurableOwner(runId) || envelope?.status !== 'running'
      || !operations?.some((op) => op.operationId === operationId && op.status === 'failed')) return;
    const now = Date.now();
    return {
      now,
      status: 'running',
      state: registry.getDurableCheckpointState(runId),
      engineCursor: envelope.cursor.engineCursor,
      pendingOperations: operations.map((op) => {
        if (op.operationId !== operationId) return op;
        const { resultRef: _resultRef, ...pending } = op;
        return { ...pending, status: 'dispatched', updatedAt: now };
      }),
      childRuns: envelope.childRuns,
      events: [{ type: 'native_tool_operation', payload: { operationId, status: 'dispatched' }, recordedAt: now }],
    };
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

/** The user is at this run: their own foreground turn, or one that went on after waiting for their answer on a card. */
export function isAttendedRun(ctx: Pick<RuntimeContext, 'foregroundToolFace' | 'sessionId' | 'runId' | 'unattendedTurn'>): boolean {
  return ctx.unattendedTurn !== true && (isUserPresentForegroundTurn(ctx) || isAttendedResume(ctx.runId));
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
  attended?: () => boolean;
  signal?: AbortSignal;
}): Promise<void> {
  const parking: { error?: EnvBlockedError } = {};
  const runId = input.runId;
  const prepareParkedToolCallId = async (notice: EnvAssistNotice): Promise<string | undefined> => {
    const registry = getConfiguredApplicationRunRegistry();
    const candidate = { class: notice.class, target: notice.target?.id };
    if (!runId || !registry || !isHelperEnvBlocker(candidate)
      || !isQuotaWaitParkableRun(registry, runId)) return;
    const pending = peekEnvBlockedNote(runId);
    if (pending) {
      // A concurrent refusal of the same blocker shares the first call's card.
      if (pending.class === candidate.class && pending.target === candidate.target) return pending.toolCallId;
      return;
    }
    if (hasParkedHelperBlocker(runId, candidate.class, candidate.target)) return;
    const note = { ...candidate, toolCallId: input.toolCallId };
    envBlockedNotes.set(runId, note);
    try {
      if (await reopenFailedToolOperation(registry, runId, input.toolCallId)) {
        recordHelperBlockerPark(runId, candidate.class, candidate.target);
        parking.error = new EnvBlockedError(candidate.class, candidate.target, input.toolCallId);
        return input.toolCallId;
      }
    } finally {
      if (!parking.error && envBlockedNotes.get(runId) === note) envBlockedNotes.delete(runId);
    }
  };
  const allowGrantedCuaFallback = runId
    ? (pane: 'screenCapture' | 'accessibility'): boolean => {
      const blocker = helperBlockerFromPane(pane);
      return hasParkedHelperBlocker(runId, blocker.class, blocker.target);
    }
    : undefined;

  const keepScriptRefusal = holdConnectorScriptRefusal(input.result, input.modelResult);
  try {
    await publishEnvAssistToolNotice({
      toolName: input.toolName,
      result: input.result,
      modelResult: input.modelResult,
      sessionId: input.sessionId,
      runId,
      onEvent: input.onEvent,
      attended: input.attended,
      signal: input.signal,
      prepareParkedToolCallId,
      allowGrantedCuaFallback,
    });
  } catch (error) {
    throw parking.error ?? error;
  }
  keepScriptRefusal();
  if (parking.error) {
    parking.error.noticePublished = true;
    throw parking.error;
  }
}

/** Catch-branch notice publisher for parked runs; skips when the helper park hook already published the card. */
export async function publishParkedEnvAssistNotice(input: {
  error: unknown;
  toolName: string;
  sessionId: string;
  runId?: string;
  onEvent: (event: AgentEvent) => void;
}): Promise<void> {
  if (!(input.error instanceof EnvBlockedError) || input.error.noticePublished) return;
  const parked = peekEnvBlockedNote(input.runId);
  if (parked?.toolCallId !== input.error.toolCallId) return;
  await publishEnvAssistToolNotice({
    toolName: input.toolName,
    result: { success: false, metadata: { code: input.error.permissionCode ?? 'not_authorized' } },
    sessionId: input.sessionId,
    runId: input.runId,
    parkedToolCallId: parked.toolCallId,
    onEvent: input.onEvent,
  });
}
