import { taskNoticeMark } from '../services/infra/taskNoticeMarks';
import { backgroundWakeForSession } from '../task/backgroundCompletionWakeScope';
import { AsyncLocalStorage } from 'node:async_hooks';
import { CANCELLATION_TIMEOUTS } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';
import { resolveBackgroundRunSettlement, settleBackgroundRun, type BackgroundRunSettlementInput } from './backgroundRunSettlement';
import type { DeletePrivacyFolder } from '../../shared/contract/backgroundTask';
import type { getBackgroundTaskManager } from './backgroundTaskManager';
import type { BackgroundSessionInfo } from '../../shared/contract/sessionState';
import type { RunRegistry } from '../runtime/runRegistry';
import { recordBackgroundStop, type RunHandle } from '../runtime/runContext';

const logger = createLogger('BackgroundSettlementHold');
const childLogger = createLogger('BackgroundChildSettlement');
type SettlementManager = Pick<ReturnType<typeof getBackgroundTaskManager>, 'isTaskRunning' | 'markCompleted' | 'markFailed'>
  & Partial<Pick<ReturnType<typeof getBackgroundTaskManager>, 'markBrowserTakeover'>>;
type BackgroundRows = Pick<ReturnType<typeof getBackgroundTaskManager>, 'getAllTasks'>;
type BackgroundStopBinding = { runId: string } | { invocationId: string };
type Completion = { summary?: string; duration?: number };
type DeleteLeftovers = { unresolvedDelete?: boolean; leftoverPaths?: readonly string[]; deletePrivacyFolder?: DeletePrivacyFolder };
type SettlementInput = BackgroundRunSettlementInput & DeleteLeftovers & { failureNotified?: boolean };
type Outcome = { manager: SettlementManager; input: SettlementInput; completion?: Completion };
type Child = { shortName?: string; stopped?: { content: string }; summary?: string; detail?: string; id: string; sessionId: string; parentRunId?: string; createdAt?: number; browserTakeoverServiceKey?: string } & DeleteLeftovers;

const executingPrimaryRun = new AsyncLocalStorage<{ sessionId: string; runId: string; active: boolean }>();
const backgroundRunInvocation = new AsyncLocalStorage<{
  sessionId: string;
  invocationId: string;
  registered: boolean;
}>();
const activePrimaryRunBySession = new Map<string, string>();
// Wake turns reuse the resident parent. Keep their aggregate until a new primary
// replaces it, including after the background row has already released its hold.
type ParallelChildren = {
  settled: Set<string>;
  deferredHelpers?: Map<string, string>;
  failed: boolean;
  failureSummary?: string;
  last?: string;
  released?: boolean;
  noticeMark?: number;
  pendingStatus?: (failed: boolean) => Promise<void>;
};
const latestRunBySession = new Map<string, { runId: string; invocationId?: string; parallel?: ParallelChildren }>();
const holdsBySession = new Map<string, Map<string, Outcome>>();
const completionsByRun = new Map<string, { manager: SettlementManager; completion: Completion }>();
const foregroundTerminalByRun = new Map<string, SettlementInput>();
const childrenBySession = new Map<string, Map<string, Child>>();
const failedChildByRun = new Map<string, { id: string; detail?: string; awaitingWake: boolean }>();
const childLeftoversByRun = new Map<string, DeleteLeftovers>();
const primaryByBackgroundRow = new WeakMap<BackgroundSessionInfo, BackgroundStopBinding>();
const pendingStops = new WeakMap<RunRegistry, Map<string, NodeJS.Timeout>>();

function stopKey(sessionId: string, binding: BackgroundStopBinding): string {
  return JSON.stringify([sessionId, binding]);
}

function clearPendingStop(registry: RunRegistry, key: string): boolean {
  const pending = pendingStops.get(registry);
  const timeout = pending?.get(key);
  if (!timeout) return false;
  clearTimeout(timeout);
  pending?.delete(key);
  return true;
}

export function forgetBackgroundRunInvocation(registry: RunRegistry, sessionId: string, invocationId: string): void {
  clearPendingStop(registry, stopKey(sessionId, { invocationId }));
}

/** The Web transport carries the same attempt ID on run admission and background handoff. */
export function withBackgroundRunInvocation<T>(
  sessionId: string,
  invocationId: string,
  execute: (finish: () => void) => T,
): T {
  const invocation = { sessionId, invocationId, registered: false };
  return backgroundRunInvocation.run(invocation, () => execute(() => { invocation.registered = true; }));
}

/** Validate the clicked row once, then record Stop against its invocation. */
export function requestBackgroundRowStop(input: {
  manager: BackgroundRows;
  registry?: RunRegistry;
  sessionId: string;
  backgroundedAt: number;
  runId?: string;
}) {
  const { manager, registry, sessionId, backgroundedAt } = input;
  const row = manager.getAllTasks().find((task) => task.sessionId === sessionId);
  if (row?.status !== 'running' || row.backgroundedAt !== backgroundedAt) return undefined;
  const binding = primaryByBackgroundRow.get(row);
  const latest = latestRunBySession.get(sessionId);
  const runId = binding && ('runId' in binding ? binding.runId
    : latest?.invocationId === binding.invocationId ? latest.runId : undefined);
  const target = registry?.getBySessionId(sessionId);
  if ((input.runId && input.runId !== runId) || (target && target.context.runId !== runId)) return undefined;
  if (target) recordBackgroundStop(target);

  const pending = Boolean(registry && !target && binding && (runId === undefined
    || activePrimaryRunBySession.get(sessionId) === runId));
  if (registry && binding && pending) {
    const stops = pendingStops.get(registry) ?? new Map<string, NodeJS.Timeout>();
    const key = stopKey(sessionId, binding);
    if (!stops.has(key)) {
      const timeout = setTimeout(() => stops.delete(key), CANCELLATION_TIMEOUTS.BACKGROUND_STOP_ADMISSION_TIMEOUT);
      stops.set(key, timeout.unref());
    }
    pendingStops.set(registry, stops);
  }
  return { runId, target, pending };
}

/** Deliver Stop before the matching primary's execution target attaches. */
export function backgroundPrimaryRunRegistered(registry: RunRegistry, handle: RunHandle): void {
  const { sessionId, runId } = handle.context;
  const invocation = backgroundRunInvocation.getStore();
  const invocationId = invocation?.sessionId === sessionId && !invocation.registered ? invocation.invocationId : undefined;
  if (invocationId && invocation) invocation.registered = true;
  backgroundPrimaryRunStarted(sessionId, runId, invocationId);
  const stoppedByRun = clearPendingStop(registry, stopKey(sessionId, { runId }));
  const stoppedByInvocation = invocationId !== undefined
    && clearPendingStop(registry, stopKey(sessionId, { invocationId }));
  if (!stoppedByRun && !stoppedByInvocation) return;
  recordBackgroundStop(handle);
  logger.info('BACKGROUND_STOP_DELIVERED', { sessionId, runId });
  void handle.cancel('user').catch((error: unknown) => {
    logger.warn('Failed to deliver queued background stop', { sessionId, runId, error: String(error) });
  });
}

/** A delete can stay unfinished with no path to name (`unresolvedDelete`), so an empty list alone proves nothing. */
function hasUnfinishedDelete({ unresolvedDelete, leftoverPaths }: DeleteLeftovers): boolean {
  return Boolean(unresolvedDelete || leftoverPaths?.length);
}

function mergeLeftovers<T extends DeleteLeftovers>(base: T, child?: DeleteLeftovers): T {
  if (!child || !hasUnfinishedDelete(child)) return base;
  const leftoverPaths = [...new Set([...(base.leftoverPaths ?? []), ...(child.leftoverPaths ?? [])])];
  const unresolvedDelete = base.unresolvedDelete || child.unresolvedDelete;
  const deletePrivacyFolder = base.deletePrivacyFolder ?? child.deletePrivacyFolder;
  return { ...base, leftoverPaths, ...(unresolvedDelete ? { unresolvedDelete } : {}), ...(deletePrivacyFolder ? { deletePrivacyFolder } : {}) };
}

function inFlightChildren(sessionId: string, runId?: string): number {
  let count = 0;
  for (const child of childrenBySession.get(sessionId)?.values() ?? []) {
    // Older callers without a parent id count against the session's latest primary run.
    if (!child.parentRunId || child.parentRunId === runId) count++;
  }
  return count;
}

export function parallelWakeOutcome(sessionId: string, taskId = backgroundWakeForSession(sessionId)?.taskId) {
  const group = latestRunBySession.get(sessionId)?.parallel;
  if (!taskId || !group?.settled.has(taskId)) return undefined;
  return {
    failed: group.failed,
    failureSummary: group.failureSummary,
    pending: !group.last,
    deferredHelpers: group.last === taskId && !group.failed && !group.released ? group.deferredHelpers : undefined,
    noticeMark: group.last === taskId && !group.released ? group.noticeMark : undefined,
    deferNotice: group.last !== taskId || group.released,
    setPendingStatus(write?: ParallelChildren['pendingStatus']) {
      group.pendingStatus = write;
    },
  };
}

/** This turn only reports a delegated task that completed, and no task handed out alongside it failed. */
export function isCompletedTaskReport(sessionId: string): boolean {
  const wake = backgroundWakeForSession(sessionId);
  return Boolean(wake?.taskId) && !wake?.failed && !parallelWakeOutcome(sessionId)?.failed;
}

function isPrimaryRunActive(sessionId: string): boolean {
  return activePrimaryRunBySession.has(sessionId) || executingBackgroundPrimaryRunId(sessionId) !== undefined;
}

function backgroundPrimaryRunStarted(sessionId: string, runId: string, invocationId?: string): void {
  activePrimaryRunBySession.set(sessionId, runId);
  const latest = latestRunBySession.get(sessionId);
  const previous = latest?.runId;
  if (previous === runId) return;
  latestRunBySession.set(sessionId, { runId, invocationId });
  if (previous) {
    completionsByRun.delete(previous);
    foregroundTerminalByRun.delete(previous);
    childLeftoversByRun.delete(previous);
    failedChildByRun.delete(previous);
  }
  for (const heldRunId of holdsBySession.get(sessionId)?.keys() ?? []) {
    logger.info('BACKGROUND_SETTLEMENT_DROPPED', {
      sessionId, runId: heldRunId, inFlightChildCount: inFlightChildren(sessionId, heldRunId),
    });
  }
  holdsBySession.delete(sessionId);
}

export function backgroundPrimaryRunEnded(sessionId: string, runId: string): void {
  if (activePrimaryRunBySession.get(sessionId) === runId) {
    activePrimaryRunBySession.delete(sessionId);
  }
}

/** TaskManager preflight can fail before a native handle exists. */
export function withBackgroundPrimaryRun<T>(sessionId: string, runId: string, execute: () => Promise<T>): Promise<T> {
  backgroundPrimaryRunStarted(sessionId, runId);
  const run = { sessionId, runId, active: true };
  return executingPrimaryRun.run(run, async () => {
    try {
      return await execute();
    } finally {
      // Detached callbacks can inherit this scope after the parent promise ends.
      run.active = false;
      backgroundPrimaryRunEnded(sessionId, runId);
    }
  });
}

export function executingBackgroundPrimaryRunId(sessionId?: string): string | undefined {
  const run = executingPrimaryRun.getStore();
  return run?.active && run.sessionId === sessionId ? run.runId : undefined;
}

export function backgroundChildAdmitted(child: Child): void {
  const children = childrenBySession.get(child.sessionId) ?? new Map<string, Child>();
  children.set(child.id, { id: child.id, sessionId: child.sessionId, parentRunId: child.parentRunId, createdAt: child.createdAt });
  childrenBySession.set(child.sessionId, children);
}

/** The command-center child is still admitted, so its terminal projection/wake owns the user report. */
export function backgroundChildCompletionOwned(sessionId: string, childId: string): boolean {
  return childrenBySession.get(sessionId)?.has(childId) ?? false;
}

/** Whether this session still has any admitted command-center background tasks in flight, or any that `counts` accepts. */
export function hasInFlightBackgroundChildren(
  sessionId: string,
  ignoreChildIds?: ReadonlySet<string>,
  counts: (createdAt: number | undefined) => boolean = () => true,
): boolean {
  const children = childrenBySession.get(sessionId);
  if (!children?.size) return false;
  for (const [childId, { createdAt }] of children) {
    if (!ignoreChildIds?.has(childId) && counts(createdAt)) return true;
  }
  return false;
}

function applyOutcome(sessionId: string, { manager, input, completion }: Outcome): Promise<void> {
  const settlement = resolveBackgroundRunSettlement(input);
  if (input.failureNotified && settlement.action === 'markFailed' && !settlement.leftoverPaths) {
    return Promise.resolve(manager.markFailed(sessionId, settlement.message, undefined, undefined, undefined, { noticeAlreadySent: true }));
  }
  if (settlement.leftoverPaths && input.deletePrivacyFolder) {
    return Promise.resolve(manager.markFailed(sessionId, settlement.message, undefined, settlement.leftoverPaths, input.deletePrivacyFolder));
  }
  const target = completion && input.status === 'completed' && !input.browserTakeoverServiceKey ? {
    markFailed: manager.markFailed.bind(manager),
    markCompleted: (id: string) => manager.markCompleted(id, completion.summary, completion.duration),
  } : manager;
  return settleBackgroundRun(target, sessionId, settlement);
}

/** Register Stop before aborting children, since a finished parent may have no live handle. */
export function interruptHeldBackgroundRuns(sessionId: string, runId?: string): void {
  const holds = holdsBySession.get(sessionId);
  if (!holds) return;
  for (const [heldRunId, held] of holds) {
    if (runId !== undefined && heldRunId !== runId) continue;
    holds.set(heldRunId, { manager: held.manager, input: { status: 'interrupted' } });
  }
}

function settleHeldWake(sessionId: string, runId: string | undefined, input: SettlementInput, completion?: Completion): boolean {
  // A resident orchestrator reports the child without registering a new primary run.
  // Its text completion can precede the final verdict. Only the matching wake may
  // replace the held parent outcome, and only at the terminal hook.
  const wake = backgroundWakeForSession(sessionId);
  const holds = holdsBySession.get(sessionId);
  if (wake?.taskId && holds) {
    for (const [parentId, held] of holds) {
      if (failedChildByRun.get(parentId)?.id !== wake.taskId || (runId && runId !== parentId)) continue;
      if (completion) return true;
      failedChildByRun.delete(parentId);
      if (held.input.status === 'completed') {
        held.input = mergeLeftovers({ ...input, failureNotified: wake.failureNotified }, held.input);
        held.completion = undefined;
      }
      if (!inFlightChildren(sessionId, parentId)) releaseHeldRun(sessionId, parentId, held);
      return true;
    }
  }
  return false;
}

/**
 * Records a foreground primary run's real terminal outcome while delegated children are
 * still in flight, without creating a hold yet. If the user later moves the session to
 * background (even before RunRegistry.unregister finishes async post-turn work such as
 * cloud sync), holdBackgroundSessionOnMove uses this outcome instead of assuming completed.
 * Returns true when the primary run still owns unfinished delegated work.
 */
export function recordForegroundPrimaryRunTerminal(
  sessionId: string,
  runId: string | undefined,
  input: SettlementInput,
): boolean {
  const latest = latestRunBySession.get(sessionId)?.runId;
  // A row may already have been moved back to the foreground while its children ran.
  if (settleHeldWake(sessionId, runId, input)) return inFlightChildren(sessionId, latest) > 0;
  // A resident wake has no primary run ID. Consume its verdict even before a
  // background row exists, so a later move cannot wait for an already-ended wake.
  const wake = backgroundWakeForSession(sessionId);
  if (latest && wake?.taskId && (!runId || runId === latest) && failedChildByRun.get(latest)?.id === wake.taskId) {
    failedChildByRun.delete(latest);
    const parent = foregroundTerminalByRun.get(latest);
    if (parent?.status === 'completed') {
      foregroundTerminalByRun.set(latest, mergeLeftovers({ ...input, failureNotified: wake.failureNotified }, parent));
    }
    return inFlightChildren(sessionId, latest) > 0;
  }
  if (!runId) return false;
  if (latest && runId !== latest) return false;
  if (inFlightChildren(sessionId, runId) === 0) return false;
  foregroundTerminalByRun.set(runId, input);
  return true;
}

/** Terminal producers supply their row manager so primary registration stays independent of host services. */
export async function settleOrHoldBackgroundRun(
  manager: SettlementManager,
  sessionId: string,
  runId: string | undefined,
  input: SettlementInput,
  completion?: Completion,
): Promise<void> {
  const holds = holdsBySession.get(sessionId);
  if (settleHeldWake(sessionId, runId, input, completion)) return;
  const alreadyHeld = runId !== undefined && holds?.has(runId);
  // Moving after a parent ends can hold an older run that still owns a live child.
  if (alreadyHeld && input.status === 'interrupted') {
    interruptHeldBackgroundRuns(sessionId, runId);
    return;
  }
  const latest = latestRunBySession.get(sessionId)?.runId;
  if (latest && runId !== latest) {
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'stale_run', sessionId, runId, latestRunId: latest });
    return;
  }
  if (alreadyHeld) {
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'already_held', sessionId, runId });
    return;
  }
  if (!completion && !manager.isTaskRunning(sessionId)) {
    recordForegroundPrimaryRunTerminal(sessionId, runId, input);
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'not_running', sessionId, runId });
    return;
  }
  const count = inFlightChildren(sessionId, runId);
  // The text completion precedes agent_complete on desktop. Preserve its summary
  // for a successful terminal outcome when children prevent the early close.
  if (runId && completion && count > 0) {
    if (!completionsByRun.has(runId)) completionsByRun.set(runId, { manager, completion });
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'completion_staged', sessionId, runId, inFlightChildCount: count });
    return;
  }
  const staged = runId ? completionsByRun.get(runId) : undefined;
  const childLeftovers = runId ? childLeftoversByRun.get(runId) : undefined;
  const mergedInput = mergeLeftovers(input, childLeftovers);
  const outcome = { manager, input: mergedInput, completion: completion ?? staged?.completion };
  if (runId) {
    completionsByRun.delete(runId);
    foregroundTerminalByRun.delete(runId);
  }
  const failure = runId ? failedChildByRun.get(runId) : undefined;
  if (runId && (count > 0 || (failure?.awaitingWake && input.status === 'completed'))) {
    const pending = holds ?? new Map<string, Outcome>();
    pending.set(runId, outcome);
    holdsBySession.set(sessionId, pending);
    logger.info('BACKGROUND_SETTLEMENT_HELD', { sessionId, runId, inFlightChildCount: count });
    return;
  }
  if (runId) {
    childLeftoversByRun.delete(runId);
    failedChildByRun.delete(runId);
    if (failure) applyChildFailure(outcome, failure.detail);
  }
  await applyOutcome(sessionId, outcome);
}

/**
 * When a session is moved to background with no active primary run (or after the primary
 * run already reached its foreground terminal hook while post-turn cleanup is still
 * unregistering) and in-flight background children remain, create a hold keyed by the
 * child's parentRunId so the row settles with the real parent outcome when the last
 * child finishes.
 */
export function holdBackgroundSessionOnMove(
  manager: SettlementManager & Pick<ReturnType<typeof getBackgroundTaskManager>, 'getAllTasks'>,
  sessionId: string,
  hasActivePrimaryRun: boolean,
): void {
  const row = manager.getAllTasks().find((task) => task.sessionId === sessionId);
  if (row?.status !== 'running') return;
  const latest = latestRunBySession.get(sessionId)?.runId;
  const active = hasActivePrimaryRun || isPrimaryRunActive(sessionId);
  const children = childrenBySession.get(sessionId);
  const invocation = backgroundRunInvocation.getStore();
  const invocationId = invocation?.sessionId === sessionId ? invocation.invocationId : undefined;
  if (invocationId) primaryByBackgroundRow.set(row, { invocationId });
  if (!children?.size) {
    if (!invocationId && latest && active) primaryByBackgroundRow.set(row, { runId: latest });
    return;
  }

  let runId: string | undefined;
  if (latest && inFlightChildren(sessionId, latest) > 0) {
    runId = latest;
  } else {
    for (const child of children.values()) {
      if (child.parentRunId) {
        runId = child.parentRunId;
        break;
      }
    }
    runId ??= latest;
  }
  if (!runId) return;
  if (!invocationId) primaryByBackgroundRow.set(row, { runId: active && latest ? latest : runId });

  const recordedTerminal = foregroundTerminalByRun.get(runId);
  if (!recordedTerminal && active) return;

  const holds = holdsBySession.get(sessionId);
  if (holds?.has(runId)) {
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'already_held', sessionId, runId });
    return;
  }

  const count = inFlightChildren(sessionId, runId);
  if (count === 0) return;

  const pending = holds ?? new Map<string, Outcome>();
  // A successful child cannot establish the outcome of an unrecorded parent run.
  const baseInput: SettlementInput = recordedTerminal ?? { status: 'error' };
  const input = mergeLeftovers(baseInput, childLeftoversByRun.get(runId));
  pending.set(runId, { manager, input });
  holdsBySession.set(sessionId, pending);
  logger.info('BACKGROUND_SETTLEMENT_HELD', {
    sessionId,
    runId,
    inFlightChildCount: count,
    reason: 'moved_to_background_with_in_flight_children',
  });
}

export function backgroundParentOwnsChildNotice(sessionId: string, childId: string): boolean {
  const child = childrenBySession.get(sessionId)?.get(childId);
  if (!child) return false;
  const latest = latestRunBySession.get(sessionId)?.runId;
  const runId = child.parentRunId ?? latest;
  if (!runId) return false;
  const heldManager = holdsBySession.get(sessionId)?.get(runId)?.manager;
  const manager = heldManager ?? (runId === latest ? completionsByRun.get(runId)?.manager : undefined);
  return manager?.isTaskRunning(sessionId) ?? false;
}

/** Returns whether the running background row owns this child's success notice. */
export function backgroundChildSettled(
  { id, sessionId, parentRunId, shortName, leftoverPaths, deletePrivacyFolder, browserTakeoverServiceKey, detail, stopped, summary }: Child,
  status?: 'completed' | 'failed' | 'cancelled',
): boolean {
  const children = childrenBySession.get(sessionId);
  if (!children?.delete(id)) {
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'unknown_child', sessionId, runId: parentRunId, childId: id });
    return false;
  }
  if (children.size === 0) childrenBySession.delete(sessionId);
  // A settled child carries `leftoverPaths` only when its delete is unfinished; empty means no path could be named.
  const unfinishedDelete = leftoverPaths && { unresolvedDelete: leftoverPaths.length === 0, leftoverPaths, deletePrivacyFolder };
  const latest = latestRunBySession.get(sessionId)?.runId;
  const runId = parentRunId ?? latest;
  const holds = holdsBySession.get(sessionId);
  const heldOutcome = runId ? holds?.get(runId) : undefined;
  if (!runId || (runId !== latest && !heldOutcome)) {
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'stale_run', sessionId, runId, latestRunId: latest, childId: id });
    return false;
  }
  const parent = latestRunBySession.get(sessionId);
  if (parent?.runId === runId) {
    const remaining = inFlightChildren(sessionId, runId);
    if (remaining || parent.parallel) {
      const group: ParallelChildren = parent.parallel ??= { settled: new Set<string>(), failed: false };
      // Earlier successful wakes defer their notices to the last sibling in this batch.
      if (group.last) group.deferredHelpers = undefined;
      if (remaining && status === 'completed' && shortName) {
        (group.deferredHelpers ??= new Map()).set(id, shortName);
      }
      group.settled.add(id);
      if (status === 'failed') {
        group.failed = true;
        // The first failure owns the notice text even when another child reports last.
        group.failureSummary ??= stopped?.content.trim() || summary;
      }
      if (unfinishedDelete) group.released = true;
      group.last = remaining ? undefined : id;
      // The final task can deliver a stop note without ever emitting task_complete.
      if (!remaining && group.failed) group.noticeMark = taskNoticeMark(sessionId);
    }
  }
  if (status === 'failed' && !unfinishedDelete) {
    failedChildByRun.set(runId, { id, detail, awaitingWake: true });
  }
  if (unfinishedDelete) {
    childLeftoversByRun.set(runId, mergeLeftovers(childLeftoversByRun.get(runId) ?? {}, unfinishedDelete));
  }
  if (heldOutcome?.input.status === 'completed' && browserTakeoverServiceKey) {
    heldOutcome.input.browserTakeoverServiceKey = browserTakeoverServiceKey;
  }
  const outcome = heldOutcome;
  const manager = outcome?.manager ?? (runId === latest ? completionsByRun.get(runId)?.manager : undefined);
  const background = manager?.isTaskRunning(sessionId) ?? false;
  if (!outcome) {
    if (inFlightChildren(sessionId, runId) === 0) {
      foregroundTerminalByRun.delete(runId);
    }
    const details = { reason: 'no_hold', sessionId, runId, childId: id };
    if (isPrimaryRunActive(sessionId)) {
      childLogger.debug('BACKGROUND_SETTLEMENT_SKIPPED', details);
    } else {
      logger.info('BACKGROUND_SETTLEMENT_SKIPPED', details);
    }
    return background;
  }
  if (inFlightChildren(sessionId, runId) === 0) releaseHeldRun(sessionId, runId, outcome);
  return background;
}

function applyChildFailure(outcome: Outcome, detail?: string): void {
  if (outcome.input.status === 'completed' && !hasUnfinishedDelete(outcome.input)) {
    outcome.input = { status: 'error', errorMessage: detail };
  }
}

/** The command center or foreground dispatcher declined the wake. Only its own hold may close. */
export function releaseFailedChildWithoutWake(sessionId: string, taskId: string): void {
  // A delivered stop note, fixed reply or failed wake launch has no agent_complete
  // to clear the running status written by the earlier sibling's report.
  const group = latestRunBySession.get(sessionId)?.parallel;
  if (group?.last === taskId && group.pendingStatus) {
    const write = group.pendingStatus;
    group.pendingStatus = undefined;
    void write(group.failed);
  }
  for (const [runId, outcome] of holdsBySession.get(sessionId) ?? []) {
    const failure = failedChildByRun.get(runId);
    if (failure?.id !== taskId) continue;
    failure.awaitingWake = false;
    if (!inFlightChildren(sessionId, runId)) releaseHeldRun(sessionId, runId, outcome);
    return;
  }
  const latest = latestRunBySession.get(sessionId)?.runId;
  const failure = latest ? failedChildByRun.get(latest) : undefined;
  if (failure?.id === taskId) failure.awaitingWake = false;
}

function releaseHeldRun(sessionId: string, runId: string, outcome: Outcome): void {
  const holds = holdsBySession.get(sessionId);
  const failure = failedChildByRun.get(runId);
  const background = outcome.manager.isTaskRunning(sessionId);
  outcome.input = mergeLeftovers(outcome.input, childLeftoversByRun.get(runId));
  if (background && failure && outcome.input.status === 'completed' && !hasUnfinishedDelete(outcome.input)) {
    if (failure.awaitingWake) {
      logger.info('BACKGROUND_SETTLEMENT_HELD', { reason: 'failed_child_awaiting_wake', sessionId, runId, childId: failure.id });
      return;
    }
    applyChildFailure(outcome, failure.detail);
  }
  holds?.delete(runId);
  if (holds?.size === 0) holdsBySession.delete(sessionId);
  foregroundTerminalByRun.delete(runId);
  childLeftoversByRun.delete(runId);
  failedChildByRun.delete(runId);
  if (!background) {
    logger.info('BACKGROUND_SETTLEMENT_SKIPPED', { reason: 'not_in_background', sessionId, runId });
    return;
  }
  const parent = latestRunBySession.get(sessionId);
  if (parent?.runId === runId && parent.parallel) parent.parallel.released = true;
  logger.info('BACKGROUND_SETTLEMENT_RELEASED', {
    sessionId, runId, inFlightChildCount: 0, ...(failure && !failure.awaitingWake ? { reason: 'failed_child_no_wake' } : {}),
  });
  void applyOutcome(sessionId, outcome).catch((error: unknown) => {
    logger.warn('Unable to settle completed background run', { sessionId, runId, error: String(error) });
  });
}
