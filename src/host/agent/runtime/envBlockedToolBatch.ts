// ============================================================================
// Env-blocked tool batch identity — host-internal correlation for parallel calls
// ----------------------------------------------------------------------------
// A parked run must withdraw only the still-pending interactive approvals from the
// same foreground tool batch. The approval island owns request resolution; this
// small registry owns batch/call correlation and the registration race window.
// ============================================================================

import type { PermissionRequestOrigin } from '../../../shared/contract/permission';
import type { EnvBlockedError } from '../../permissions/envAssist/EnvBlockedError';

interface ActiveBatch {
  runId: string;
  batchId: string;
  toolCallIds: ReadonlySet<string>;
}

interface PendingCancellation {
  toolCallId: string;
  cancel: () => boolean;
}

interface WithdrawalCarryover {
  toolName: string;
  blockerClass: EnvBlockedError['class'];
}

interface WithdrawnBatch {
  toolCallIds: Set<string>;
  carryover?: WithdrawalCarryover;
}

const activeBatches = new Map<string, ActiveBatch>();
const activeBatchByCall = new Map<string, ActiveBatch>();
const pendingCancellations = new Map<string, Map<string, PendingCancellation>>();
const withdrawnBatches = new Map<string, WithdrawnBatch>();
const withdrawnCalls = new Map<string, string>();
const approvalArgsByToolBatch = new WeakMap<NonNullable<PermissionRequestOrigin['toolBatch']>, unknown>();
let nextBatchSequence = 0;

function batchKey(runId: string, batchId: string): string {
  return `${runId}\u0000${batchId}`;
}

function callKey(runId: string, toolCallId: string): string {
  return `${runId}\u0000${toolCallId}`;
}

function identityFromOrigin(origin: PermissionRequestOrigin | undefined): {
  runId: string;
  batchId: string;
  toolCallId: string;
} | undefined {
  const batch = origin?.toolBatch;
  if (!batch?.runId || !batch.batchId || !batch.toolCallId) return undefined;
  return { runId: batch.runId, batchId: batch.batchId, toolCallId: batch.toolCallId };
}

/**
 * Register one model-response tool batch for the duration of its execution.
 * Nested/re-entrant batches restore any previous mapping for the same call.
 */
function beginEnvBlockedToolBatch(input: {
  runId?: string;
  toolCalls: ReadonlyArray<{ id: string }>;
}): { end: () => void } | undefined {
  const runId = input.runId?.trim();
  if (!runId || input.toolCalls.length < 2) return undefined;
  nextBatchSequence += 1;
  const batch: ActiveBatch = {
    runId,
    batchId: `env-tool-batch-${nextBatchSequence}`,
    toolCallIds: new Set(input.toolCalls.map((toolCall) => toolCall.id)),
  };
  const key = batchKey(runId, batch.batchId);
  activeBatches.set(key, batch);
  const previous = new Map<string, ActiveBatch | undefined>();
  for (const toolCallId of batch.toolCallIds) {
    const keyForCall = callKey(runId, toolCallId);
    previous.set(toolCallId, activeBatchByCall.get(keyForCall));
    activeBatchByCall.set(keyForCall, batch);
  }

  let ended = false;
  return {
    end: () => {
      if (ended) return;
      ended = true;
      for (const toolCallId of batch.toolCallIds) {
        const keyForCall = callKey(runId, toolCallId);
        const prior = previous.get(toolCallId);
        if (prior) activeBatchByCall.set(keyForCall, prior);
        else activeBatchByCall.delete(keyForCall);
        if (withdrawnCalls.get(keyForCall) === key) withdrawnCalls.delete(keyForCall);
      }
      activeBatches.delete(key);
      pendingCancellations.delete(key);
      withdrawnBatches.delete(key);
    },
  };
}


/** Execute a tool batch with its env-block identity registered for the whole settlement window. */
export async function executeEnvBlockedToolBatch<T>(input: {
  runId?: string;
  toolCalls: ReadonlyArray<{ id: string }>;
  execute: () => Promise<T>;
}): Promise<T> {
  const batch = beginEnvBlockedToolBatch(input);
  try {
    return await input.execute();
  } finally {
    batch?.end();
  }
}

/** Stamp host-only batch provenance on an approval request before it enters the island. */
export function attachEnvBlockedToolBatchOrigin(
  request: { origin?: PermissionRequestOrigin },
  input: { runId?: string; toolCallId?: string; approvalArgs?: unknown },
): void {
  const runId = input.runId?.trim();
  const toolCallId = input.toolCallId?.trim();
  if (!runId || !toolCallId) return;
  const batch = activeBatchByCall.get(callKey(runId, toolCallId));
  if (!batch) return;
  const toolBatch = { runId, batchId: batch.batchId, toolCallId };
  if (input.approvalArgs !== undefined) {
    try {
      approvalArgsByToolBatch.set(toolBatch, structuredClone(input.approvalArgs));
    } catch {
      // Tool arguments are expected to be structured data; without a faithful snapshot no carryover is recorded.
    }
  }
  request.origin = {
    ...request.origin,
    toolBatch,
  };
}

/** Host-internal exact execution arguments captured when this batch approval was raised. */
export function envBlockedToolBatchApprovalArgs(
  toolBatch: NonNullable<PermissionRequestOrigin['toolBatch']> | undefined,
): unknown {
  return toolBatch ? approvalArgsByToolBatch.get(toolBatch) : undefined;
}

/**
 * First eligible environment blocker wins: cancel the batch's live sibling approval
 * waiters through the island-owned per-request cancellation closure. Returns how
 * many already-registered sibling waiters were released; later registrations are
 * covered by `trackEnvBlockedApprovalCancellation`.
 */
export function withdrawEnvBlockedToolBatch(input: {
  runId?: string;
  toolCallId: string;
  carryover?: {
    approved: boolean;
    toolName?: string;
    blockerClass?: EnvBlockedError['class'];
  };
}): number {
  const runId = input.runId?.trim();
  if (!runId) return 0;
  const batch = activeBatchByCall.get(callKey(runId, input.toolCallId));
  if (!batch) return 0;
  const key = batchKey(batch.runId, batch.batchId);
  let withdrawn = withdrawnBatches.get(key);
  if (!withdrawn) {
    const carryover = input.carryover?.approved && input.carryover.toolName && input.carryover.blockerClass
      ? { toolName: input.carryover.toolName, blockerClass: input.carryover.blockerClass }
      : undefined;
    withdrawn = { toolCallIds: new Set<string>(), ...(carryover ? { carryover } : {}) };
    withdrawnBatches.set(key, withdrawn);
  }
  let released = 0;
  for (const [requestId, pending] of [...(pendingCancellations.get(key)?.entries() ?? [])]) {
    if (pending.toolCallId === input.toolCallId) continue;
    if (!pending.cancel()) continue;
    pendingCancellations.get(key)?.delete(requestId);
    withdrawn.toolCallIds.add(pending.toolCallId);
    withdrawnCalls.set(callKey(batch.runId, pending.toolCallId), key);
    released += 1;
  }
  return released;
}

/**
 * Called by the permission owner after the live request event has been emitted.
 * A sibling that was still racing registration when the blocker won is reported
 * as already withdrawn; the owner then uses the same cancellation path immediately,
 * preserving request-event before resolved-event ordering.
 */
export function trackEnvBlockedApprovalCancellation(input: {
  origin?: PermissionRequestOrigin;
  toolBatch?: NonNullable<PermissionRequestOrigin['toolBatch']>;
  requestId: string;
  cancel: () => boolean;
}): 'tracked' | 'already-withdrawn' | 'untracked' {
  const identity = input.toolBatch ?? identityFromOrigin(input.origin);
  if (!identity) return 'untracked';
  const key = batchKey(identity.runId, identity.batchId);
  const batch = activeBatches.get(key);
  if (!batch?.toolCallIds.has(identity.toolCallId)) return 'untracked';
  const withdrawn = withdrawnBatches.get(key);
  if (withdrawn) {
    withdrawn.toolCallIds.add(identity.toolCallId);
    withdrawnCalls.set(callKey(identity.runId, identity.toolCallId), key);
    return 'already-withdrawn';
  }
  let entries = pendingCancellations.get(key);
  if (!entries) {
    entries = new Map<string, PendingCancellation>();
    pendingCancellations.set(key, entries);
  }
  entries.set(input.requestId, { toolCallId: identity.toolCallId, cancel: input.cancel });
  return 'tracked';
}

/** Carryover facts for a live withdrawn batch; undefined unless the blocking call was itself user-approved. */
export function envBlockedSiblingCarryoverContext(
  toolBatch: NonNullable<PermissionRequestOrigin['toolBatch']> | undefined,
): WithdrawalCarryover | undefined {
  if (!toolBatch) return undefined;
  const key = batchKey(toolBatch.runId, toolBatch.batchId);
  const batch = activeBatches.get(key);
  if (!batch?.toolCallIds.has(toolBatch.toolCallId)) return undefined;
  return withdrawnBatches.get(key)?.carryover;
}

/** True only for a sibling whose approval waiter was machine-withdrawn before execution. */
export function wasEnvBlockedSiblingWithdrawn(runId: string | undefined, toolCallId: string): boolean {
  if (!runId) return false;
  return withdrawnCalls.has(callKey(runId, toolCallId));
}
