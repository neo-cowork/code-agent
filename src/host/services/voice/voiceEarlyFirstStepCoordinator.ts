import { getConfiguredKeptBrowserRegistry } from '../surfaceExecution/keptBrowserRegistryBinding';
import { VOICE_APP_STOP } from '../../../shared/i18n/voiceAppStop';
import { VOICE_WEB_OPEN } from '../../../shared/i18n/voiceWebOpen';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { explicitVoiceWebOpen, readBrowserWorkbenchPolicy, voiceDomains } from './voiceWebDestination';
import type { AgentEvent } from '../../../shared/contract';
import { createLogger } from '../infra/logger';
import { resolveCuaAppTarget } from '../../permissions/cuaAppTarget';
import { getPermissionModeManager } from '../../permissions/modes';
import { getToolResolver } from '../../tools/dispatch/toolResolver';
import type { LedgerState, VoiceIntent } from './voiceDispatchTypes';
import { VoiceFirstStepClock } from './voiceFirstStepClock';
import { resolveNarrationSpeaker } from './voiceNarration';
import { abortBoundedBackgroundTool } from '../../task/boundedBackgroundTool';
import { cancelVoiceManagedTask, getVoiceTaskManager } from './voiceTaskManagerBridge';
import { recordVoiceWorkEvent } from './voiceTelemetry';
import {
  detectEarlyFirstStepRetraction,
  extractEarlyFirstStepCandidates,
  parseEarlyFrontRequest,
  type EarlyFirstStepRetractionKind,
} from './voiceEarlyFirstStepJev';
import {
  assertAllowedBoundedEarlyToolCall,
  canonicalEarlyActionKey,
  earlyLaunchTarget,
  EARLY_FRONT_TOOL,
  resolveProductionEarlyFirstStepToolCall,
  validateEarlyFirstStepAction,
  type EarlyFirstStepAction,
} from './voiceEarlyFirstStepPolicy';

const logger = createLogger('VoiceEarlyFirstStep');

type EarlyFirstStepStatus =
  | 'provisional'
  | 'awaiting_approval'
  | 'running'
  | 'completed'
  | 'denied'
  | 'cancelled'
  | 'failed';

interface EarlyFirstStepRecord {
  utteranceId: string;
  turnId: string;
  workItemId: string;
  action: EarlyFirstStepAction;
  actionKey: string;
  label: string;
  title: string;
  toolName: string;
  status: EarlyFirstStepStatus;
  dispatchedAt: number;
  keptServiceKey?: string;
  speechStoppedAt?: number;
  appLocale?: keyof typeof VOICE_APP_STOP;
  toolCallId?: string;
  launchConfirmed?: boolean;
  launchTarget?: ReturnType<typeof earlyLaunchTarget>;
  canFront?: () => boolean;
  frontRequested?: boolean;
  frontPending?: boolean;
  focusOutcome?: FocusOutcome;
  executionStartedAt?: number;
  executionEndedAt?: number;
  retracted: boolean;
  retractionAcknowledged: boolean;
  suppressFinalDelegate: boolean;
}

export interface VoiceEarlyFirstStepLedger {
  currentUtteranceId: string | null;
  deferredLegacy?: { utteranceId: string; resume: (text: string) => void };
  recordsByUtterance: Map<string, EarlyFirstStepRecord>;
  utteranceByWorkItem: Map<string, string>;
  retractedUtterances: Map<string, { mode: EarlyFirstStepRetractionKind; speech?: string; appStop?: boolean }>;
  speechStoppedAtByUtterance: Map<string, number>;
}

export function createVoiceEarlyFirstStepLedger(): VoiceEarlyFirstStepLedger {
  return {
    currentUtteranceId: null,
    recordsByUtterance: new Map(),
    utteranceByWorkItem: new Map(),
    retractedUtterances: new Map(),
    speechStoppedAtByUtterance: new Map(),
  };
}

export function noteEarlyUtteranceStarted(state: LedgerState, utteranceId: string): void {
  state.earlyFirstStep.deferredLegacy = undefined;
  state.earlyFirstStep.currentUtteranceId = utteranceId;
}

export function noteEarlyUtteranceSpeechStopped(
  state: LedgerState,
  at: number,
  utteranceId?: string,
): void {
  if (!utteranceId) return;
  state.earlyFirstStep.speechStoppedAtByUtterance.set(utteranceId, at);
  const record = state.earlyFirstStep.recordsByUtterance.get(utteranceId);
  if (record && record.speechStoppedAt === undefined) {
    record.speechStoppedAt = at;
  }
  for (const [workItemId, clock] of [...state.firstStepClocks.entries()]) {
    if (!clock.matchesUtterance(utteranceId)) continue;
    if (clock.attachSpeechStoppedAt(at)) {
      state.firstStepClocks.delete(workItemId);
    }
  }
}

export function hasLiveNonEarlyWork(state: LedgerState): boolean {
  for (const item of state.items.values()) {
    if (item.status !== 'running' && item.status !== 'queued') continue;
    if (!state.earlyFirstStep.utteranceByWorkItem.has(item.id)) return true;
  }
  return false;
}

export function isEarlyFirstStepWorkItem(state: LedgerState, workItemId: string): boolean {
  return state.earlyFirstStep.utteranceByWorkItem.has(workItemId);
}

export function observeEarlyFirstStepAgentEvent(
  state: LedgerState,
  taskId: string,
  event: AgentEvent,
): void {
  const utteranceId = state.earlyFirstStep.utteranceByWorkItem.get(taskId);
  if (!utteranceId) return;
  const record = state.earlyFirstStep.recordsByUtterance.get(utteranceId);
  if (record?.workItemId !== taskId || record.frontPending) return;
  if (event.type === 'permission_request') {
    if (record.status === 'provisional' || record.status === 'running') {
      record.status = 'awaiting_approval';
    }
  } else if (event.type === 'tool_call_start') {
    const start = event.data;
    if (start.name === record.toolName) record.toolCallId = start.id;
    record.status = 'running';
    record.executionStartedAt ??= Date.now();
  } else if (event.type === 'tool_call_end') {
    record.executionEndedAt = Date.now();
    // The bounded executor emits the receipt before its promise settles.
    const end = event.data;
    if (record.toolCallId && end.toolCallId === record.toolCallId && end.success === true && end.metadata?.executionStarted === true) {
      record.launchConfirmed = true;
    }
  }
}

function stopSpeech(record?: EarlyFirstStepRecord): string {
  const copy = VOICE_APP_STOP[record?.appLocale ?? 'en'];
  if (record?.action.kind === 'open_application' && record.launchConfirmed) {
    return copy.opened(record.title);
  }
  return copy.stopped;
}

export function confirmedAppStopSpeech(state: LedgerState, utteranceId: string): string | undefined {
  const record = state.earlyFirstStep.recordsByUtterance.get(utteranceId);
  if (record?.action.kind === 'open_application' && record.launchConfirmed) return stopSpeech(record);
}

function speakStoppedOnce(state: LedgerState, record: EarlyFirstStepRecord, summary: string): void {
  if (!state.narrate) return;
  const speaker = resolveNarrationSpeaker(state.activeAgentId);
  state.narrate({
    workItemId: `${record.workItemId}:early-stop`,
    status: 'announcement',
    title: record.title,
    summary,
    ...(speaker ? { speaker } : {}),
  });
}

interface EarlyDispatchDeps {
  newWorkItemId: () => string;
  runHoldId: (workItemId: string) => string;
  ensureListener: (state: LedgerState) => Promise<void>;
  upsert: (state: LedgerState, item: {
    id: string;
    title: string;
    shortName?: string;
    laneKey?: string;
    submissionKey?: string;
    dispatchOrigin?: 'host_routed';
    status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
    detail?: string;
  }) => void;
  settle: (
    state: LedgerState,
    workItemId: string,
    status: 'done' | 'unverified' | 'failed' | 'cancelled',
    detail?: string,
  ) => void;
}

// Recheck after endRun and again at final speech. The pool may evict or replace the result.
function hasLiveResult(sessionId: string, record: EarlyFirstStepRecord): boolean {
  if (!record.keptServiceKey || record.action.kind !== 'navigate') return false;
  try {
    const page = getConfiguredKeptBrowserRegistry()?.getAlive(sessionId);
    return page?.conversationId === sessionId && page.reason === 'keep_result_page'
      && !page.parkedForUser && page.keptAt >= record.dispatchedAt
      && page.serviceKey === record.keptServiceKey && page.url === new URL(record.action.url).href;
  } catch {
    return false;
  }
}

type FocusOutcome = 'fronted' | 'failed' | 'denied' | 'cancelled' | 'no_pid';

function matchingFrontRequest(record: EarlyFirstStepRecord, text: string) {
  if (record.action.kind !== 'open_application') return;
  const request = parseEarlyFrontRequest(text);
  if (request && canonicalEarlyActionKey({ kind: 'open_application', targetApp: request.targetApp }) === record.actionKey) {
    return request;
  }
}

function focusFields(record: EarlyFirstStepRecord) {
  if (record.toolName === 'computer_use') return { focus: 'foreground', focusReason: 'legacy_open_activates' };
  return record.frontRequested
    ? { focus: 'foreground', focusReason: 'explicit_request' }
    : { focus: 'kept', focusReason: 'not_requested' };
}

function settleFocus(record: EarlyFirstStepRecord, outcome: FocusOutcome) {
  if (record.focusOutcome || record.action.kind !== 'open_application') return;
  record.focusOutcome = outcome;
  logger.info('voice early first step focus settled', {
    workItemId: record.workItemId, utteranceId: record.utteranceId, turnId: record.turnId,
    ...focusFields(record), outcome,
  });
}

// The bounded launch has released its run by now. Reuse the same work item,
// retaining the original launch result even if the separate approval fails.
async function frontAfterLaunch(state: LedgerState, record: EarlyFirstStepRecord) {
  if (!record.frontRequested || record.frontPending || record.focusOutcome || record.status !== 'completed') return;
  const allowed = () => state.emit !== null && !record.retracted && !record.focusOutcome
    && state.earlyFirstStep.recordsByUtterance.get(record.utteranceId) === record
    && record.canFront?.() === true;
  if (!allowed()) return settleFocus(record, 'cancelled');
  const target = record.launchTarget;
  if (!target) return settleFocus(record, 'no_pid');
  const params = { pid: target.pid, ...(target.windowId !== undefined ? { window_id: target.windowId } : {}) };
  const hold = `run:${record.workItemId}:focus`;
  record.frontPending = true;
  const permissions = getPermissionModeManager();
  try {
    permissions.markLiveVoiceSession(state.neoSessionId, hold);
    // A stale PID must not even prompt for an unrelated app. The executor
    // still resolves the app itself and enforces its normal permission path.
    const live = await resolveCuaAppTarget(EARLY_FRONT_TOOL, params, undefined, { sessionId: state.neoSessionId });
    if (!allowed()) return settleFocus(record, 'cancelled');
    if (live.kind !== 'app' || canonicalEarlyActionKey({ kind: 'open_application', targetApp: live.app.name }) !== record.actionKey
      || !getToolResolver().getDefinition(EARLY_FRONT_TOOL)) return settleFocus(record, 'failed');
    const tm = state.taskManagerRef;
    if (!tm?.executeBoundedBackgroundTool) return settleFocus(record, 'failed');
    const result = await tm.executeBoundedBackgroundTool({
      taskId: record.workItemId, sessionId: state.neoSessionId, turnId: record.turnId,
      title: record.title, toolName: EARLY_FRONT_TOOL, params,
      validateToolCall: (name, args) => allowed()
        ? assertAllowedBoundedEarlyToolCall(name, args, undefined, target)
        : { ok: false, code: 'CANCELLED' },
    });
    if (!allowed() || result.metadata?.cancelled) return settleFocus(record, 'cancelled');
    if (result.metadata?.executionStarted !== true) return settleFocus(record, 'denied');
    settleFocus(record, result.success ? 'fronted' : 'failed');
  } catch {
    settleFocus(record, allowed() ? 'failed' : 'cancelled');
  } finally {
    record.frontPending = false;
    permissions.clearLiveVoiceSession(state.neoSessionId, hold);
    state.runToolResults.delete(record.workItemId);
  }
}

export function updateEarlyFocus(state: LedgerState, intent: Extract<VoiceIntent, { kind: 'update_early_focus' }>): void {
  const deferred = state.earlyFirstStep.deferredLegacy;
  if (deferred?.utteranceId === intent.utteranceId) return deferred.resume(intent.transcript);
  const record = state.earlyFirstStep.recordsByUtterance.get(intent.utteranceId);
  if (record?.action.kind !== 'open_application' || record.retracted || record.focusOutcome) return;
  const request = matchingFrontRequest(record, intent.transcript);
  if (!record.canFront?.() || (record.frontRequested && !request)) {
    if (record.toolName === 'computer_use') void cancelPendingOpen(state, record);
    else void cancelPendingFocus(state, record);
    return;
  }
  if (request && record.toolName !== 'computer_use') {
    record.frontRequested = true;
    void frontAfterLaunch(state, record);
  }
}

async function cancelPendingFocus(state: LedgerState, record: EarlyFirstStepRecord) {
  if (record.focusOutcome || record.action.kind !== 'open_application') return;
  settleFocus(record, 'cancelled');
  if (!record.frontPending) return;
  abortBoundedBackgroundTool(record.workItemId);
  const tm = state.taskManagerRef;
  if (tm) await cancelVoiceManagedTask(tm, state.neoSessionId, record.workItemId).catch(() => false);
}

export async function dispatchEarlyFirstStepIntent(
  state: LedgerState,
  intent: Extract<VoiceIntent, { kind: 'early_first_step' }>,
  deps: EarlyDispatchDeps,
): Promise<string> {
  if (state.emit === null) {
    return 'EARLY_FIRST_STEP_SESSION_ENDED';
  }
  if (intent.speakerMismatch) {
    logger.info('voice early first step rejected: speaker mismatch', { utteranceId: intent.utteranceId });
    return 'EARLY_FIRST_STEP_SPEAKER_MISMATCH';
  }
  if (state.earlyFirstStep.retractedUtterances.has(intent.utteranceId)) {
    return 'EARLY_FIRST_STEP_RETRACTED';
  }

  const workbenchPolicy = readBrowserWorkbenchPolicy();
  const validated = validateEarlyFirstStepAction(intent.action, workbenchPolicy);
  if (!validated.ok) {
    logger.info('voice early first step rejected by policy', {
      utteranceId: intent.utteranceId,
      code: validated.code,
    });
    return `EARLY_FIRST_STEP_REJECTED:${validated.code}`;
  }

  const existing = state.earlyFirstStep.recordsByUtterance.get(intent.utteranceId);
  if (existing) {
    if (existing.retracted) return 'EARLY_FIRST_STEP_RETRACTED';
    if (existing.actionKey === validated.actionKey) {
      if (existing.status === 'completed') return 'EARLY_FIRST_STEP_ALREADY_COMPLETED';
      if (existing.status === 'awaiting_approval') return 'EARLY_FIRST_STEP_AWAITING_APPROVAL';
      if (existing.status === 'provisional' || existing.status === 'running') {
        return 'EARLY_FIRST_STEP_IN_FLIGHT';
      }
    }
    if (
      existing.status === 'provisional'
      || existing.status === 'awaiting_approval'
      || existing.status === 'running'
      || existing.status === 'completed'
    ) {
      return 'EARLY_FIRST_STEP_ALREADY_ACTIVE';
    }
  }

  const resolver = getToolResolver();
  const resolved = resolveProductionEarlyFirstStepToolCall(
    validated.normalized,
    (name) => resolver.getDefinition(name),
    workbenchPolicy,
  );
  if (!resolved.ok) {
    logger.info('voice early first step tool unavailable', {
      utteranceId: intent.utteranceId,
      code: resolved.code,
    });
    return `EARLY_FIRST_STEP_REJECTED:${resolved.code}`;
  }

  const workItemId = deps.newWorkItemId();
  const turnId = intent.turnId ?? intent.utteranceId;
  const dispatchedAt = Date.now();
  const existingSpeechStoppedAt = state.earlyFirstStep.speechStoppedAtByUtterance.get(intent.utteranceId);

  const appLocale = resolved.call.action.kind === 'open_application'
    ? (/\p{Script=Han}/u.test(intent.transcript) ? 'zh' : 'en')
    : undefined;
  const spokenName = appLocale === 'zh' ? extractEarlyFirstStepCandidates(intent.transcript)
    .find(candidate => canonicalEarlyActionKey(candidate.action) === resolved.call.actionKey)?.label : undefined;
  const record: EarlyFirstStepRecord = {
    utteranceId: intent.utteranceId,
    turnId,
    workItemId,
    action: resolved.call.action,
    actionKey: resolved.call.actionKey,
    label: resolved.call.label,
    title: spokenName ?? resolved.call.label,
    appLocale,
    canFront: intent.canFront,
    toolName: resolved.call.toolName,
    status: 'provisional',
    dispatchedAt,
    ...(existingSpeechStoppedAt !== undefined ? { speechStoppedAt: existingSpeechStoppedAt } : {}),
    retracted: false,
    retractionAcknowledged: false,
    suppressFinalDelegate: false,
  };

  record.frontRequested = !!matchingFrontRequest(record, intent.transcript);
  // open -a activates unconditionally. With no background-capable tool,
  // leave the full turn untouched unless the same speaker later asks for focus.
  if (record.toolName === 'computer_use' && !record.frontRequested) {
    logger.info('voice early first step deferred', {
      utteranceId: record.utteranceId, turnId, focus: 'kept', focusReason: 'not_requested', reason: 'legacy_open_activates',
    });
    state.earlyFirstStep.deferredLegacy = {
      utteranceId: record.utteranceId,
      resume: transcript => {
        if (!record.canFront?.()) {
          state.earlyFirstStep.deferredLegacy = undefined;
          return;
        }
        if (!matchingFrontRequest(record, transcript)) return;
        state.earlyFirstStep.deferredLegacy = undefined;
        void dispatchEarlyFirstStepIntent(state, { ...intent, transcript }, deps);
      },
    };
    return 'EARLY_FIRST_STEP_DEFERRED';
  }
  state.earlyFirstStep.recordsByUtterance.set(intent.utteranceId, record);
  state.earlyFirstStep.utteranceByWorkItem.set(workItemId, intent.utteranceId);
  state.pendingStartedAtById.set(workItemId, dispatchedAt);
  state.firstStepClocks.set(
    workItemId,
    new VoiceFirstStepClock(existingSpeechStoppedAt, {
      utteranceId: intent.utteranceId,
      turnId,
    }),
  );

  const appCopy = appLocale ? VOICE_APP_STOP[appLocale] : undefined;
  const isCancelled = () => record.retracted || record.status === 'cancelled';
  await deps.ensureListener(state);
  if (isCancelled() || state.emit === null) {
    record.status = 'cancelled';
    state.firstStepClocks.delete(workItemId);
    state.pendingStartedAtById.delete(workItemId);
    return 'EARLY_FIRST_STEP_CANCELLED';
  }

  const keepManagedPage = record.action.kind === 'navigate';
  deps.upsert(state, {
    id: workItemId,
    title: record.title,
    shortName: keepManagedPage ? VOICE_WEB_OPEN[getHostUiLocale()].shortName : record.title,
    laneKey: `early:${intent.utteranceId}`,
    submissionKey: `early:${intent.utteranceId}:${record.actionKey}`,
    dispatchOrigin: 'host_routed',
    status: 'running',
  });
  recordVoiceWorkEvent({ phase: 'dispatch', workItemId });
  getPermissionModeManager().markLiveVoiceSession(state.neoSessionId, deps.runHoldId(workItemId));

  logger.info('voice early first step dispatched', {
    workItemId,
    utteranceId: intent.utteranceId,
    turnId,
    toolName: resolved.call.toolName,
    actionKind: resolved.call.action.kind,
    ...(appLocale ? focusFields(record) : {}),
    dispatchedAt,
  });

  try {
    const tm = await getVoiceTaskManager();
    if (isCancelled()) {
      deps.settle(state, workItemId, 'cancelled');
      return 'EARLY_FIRST_STEP_CANCELLED';
    }
    if (typeof tm.executeBoundedBackgroundTool !== 'function') {
      record.status = 'failed';
      state.firstStepClocks.delete(workItemId);
      deps.settle(state, workItemId, 'failed', appCopy?.failed ?? 'Bounded tool execution unavailable');
      return 'EARLY_FIRST_STEP_FAILED';
    }
    const result = await tm.executeBoundedBackgroundTool({
      taskId: workItemId,
      sessionId: state.neoSessionId,
      toolName: resolved.call.toolName,
      params: resolved.call.params,
      keepManagedPage,
      onManagedPageKept: serviceKey => { record.keptServiceKey = serviceKey; },
      title: record.title,
      turnId,
      validateToolCall: (toolName, params) => {
        const check = assertAllowedBoundedEarlyToolCall(toolName, params, workbenchPolicy);
        if (!check.ok || keepManagedPage) return check;
        if (toolName !== record.toolName || check.actionKey !== record.actionKey
          || (toolName === 'computer_use' && (!record.canFront?.() || isCancelled()))) {
          return { ok: false, code: 'CANCELLED' };
        }
        return check;
      },
    });

    const started = result.metadata?.executionStarted === true;
    const cancelled = isCancelled() || result.metadata?.cancelled === true;

    if (started && result.success) {
      record.launchConfirmed = true;
      record.status = 'completed';
      record.executionEndedAt ??= Date.now();
      if (record.action.kind === 'open_application') {
        if (cancelled) settleFocus(record, 'cancelled');
        else if (record.toolName === 'computer_use') settleFocus(record, 'fronted');
        else {
          record.launchTarget = earlyLaunchTarget(record.action, result);
          void frontAfterLaunch(state, record);
        }
      }
      deps.settle(state, workItemId, keepManagedPage && !hasLiveResult(state.neoSessionId, record) ? 'unverified' : 'done');
      return record.retracted ? 'EARLY_FIRST_STEP_RETRACTED' : 'EARLY_FIRST_STEP_COMPLETED';
    }
    if (cancelled) {
      record.status = 'cancelled';
      const clock = state.firstStepClocks.get(workItemId);
      if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(workItemId);
      deps.settle(state, workItemId, 'cancelled');
      return 'EARLY_FIRST_STEP_CANCELLED';
    }
    if (!started) {
      record.status = 'denied';
      state.firstStepClocks.delete(workItemId);
      deps.settle(state, workItemId, 'failed', appCopy?.denied ?? result.error ?? 'Approval required or denied');
      return 'EARLY_FIRST_STEP_DENIED';
    }
    record.status = 'failed';
    const clock = state.firstStepClocks.get(workItemId);
    if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(workItemId);
    deps.settle(state, workItemId, 'failed', appCopy?.failed ?? result.error ?? 'Early open failed');
    return 'EARLY_FIRST_STEP_FAILED';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    record.status = record.retracted ? 'cancelled' : 'failed';
    const clock = state.firstStepClocks.get(workItemId);
    if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(workItemId);
    deps.settle(state, workItemId, record.retracted ? 'cancelled' : 'failed', appCopy?.failed ?? message);
    return record.retracted ? 'EARLY_FIRST_STEP_CANCELLED' : 'EARLY_FIRST_STEP_FAILED';
  } finally {
    if (record.status === 'denied' || record.status === 'failed' || record.status === 'cancelled') {
      settleFocus(record, record.status);
    }
  }
}

async function cancelPendingOpen(state: LedgerState, record: EarlyFirstStepRecord): Promise<void> {
  void cancelPendingFocus(state, record);
  if (
    record.status === 'provisional'
    || record.status === 'awaiting_approval'
    || record.status === 'running'
  ) {
    record.status = 'cancelled';
    abortBoundedBackgroundTool(record.workItemId);
    const clock = state.firstStepClocks.get(record.workItemId);
    if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(record.workItemId);
    try {
      const tm = state.taskManagerRef ?? await getVoiceTaskManager();
      await cancelVoiceManagedTask(tm, state.neoSessionId, record.workItemId);
    } catch (error) {
      logger.warn('failed to cancel pending early first step', {
        workItemId: record.workItemId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export async function retractEarlyFirstStepIntent(
  state: LedgerState,
  intent: Extract<VoiceIntent, { kind: 'retract_early_first_step' }>,
): Promise<string> {
  if (state.earlyFirstStep.deferredLegacy?.utteranceId === intent.utteranceId) state.earlyFirstStep.deferredLegacy = undefined;
  const direct = state.earlyFirstStep.recordsByUtterance.get(intent.utteranceId);
  if (intent.mode === 'cancel_pending') {
    // No retracted ledger entry, delegate suppression or acknowledgment on a prefix.
    if (direct) await cancelPendingOpen(state, direct);
    else if (intent.fallbackToRecent) {
      await Promise.all([...state.earlyFirstStep.recordsByUtterance.values()].map(record => cancelPendingOpen(state, record)));
    }
    return 'EARLY_FIRST_STEP_CANCELLED';
  }
  const previous = state.earlyFirstStep.retractedUtterances.get(intent.utteranceId);
  if (intent.mode === 'stop' && previous?.speech) return previous.speech;
  state.earlyFirstStep.retractedUtterances.set(intent.utteranceId, {
    mode: intent.mode,
  });

  const targets: EarlyFirstStepRecord[] = [];
  if (direct) targets.push(direct);

  if (intent.mode === 'stop') {
    for (const candidateRecord of state.earlyFirstStep.recordsByUtterance.values()) {
      if (candidateRecord === direct) continue;
      const isPending = candidateRecord.frontPending
        || candidateRecord.status === 'provisional'
        || candidateRecord.status === 'awaiting_approval'
        || candidateRecord.status === 'running';
      const isRecentCompleted =
        intent.fallbackToRecent === true
        && !direct
        && candidateRecord.status === 'completed'
        && !candidateRecord.retractionAcknowledged;
      if (isPending || isRecentCompleted) {
        targets.push(candidateRecord);
      }
    }
  }

  if (targets.length === 0) {
    return 'EARLY_FIRST_STEP_RETRACTED';
  }

  // Freeze one answer before any asynchronous cancellation or delayed delegate.
  const anchor = direct ?? targets[0];
  const shouldSpeak = !anchor.retractionAcknowledged;
  const speech = stopSpeech(direct ?? (targets.length === 1 ? anchor : undefined));
  for (const record of targets) {
    record.retracted = true;
    if (intent.mode === 'stop') {
      if (record.action.kind === 'open_application') intent.dropQueuedAppApproval?.(record.workItemId);
      record.suppressFinalDelegate = true;
      record.retractionAcknowledged = true;
      state.earlyFirstStep.retractedUtterances.set(record.utteranceId, {
        mode: 'stop', appStop: record.action.kind === 'open_application',
        speech: record === anchor ? speech : stopSpeech(record),
      });
    }
  }
  // A follow-up stop also needs a receipt under its own utterance ID.
  if (intent.mode === 'stop' && !direct) {
    state.earlyFirstStep.retractedUtterances.set(intent.utteranceId, {
      mode: 'stop', speech, appStop: targets.some(record => record.action.kind === 'open_application'),
    });
  }
  for (const record of targets) await cancelPendingOpen(state, record);
  if (intent.mode === 'stop') {
    if (shouldSpeak) speakStoppedOnce(state, anchor, speech);
    return speech;
  }
  return 'EARLY_FIRST_STEP_REPLACED';
}

export async function abortEarlyFirstStepsOnEndCall(state: LedgerState): Promise<void> {
  state.earlyFirstStep.deferredLegacy = undefined;
  for (const record of state.earlyFirstStep.recordsByUtterance.values()) {
    if (record.frontRequested) void cancelPendingFocus(state, record);
    if (
      record.status === 'provisional'
      || record.status === 'awaiting_approval'
      || record.status === 'running'
    ) {
      record.retracted = true;
      record.status = 'cancelled';
      abortBoundedBackgroundTool(record.workItemId);
      try {
        const tm = state.taskManagerRef ?? await getVoiceTaskManager();
        await cancelVoiceManagedTask(tm, state.neoSessionId, record.workItemId);
      } catch {
        // Call is tearing down; best-effort cancellation.
      }
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPureSameOpenPrompt(record: EarlyFirstStepRecord, prompt: string): boolean {
  const url = explicitVoiceWebOpen(prompt);
  if (url) return canonicalEarlyActionKey({ kind: 'navigate', url }) === record.actionKey;
  let rest = prompt.trim();
  if (!rest) return true;
  const targets = record.action.kind === 'open_application'
    ? [record.action.targetApp, record.label]
    : [
        record.action.url,
        record.action.url.replace(/\/$/, ''),
        record.action.url.replace(/^https?:\/\//i, '').replace(/\/$/, ''),
        record.label,
        ...[...voiceDomains(prompt)]
          .filter((domain) => canonicalEarlyActionKey({ kind: 'navigate', url: domain.url }) === record.actionKey)
          .map((domain) => domain.raw),
      ].sort((a, b) => b.length - a.length);
  for (const target of targets) {
    if (!target) continue;
    const escaped = escapeRegExp(target);
    rest = rest.replace(new RegExp(escaped, 'gi'), ' ');
  }
  // Remove leading open verb + polite filler; only treat as pure-open if nothing substantive remains.
  rest = rest
    .replace(/^\s*(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:open|launch|start|go\s+to|navigate\s+to|bring\s+up|switch\s+to)\s+(?:the\s+)?/i, '')
    .replace(/^\s*(?:\u8bf7|\u9ebb\u70e6\u4f60?|\u5e2e\u6211|\u7ed9\u6211)*\s*(?:\u6253\u5f00|\u542f\u52a8|\u5f00\u542f|\u8fdb\u5165|\u5207\u5230|\u5207\u6362\u5230|\u53bb|\u524d\u5f80|\u8bbf\u95ee)\s*(?:\u4e00\u4e0b|\u4e00\u4e2a|\u4e2a)?/g, '')
    .replace(/[\s,.;:!?'"\u3002\uff0c\uff01\uff1f\u3001\uff1b\uff1a]+/g, ' ')
    .trim();
  if (!rest) return true;
  // Benign self-purpose trailing phrase (no action requested of Neo) counts as pure open.
  return /^(?:for\s+me|for\s+the\s+user|please|now|right\s+now|app|application|page|website|so\s+(?:the\s+user|i)\s+can\s+(?:check|view|look\s+at|use|see)\b[^.!?]*|i\s+want\s+to\s+(?:check|view|look\s+at|use|see)\b[^.!?]*|\u4e00\u4e0b|\u5427|\u5e94\u7528|\u7f51\u9875)$/i.test(rest);
}

function delegateMatchesEarlyRecord(
  record: EarlyFirstStepRecord,
  title: string,
  prompt: string,
): boolean {
  const candidates = [
    ...extractEarlyFirstStepCandidates(title),
    ...extractEarlyFirstStepCandidates(prompt),
  ];
  if (candidates.some((candidate) => canonicalEarlyActionKey(candidate.action) === record.actionKey)) {
    return true;
  }
  const lower = `${title}\n${prompt}`.toLowerCase();
  if (record.action.kind === 'open_application') {
    return lower.includes(record.action.targetApp.toLowerCase());
  }
  return lower.includes(record.action.url.toLowerCase()) || lower.includes(record.label.toLowerCase());
}

function delegateTargetsSupersededRecord(
  record: EarlyFirstStepRecord,
  title: string,
  prompt: string,
): boolean {
  if (!delegateMatchesEarlyRecord(record, title, prompt)) {
    return false;
  }
  const combinedCandidates = [
    ...extractEarlyFirstStepCandidates(title),
    ...extractEarlyFirstStepCandidates(prompt),
  ];
  const hasReplacementTarget = combinedCandidates.some(
    (candidate) => canonicalEarlyActionKey(candidate.action) !== record.actionKey,
  );
  if (hasReplacementTarget) {
    return false;
  }
  if (
    detectEarlyFirstStepRetraction(prompt) !== null
    && !delegateMatchesEarlyRecord(record, title, '')
  ) {
    return false;
  }
  return true;
}

type FinalDelegateReconciliation =
  | { decision: 'proceed' }
  | { decision: 'blocked_retracted' | 'blocked_denied'; speech: string }
  | { decision: 'deduplicated_unverified'; speech: string }
  | { decision: 'deduplicated_completed'; speech: string }
  | { decision: 'deduplicated_in_flight'; speech: string }
  | { decision: 'pending_approval'; speech: string }
  | { decision: 'allow_with_context'; systemNote: string };

export function reconcileFinalDelegateWithEarlyStep(
  state: LedgerState,
  input: { title: string; prompt: string; utteranceId?: string },
): FinalDelegateReconciliation {
  const utteranceId = input.utteranceId ?? state.earlyFirstStep.currentUtteranceId;
  if (!utteranceId) return { decision: 'proceed' };

  const retraction = state.earlyFirstStep.retractedUtterances.get(utteranceId);
  if (retraction?.mode === 'stop') {
    return { decision: 'blocked_retracted', speech: retraction.speech ?? VOICE_APP_STOP.en.stopped };
  }

  const record = state.earlyFirstStep.recordsByUtterance.get(utteranceId);
  if (!record) return { decision: 'proceed' };
  if (record.retracted && record.suppressFinalDelegate) {
    return { decision: 'blocked_retracted', speech: stopSpeech(record) };
  }
  if (record.retracted) {
    if (delegateTargetsSupersededRecord(record, input.title, input.prompt)) {
      return {
        decision: 'blocked_retracted',
        speech: `Opening ${record.label} was replaced and skipped.`,
      };
    }
    return { decision: 'proceed' };
  }
  if (record.status === 'denied' && record.action.kind === 'navigate' && isPureSameOpenPrompt(record, input.prompt)) {
    return { decision: 'blocked_denied', speech: VOICE_WEB_OPEN[getHostUiLocale()].denied };
  }
  if (record.status === 'denied' || record.status === 'failed' || record.status === 'cancelled') {
    return { decision: 'proceed' };
  }
  if (!delegateMatchesEarlyRecord(record, input.title, input.prompt)) {
    return { decision: 'proceed' };
  }

  const front = matchingFrontRequest(record, input.prompt);
  const pureSameOpen = front
    ? /^(?:please|now|for me|吧)?[，。！？,.!?\s]*$/i.test(front.rest)
    : isPureSameOpenPrompt(record, input.prompt);
  if (record.status === 'completed' && (front || record.frontRequested) && record.focusOutcome !== 'fronted') {
    if (record.frontPending && !record.focusOutcome && pureSameOpen) {
      return { decision: 'deduplicated_in_flight', speech: `${record.label} is already opening.` };
    }
    const detail = record.frontPending && !record.focusOutcome
      ? 'Foreground activation is still in progress. Do not duplicate it.'
      : record.focusOutcome === 'denied' || record.focusOutcome === 'cancelled'
        ? 'The app is not in front. Foreground activation was denied or cancelled. Do not retry it.'
        : 'The app is not in front.';
    return {
      decision: 'allow_with_context',
      systemNote: `${record.label} is already open. Do not reopen it. ${detail} Continue with the remaining request.`,
    };
  }
  if (pureSameOpen) {
    if (record.status === 'awaiting_approval') {
      return {
        decision: 'pending_approval',
        speech: `Opening ${record.label} is still waiting for approval on screen and has not completed yet.`,
      };
    }
    if (record.status === 'completed') {
      if (record.action.kind === 'navigate' && !hasLiveResult(state.neoSessionId, record)) {
        return { decision: 'deduplicated_unverified', speech: VOICE_WEB_OPEN[getHostUiLocale()].unverified };
      }
      return {
        decision: 'deduplicated_completed',
        speech: `${record.label} is already open.`,
      };
    }
    return {
      decision: 'deduplicated_in_flight',
      speech: `${record.label} is already opening.`,
    };
  }

  if (record.status === 'awaiting_approval') {
    return {
      decision: 'allow_with_context',
      systemNote: `Early open for ${record.label} is still waiting for user approval and has NOT completed yet. Do not treat it as already open; continue with the user's remaining request once approved.`,
    };
  }
  // Early managed navigations run in an isolated surface that follow-up agent runs do not inherit.
  if (record.action.kind === 'navigate') {
    return { decision: 'proceed' };
  }
  if (record.status === 'completed') {
    return {
      decision: 'allow_with_context',
      systemNote: `Early first step already opened ${record.label} for this turn. Do not open it again; continue only with the remaining request.`,
    };
  }
  return {
    decision: 'allow_with_context',
    systemNote: `Early open for ${record.label} is currently in progress for this turn. Do not open it again if already visible; continue with the remaining request.`,
  };
}
