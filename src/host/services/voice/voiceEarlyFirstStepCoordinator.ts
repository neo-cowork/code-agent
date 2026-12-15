import type { AgentEvent } from '../../../shared/contract';
import { createLogger } from '../infra/logger';
import { getConfigService } from '../core/configService';
import { getPermissionModeManager } from '../../permissions/modes';
import { getToolResolver } from '../../tools/dispatch/toolResolver';
import type { LedgerState } from './voiceDispatchTypes';
import { VoiceFirstStepClock } from './voiceFirstStepClock';
import { resolveNarrationSpeaker } from './voiceNarration';
import { cancelVoiceManagedTask, getVoiceTaskManager } from './voiceTaskManagerBridge';
import { recordVoiceWorkEvent } from './voiceTelemetry';
import {
  extractEarlyFirstStepCandidates,
  type EarlyFirstStepRetractionKind,
} from './voiceEarlyFirstStepJev';
import {
  assertAllowedBoundedEarlyToolCall,
  canonicalEarlyActionKey,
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
  speechStoppedAt?: number;
  executionStartedAt?: number;
  executionEndedAt?: number;
  retracted: boolean;
  retractionAcknowledged: boolean;
  suppressFinalDelegate: boolean;
}

export interface VoiceEarlyFirstStepLedger {
  currentUtteranceId: string | null;
  recordsByUtterance: Map<string, EarlyFirstStepRecord>;
  utteranceByWorkItem: Map<string, string>;
  retractedUtterances: Map<string, { mode: EarlyFirstStepRetractionKind; acknowledged: boolean }>;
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

function readBrowserWorkbenchPolicy(): { allowedHosts: string[]; blockedHosts: string[] } {
  try {
    const settings = getConfigService().getSettings() as {
      browserWorkbench?: { allowedHosts?: string[]; blockedHosts?: string[] };
    };
    return {
      allowedHosts: Array.isArray(settings.browserWorkbench?.allowedHosts)
        ? settings.browserWorkbench.allowedHosts
        : [],
      blockedHosts: Array.isArray(settings.browserWorkbench?.blockedHosts)
        ? settings.browserWorkbench.blockedHosts
        : [],
    };
  } catch {
    return { allowedHosts: [], blockedHosts: [] };
  }
}

export function noteEarlyUtteranceStarted(state: LedgerState, utteranceId: string): void {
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
  if (!record) return;
  if (event.type === 'permission_request') {
    if (record.status === 'provisional' || record.status === 'running') {
      record.status = 'awaiting_approval';
    }
  } else if (event.type === 'tool_call_start') {
    record.status = 'running';
    record.executionStartedAt ??= Date.now();
  } else if (event.type === 'tool_call_end') {
    record.executionEndedAt = Date.now();
  }
}

function speakStoppedOnce(state: LedgerState, record: EarlyFirstStepRecord): void {
  if (record.retractionAcknowledged) return;
  record.retractionAcknowledged = true;
  const entry = state.earlyFirstStep.retractedUtterances.get(record.utteranceId);
  if (entry) entry.acknowledged = true;
  if (!state.narrate) return;
  const speaker = resolveNarrationSpeaker(state.activeAgentId);
  state.narrate({
    workItemId: `${record.workItemId}:early-stop`,
    status: 'announcement',
    title: record.title,
    summary: 'I stopped there.',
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
    status: 'done' | 'failed' | 'cancelled',
    detail?: string,
  ) => void;
}

export async function dispatchEarlyFirstStepIntent(
  state: LedgerState,
  intent: {
    utteranceId: string;
    turnId?: string;
    action: EarlyFirstStepAction;
    transcript: string;
    speakerMismatch?: boolean;
  },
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

  const record: EarlyFirstStepRecord = {
    utteranceId: intent.utteranceId,
    turnId,
    workItemId,
    action: resolved.call.action,
    actionKey: resolved.call.actionKey,
    label: resolved.call.label,
    title: resolved.call.label,
    toolName: resolved.call.toolName,
    status: 'provisional',
    dispatchedAt,
    ...(existingSpeechStoppedAt !== undefined ? { speechStoppedAt: existingSpeechStoppedAt } : {}),
    retracted: false,
    retractionAcknowledged: false,
    suppressFinalDelegate: false,
  };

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

  await deps.ensureListener(state);
  if (record.retracted || state.emit === null) {
    record.status = 'cancelled';
    state.firstStepClocks.delete(workItemId);
    state.pendingStartedAtById.delete(workItemId);
    return 'EARLY_FIRST_STEP_CANCELLED';
  }

  deps.upsert(state, {
    id: workItemId,
    title: record.title,
    shortName: record.title.slice(0, 6),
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
    dispatchedAt,
  });

  try {
    const tm = await getVoiceTaskManager();
    if (typeof tm.executeBoundedBackgroundTool !== 'function') {
      record.status = 'failed';
      state.firstStepClocks.delete(workItemId);
      deps.settle(state, workItemId, 'failed', 'Bounded tool execution unavailable');
      return 'EARLY_FIRST_STEP_FAILED';
    }
    const result = await tm.executeBoundedBackgroundTool({
      taskId: workItemId,
      sessionId: state.neoSessionId,
      toolName: resolved.call.toolName,
      params: resolved.call.params,
      title: record.title,
      turnId,
      validateToolCall: (toolName, params) => assertAllowedBoundedEarlyToolCall(toolName, params, workbenchPolicy),
    });

    const started = result.metadata?.executionStarted === true;
    const cancelled = record.retracted || result.metadata?.cancelled === true;

    if (started && result.success) {
      record.status = 'completed';
      record.executionEndedAt ??= Date.now();
      deps.settle(state, workItemId, 'done');
      if (record.retracted) {
        const retraction = state.earlyFirstStep.retractedUtterances.get(intent.utteranceId);
        if (retraction?.mode === 'stop') speakStoppedOnce(state, record);
      }
      return 'EARLY_FIRST_STEP_COMPLETED';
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
      deps.settle(state, workItemId, 'failed', result.error ?? 'Approval required or denied');
      return 'EARLY_FIRST_STEP_DENIED';
    }
    record.status = 'failed';
    const clock = state.firstStepClocks.get(workItemId);
    if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(workItemId);
    deps.settle(state, workItemId, 'failed', result.error ?? 'Early open failed');
    return 'EARLY_FIRST_STEP_FAILED';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    record.status = record.retracted ? 'cancelled' : 'failed';
    const clock = state.firstStepClocks.get(workItemId);
    if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(workItemId);
    deps.settle(state, workItemId, record.retracted ? 'cancelled' : 'failed', message);
    return record.retracted ? 'EARLY_FIRST_STEP_CANCELLED' : 'EARLY_FIRST_STEP_FAILED';
  }
}

export async function retractEarlyFirstStepIntent(
  state: LedgerState,
  intent: {
    utteranceId: string;
    turnId?: string;
    mode: EarlyFirstStepRetractionKind;
    fallbackToRecent?: boolean;
  },
): Promise<string> {
  const previous = state.earlyFirstStep.retractedUtterances.get(intent.utteranceId);
  state.earlyFirstStep.retractedUtterances.set(intent.utteranceId, {
    mode: intent.mode,
    acknowledged: previous?.acknowledged ?? false,
  });

  let record = state.earlyFirstStep.recordsByUtterance.get(intent.utteranceId);
  if (!record && intent.mode === 'stop' && intent.fallbackToRecent) {
    const recent = [...state.earlyFirstStep.recordsByUtterance.values()].pop();
    if (recent && !recent.retractionAcknowledged && (
      recent.status === 'provisional'
      || recent.status === 'awaiting_approval'
      || recent.status === 'running'
      || recent.status === 'completed'
    )) {
      record = recent;
      state.earlyFirstStep.retractedUtterances.set(recent.utteranceId, {
        mode: 'stop',
        acknowledged: recent.retractionAcknowledged,
      });
    }
  }
  if (!record) {
    return 'EARLY_FIRST_STEP_RETRACTED';
  }
  record.retracted = true;
  if (intent.mode === 'stop') {
    record.suppressFinalDelegate = true;
  }

  if (
    record.status === 'provisional'
    || record.status === 'awaiting_approval'
    || record.status === 'running'
  ) {
    record.status = 'cancelled';
    const clock = state.firstStepClocks.get(record.workItemId);
    if (clock && !clock.hasCompletedAction) state.firstStepClocks.delete(record.workItemId);
    try {
      const tm = await getVoiceTaskManager();
      await cancelVoiceManagedTask(tm, state.neoSessionId, record.workItemId);
    } catch (error) {
      logger.warn('failed to cancel pending early first step', {
        workItemId: record.workItemId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (intent.mode === 'stop') {
    speakStoppedOnce(state, record);
    return 'I stopped there.';
  }
  return 'EARLY_FIRST_STEP_REPLACED';
}

export async function abortEarlyFirstStepsOnEndCall(state: LedgerState): Promise<void> {
  for (const record of state.earlyFirstStep.recordsByUtterance.values()) {
    if (
      record.status === 'provisional'
      || record.status === 'awaiting_approval'
      || record.status === 'running'
    ) {
      record.retracted = true;
      record.status = 'cancelled';
      try {
        const tm = await getVoiceTaskManager();
        await cancelVoiceManagedTask(tm, state.neoSessionId, record.workItemId);
      } catch {
        // Call is tearing down; best-effort cancellation.
      }
    }
  }
}

const FOLLOW_ON_ACTION_PATTERN =
  /\b(?:click|type|enter|fill|submit|send|delete|remove|edit|write|create|compose|calculate|compute|search|find|summarize|compare|download|upload|buy|pay|reply|post|message|email|draft|copy|paste|export)\b|(?:\u70b9\u51fb|\u8f93\u5165|\u586b\u5199|\u63d0\u4ea4|\u53d1\u9001|\u5220\u9664|\u7f16\u8f91|\u5199\u5165|\u521b\u5efa|\u8ba1\u7b97|\u641c\u7d22|\u603b\u7ed3|\u5bf9\u6bd4|\u4e0b\u8f7d|\u4e0a\u4f20|\u652f\u4ed8|\u56de\u590d|\u53d1\u5e03)/i;

function delegateMatchesEarlyRecord(
  record: EarlyFirstStepRecord,
  title: string,
  prompt: string,
): boolean {
  const combined = `${title} ${prompt}`;
  const candidates = extractEarlyFirstStepCandidates(combined);
  if (candidates.some((candidate) => canonicalEarlyActionKey(candidate.action) === record.actionKey)) {
    return true;
  }
  const lower = combined.toLowerCase();
  if (record.action.kind === 'open_application') {
    return lower.includes(record.action.targetApp.toLowerCase());
  }
  return lower.includes(record.action.url.toLowerCase()) || lower.includes(record.label.toLowerCase());
}

type FinalDelegateReconciliation =
  | { decision: 'proceed' }
  | { decision: 'blocked_retracted'; speech: string }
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
    return { decision: 'blocked_retracted', speech: 'I stopped there.' };
  }

  const record = state.earlyFirstStep.recordsByUtterance.get(utteranceId);
  if (!record) return { decision: 'proceed' };
  if (record.retracted && record.suppressFinalDelegate) {
    return { decision: 'blocked_retracted', speech: 'I stopped there.' };
  }
  if (record.status === 'denied' || record.status === 'failed' || record.status === 'cancelled') {
    return { decision: 'proceed' };
  }
  if (!delegateMatchesEarlyRecord(record, input.title, input.prompt)) {
    return { decision: 'proceed' };
  }

  if (record.status === 'awaiting_approval') {
    return {
      decision: 'pending_approval',
      speech: `Opening ${record.label} is still waiting for approval on screen and has not completed yet.`,
    };
  }

  const hasFollowOnWork = FOLLOW_ON_ACTION_PATTERN.test(input.prompt);
  if (!hasFollowOnWork) {
    if (record.status === 'completed') {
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

  if (record.status === 'completed') {
    return {
      decision: 'allow_with_context',
      systemNote: `Early first step already opened ${record.label} for this turn. Do not open it again; continue only with the remaining request.`,
    };
  }
  return {
    decision: 'deduplicated_in_flight',
    speech: `${record.label} is already opening.`,
  };
}
