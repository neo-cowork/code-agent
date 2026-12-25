import { randomUUID } from 'node:crypto';
import type { AgentEvent, Message, ToolResult } from '../../../shared/contract';
import { isModelEnvBlockerClass, type EnvAssistNotice } from '../../../shared/contract/envAssist';
import { peekEnvBlockedNote } from '../../agent/runtime/envBlockedNotes';
import { emitExternalAgentEvent } from '../../services/agentEngine/agentEngineEventSink';
import { getDatabase } from '../../services/core/databaseService';
import { getSessionManager } from '../../services/infra/sessionManager';
import { classifyCuaFailure } from '../../mcp/cuaFailureStats';
import { parseCuaToolName } from '../cuaAppTarget';
import { classifyEnvBlocker, cuaFailureText } from './classify';
import { readCuaHelperPermissionState } from './cua/helperPermissionState';
import { canOpenEnvSettings } from './settingsPane';
import { canRequestEnvGrant } from './shellBridge/client';
import { followRuntimeInstall, holdForRuntimeInstall, isRuntimeNotice, watchOfflineRuntimeCard, runtimeBlockerFor, runtimeModelGuidance, runtimeNoticeFor } from './runtimeNotice';
import { queueNoticeWrite } from './noticeWriteQueue';
import { calendarAccess } from './probes/passiveProbes';
import { attendedRefusalMetadata, hasFreshNativeRefusal, isNativeAutomationTarget, nativeDeniedSentence, nativePermissionAction, nativePermissionPane, nativeToolPassiveBridge, readNativeAutomation } from './nativeToolPermission';

function permissionModelInstruction(notice: EnvAssistNotice): string {
  if (notice.sentenceKey === 'env.sentence.filesDelete') {
    return notice.action?.kind === 'open_settings_pane'
      ? "The card has an Open Files and Folders settings button. In one short sentence in the user's language, tell them to use that button to open Files and Folders in System Settings, allow Neo there, then retry the deletion. Do not claim you will check or continue on your own."
      : "The card has no button because opening settings is unavailable here. In one short sentence in the user's language, tell them to open System Settings on the Mac, go to Privacy & Security > Files and Folders, allow Neo there, then retry the deletion. Do not claim a button is available.";
  }
  if (notice.sentenceKey === nativeDeniedSentence(notice)) {
    return [
      "Finish what you can. In the user's language, say plainly which part was not done because access is off.",
      notice.action ? 'If you mention how to change this, point only to the Open System Settings button on the card.'
        : 'Do not claim a button is available.',
      'Do not ask for permission again in this task or suggest retrying the missing step now.',
    ].join(' ');
  }
  if (notice.action?.labelKey === 'env.allow.openSettings') {
    return "In the user's language, point to the Open System Settings button on the card and tell them to ask again after enabling access.";
  }
  // Runs that cannot park need the user to ask again after granting access.
  return notice.action
    ? "The card has an allow button. In one short sentence in the user's language, tell them to allow it with that button on the card and then ask again. Do not claim you will check or continue on your own. Do not suggest a different authorization route."
    : "The card has no button because opening settings is unavailable here. In one short sentence in the user's language, explain that permission must be granted on the desktop and then ask again. Do not claim a button is available.";
}

/** Both production tool executors pass here before observing or returning a failed result. */
export async function publishEnvAssistToolNotice(input: {
  toolName: string; result: Pick<ToolResult, 'success' | 'error' | 'output' | 'metadata'>; sessionId: string; runId?: string;
  modelResult?: Pick<ToolResult, 'success' | 'error' | 'output' | 'metadata'>;
  parkedToolCallId?: string;
  prepareParkedToolCallId?: (notice: EnvAssistNotice) => Promise<string | undefined>;
  allowGrantedCuaFallback?: (pane: 'screenCapture' | 'accessibility') => boolean;
  /** Whether the user is at this run; asked only once access reads as denied. */
  attended?: () => boolean;
  onEvent: (event: AgentEvent) => void;
  /** The call's own abort signal: a run that waits for a runtime install stops waiting when it fires. */
  signal?: AbortSignal;
}): Promise<EnvAssistNotice | null> {
  if (!input.runId) return null;
  // A cua denial is attributed to the helper app's identity, so ask the helper (passively) which pane it lacks.
  const cuaTool = parseCuaToolName(input.toolName);
  const cuaPermissions = !input.result.success && cuaTool !== null && cuaTool !== 'check_permissions'
    && classifyCuaFailure(cuaFailureText(input.result)) === 'permission' ? await readCuaHelperPermissionState() : undefined;
  // A runtime Neo installs itself (the shell hook's refusal, or the park it caused) is not a permission: its card
  // follows the install state and never depends on Settings being openable.
  const runtime = runtimeBlockerFor({ toolName: input.toolName, result: input.result, runId: input.runId, parkedToolCallId: input.parkedToolCallId });
  const parkedBlock = input.parkedToolCallId ? peekEnvBlockedNote(input.runId) : undefined;
  const notice: EnvAssistNotice | null = runtime
    ? runtimeNoticeFor({ sessionId: input.sessionId, runId: input.runId, target: runtime.target, parkedToolCallId: input.parkedToolCallId })
    : parkedBlock?.class === 'login_expired'
    ? {
      id: `${input.runId}|login_expired|${parkedBlock.target}`,
      sessionId: input.sessionId,
      runId: input.runId,
      class: 'login_expired',
      target: { id: parkedBlock.target, labelKey: `env.target.${parkedBlock.target}` },
      phase: 'needs_user',
      sentenceKey: 'env.sentence.loginExpired',
      action: { kind: 'reauthorize', labelKey: 'env.allow.loginExpired', payload: { serverName: parkedBlock.target } },
      resume: { mode: 'auto' },
      updatedAt: Date.now(),
    }
    : classifyEnvBlocker({ ...input, runId: input.runId, cuaPermissions, allowGrantedCuaFallback: input.allowGrantedCuaFallback });
  if (!notice) return null;
  const awaitingAutomation = notice.class === 'perm_automation' && input.result.metadata?.code === 'awaiting_permission';
  const parkedToolCallId = input.parkedToolCallId ?? (awaitingAutomation ? undefined : await input.prepareParkedToolCallId?.(notice));
  if (parkedToolCallId) notice.parkedToolCallId = parkedToolCallId;
  // Diagnostics remain in the connector's host log. Neither events nor model input get the raw error.
  const pane = nativePermissionPane(notice);
  const target = notice.target?.id;
  let attendedRefusal: string | undefined;
  if (pane && (target === 'calendar' || target === 'mail' || target === 'reminders')) {
    const settingsAvailable = canOpenEnvSettings();
    const grantAvailable = await canRequestEnvGrant(awaitingAutomation);
    const bridge = grantAvailable ? nativeToolPassiveBridge() : null;
    // The connector has just read "undecided", and the open dialog would only keep another read waiting.
    const access = awaitingAutomation ? 'undecided'
      : target === 'calendar' ? await calendarAccess(bridge) : (await readNativeAutomation(bridge, target)).status;
    const fresh = hasFreshNativeRefusal(input.runId, target);
    const denied = access === 'denied' || ((access === 'not_running' || access === 'unavailable')
      && (fresh || (parkedToolCallId && isNativeAutomationTarget(target) && input.result.metadata?.code === 'not_authorized')));
    if (denied) notice.sentenceKey = nativeDeniedSentence(notice) ?? notice.sentenceKey;
    if (denied && input.attended?.()) attendedRefusal = target;
    // Keep a denied card reusable even where System Settings cannot be opened from this host.
    if (!settingsAvailable) {
      if (!denied) notice.phase = 'unsupported';
      delete notice.action;
    } else {
      const settingsOnly = denied || access === 'write_only' || access === 'not_running';
      notice.action = nativePermissionAction(notice, pane, !settingsOnly && grantAvailable ? 'request_grant' : 'open_settings_pane');
    }
  } else if (notice.action?.payload && 'pane' in notice.action.payload && !canOpenEnvSettings()) {
    notice.phase = 'unsupported'; delete notice.action;
  }
  if (awaitingAutomation) {
    // The tool already explains what was not done and how to answer the dialog. Keep that safe
    // text and the structured code for the reply, stored receipt, and timeline row.
    input.result.metadata = { ...input.result.metadata, envAssist: notice };
    if (input.modelResult) input.modelResult.metadata = { ...input.modelResult.metadata, envAssist: notice };
    await publishEnvAssistNotice(notice, input.onEvent);
    return notice;
  }
  input.result.error = runtime ? runtimeModelGuidance(notice) : notice.class === 'login_expired'
    ? [
      'Model guidance (not user copy): A sign-in card has already been shown to the user.',
      'Do not repeat or quote this guidance, error text, tool names, commands, URLs, or internal status labels, including in a delegated summary.',
      "The card has a Sign in again button. In one short sentence in the user's language, tell them to sign in using the button on the card and then try again. Do not suggest opening Settings.",
    ].join(' ')
    : [
      'Model guidance (not user copy): A permission card has already been shown to the user.',
      'Do not repeat or quote this guidance, error text, tool names, commands, or internal status labels, including in a delegated summary.',
      permissionModelInstruction(notice),
    ].join(' ');
  input.result.output = undefined;
  input.result.metadata = { envAssist: notice, ...(attendedRefusal ? attendedRefusalMetadata(attendedRefusal) : {}) };
  if (input.modelResult) Object.assign(input.modelResult, { error: input.result.error, output: undefined, metadata: input.result.metadata });
  await publishEnvAssistNotice(notice, input.onEvent);
  // The install runs on its own; the card keeps up with it even for a run that cannot wait for it.
  if (runtime) watchOfflineRuntimeCard(notice);
  if (notice.phase === 'fixing') {
    followRuntimeInstall(notice);
    if (runtime && !input.parkedToolCallId) {
      const guidance = await holdForRuntimeInstall(notice, input.signal);
      input.result.error = guidance;
      if (input.modelResult) Object.assign(input.modelResult, { error: guidance });
    }
  }
  return notice;
}

export async function publishEnvAssistNotice(notice: EnvAssistNotice, onEvent: (event: AgentEvent) => void): Promise<void> {
  await queueNoticeWrite(notice, async () => {
    const manager = getSessionManager();
    const messages = await manager.getMessages(notice.sessionId);
    // A card still waiting (for the user, or for an install) is re-pointed instead of joined by a second card.
    const open = isRuntimeNotice(notice) ? ['needs_user', 'fixing'] : ['needs_user'];
    const live = (open.includes(notice.phase) || notice.class === 'offline') ? messages.findLast((m) => {
      const candidate = m.metadata?.envAssist;
      if (isModelEnvBlockerClass(notice.class)) return candidate?.phase === notice.phase && candidate.class === notice.class && candidate.target?.id === notice.target?.id && candidate.runId === notice.runId;
      const sameClass = candidate && (candidate.class === notice.class
        || (nativePermissionPane(notice) === 'calendars' && nativePermissionPane(candidate) === 'calendars'));
      return candidate?.phase !== undefined && (open.includes(candidate.phase) || (notice.class === 'login_expired' && candidate.phase === 'unconfirmed')) && sameClass && candidate.target?.id === notice.target?.id;
    }) : undefined;
    let persisted = live ?? messages.find((m) => m.id === `env-assist:${notice.id}`);
    const computedId = notice.id;
    if (live?.metadata?.envAssist) {
      notice.id = live.metadata.envAssist.id;
    } else if (persisted?.metadata?.envAssist?.phase === 'resolved') {
      // A resumed run can lose access again. Keep its resolved history and leave the target as the ID suffix.
      notice.id = `${notice.runId}|${notice.class}|${randomUUID()}|${notice.target?.id ?? ''}`;
      persisted = undefined;
    }
    const previous = persisted?.metadata?.envAssist;
    if (previous?.runId === notice.runId && previous.sentenceKey === 'env.sentence.filesDelete'
      && notice.sentenceKey === 'env.sentence.files') {
      notice.sentenceKey = previous.sentenceKey;
    }
    const messageId = `env-assist:${notice.id}`;
    const message: Message = {
      id: messageId, role: 'assistant', content: '', timestamp: persisted?.timestamp ?? notice.updatedAt,
      metadata: { ...persisted?.metadata, envAssist: notice },
    };
    await manager.addMessageToSession(notice.sessionId, message);
    if (!persisted || notice.class === 'offline'
      || (live && (notice.id !== computedId || live.metadata?.envAssist?.parkedToolCallId !== notice.parkedToolCallId))
      || (notice.sentenceKey === 'env.sentence.filesDelete' && previous?.sentenceKey !== notice.sentenceKey)
      || (nativePermissionPane(notice) && (previous?.sentenceKey !== notice.sentenceKey || previous?.action?.kind !== notice.action?.kind))) {
      onEvent({ type: 'env_assist_notice', data: notice });
    }
    if (!persisted) onEvent({ type: 'message', data: message });
  });
}

/** Keep a refused permission actionable. Re-read inside the write queue so concurrent probes broadcast once. */
export async function updateNativePermissionNotice(
  notice: EnvAssistNotice, change: { denied: boolean; skipped?: boolean }, now = Date.now(),
): Promise<EnvAssistNotice | undefined> {
  const pane = nativePermissionPane(notice);
  if (!pane) return undefined;
  let updated: EnvAssistNotice | undefined;
  await queueNoticeWrite(notice, async () => {
    const manager = getSessionManager();
    const persisted = (await manager.getMessages(notice.sessionId)).find((m) => m.id === `env-assist:${notice.id}`);
    const current = persisted?.metadata?.envAssist;
    if (!current || !persisted) return;
    updated = current;
    if (current.phase !== 'needs_user') return;
    const skipped = change.skipped && current.runId === notice.runId;
    const sentenceKey = (change.denied && nativeDeniedSentence(current)) || current.sentenceKey;
    const action = nativePermissionAction(current, pane, 'open_settings_pane');
    if (current.sentenceKey === sentenceKey && current.action?.labelKey === action.labelKey && (!skipped || !current.parkedToolCallId)) return;
    updated = { ...current, sentenceKey, action, updatedAt: now };
    if (skipped) {
      delete updated.parkedToolCallId;
      updated.resume = { mode: 'manual' };
    }
    await manager.addMessageToSession(notice.sessionId, { ...persisted, metadata: { ...persisted.metadata, envAssist: updated } });
    emitExternalAgentEvent(notice.sessionId, { type: 'env_assist_notice', data: updated });
  });
  return updated;
}

export async function settleParkedAutomationNotice(sessionId: string, runId: string, toolCallId: string, declined: boolean): Promise<void> {
  const messages = await getSessionManager().getMessages(sessionId);
  const notice = messages.findLast((message) => {
    const card = message.metadata?.envAssist;
    return card?.class === 'perm_automation' && card.runId === runId && card.parkedToolCallId === toolCallId;
  })?.metadata?.envAssist;
  if (!notice) return;
  if (declined) await updateNativePermissionNotice(notice, { denied: true, skipped: true });
  else await resolveEnvAssistNotice(notice);
}

/** Once a probe reads granted (or a model switch is confirmed): persist "done" and broadcast live. */
export async function resolveEnvAssistNotice(
  notice: EnvAssistNotice,
  now = Date.now(),
  options?: { doneKey?: string; sentenceParams?: Record<string, string | number> },
): Promise<EnvAssistNotice | undefined> {
  let resolvedCopy: EnvAssistNotice | undefined;
  await queueNoticeWrite(notice, async () => {
    resolvedCopy = await writeResolved(notice, now, options);
  });
  return resolvedCopy;
}

async function writeResolved(
  notice: EnvAssistNotice,
  now: number,
  options?: { doneKey?: string; sentenceParams?: Record<string, string | number> },
): Promise<EnvAssistNotice | undefined> {
  const manager = getSessionManager();
  const messageId = `env-assist:${notice.id}`;
  const persisted = (await manager.getMessages(notice.sessionId)).find((m) => m.id === messageId);
  if (!persisted) return undefined;
  const current = persisted.metadata?.envAssist;
  if (!current || (current.class === 'offline' ? current.phase !== 'fixing' : current.phase !== 'needs_user' && current.phase !== 'unconfirmed')) return;
  const { action: _action, ...rest } = current;
  const doneKey = current.class === 'offline' ? 'env.offline.resolved'
    : current.class === 'login_expired' ? 'env.done.loginExpired' : `env.done.${current.target?.id ?? ''}`;
  const resolved: EnvAssistNotice = {
    ...rest,
    phase: 'resolved',
    doneKey: options?.doneKey ?? doneKey,
    ...(options?.sentenceParams ? { sentenceParams: { ...current.sentenceParams, ...options.sentenceParams } } : {}),
    updatedAt: now,
  };
  await manager.addMessageToSession(notice.sessionId, { ...persisted, metadata: { ...persisted.metadata, envAssist: resolved } });
  emitExternalAgentEvent(notice.sessionId, { type: 'env_assist_notice', data: resolved });
  return resolved;
}

/** Sign-in was cancelled or timed out: persist honest unconfirmed copy with Retry + secondary skip. */
export async function markLoginNoticeUnconfirmed(notice: EnvAssistNotice, now = Date.now()): Promise<EnvAssistNotice | undefined> {
  let updated: EnvAssistNotice | undefined;
  await queueNoticeWrite(notice, async () => {
    const manager = getSessionManager();
    const messageId = `env-assist:${notice.id}`;
    const persisted = (await manager.getMessages(notice.sessionId)).find((m) => m.id === messageId);
    const current = persisted?.metadata?.envAssist;
    if (!persisted || current?.class !== 'login_expired' || (current.phase !== 'needs_user' && current.phase !== 'unconfirmed')) return;
    const serverName = current.action?.payload && 'serverName' in current.action.payload
      ? current.action.payload.serverName
      : current.target?.id ?? '';
    const next: EnvAssistNotice = {
      ...current,
      phase: 'unconfirmed',
      sentenceKey: 'env.sentence.loginUnconfirmed',
      action: { kind: 'reauthorize', labelKey: 'env.retry.loginExpired', payload: { serverName } },
      updatedAt: now,
    };
    await manager.addMessageToSession(notice.sessionId, { ...persisted, metadata: { ...persisted.metadata, envAssist: next } });
    emitExternalAgentEvent(notice.sessionId, { type: 'env_assist_notice', data: next });
    updated = next;
  });
  return updated;
}

/** User chose to skip signing in for now: persist declined copy with no action button. */
export async function markLoginNoticeDeclined(notice: EnvAssistNotice, now = Date.now()): Promise<EnvAssistNotice | undefined> {
  let updated: EnvAssistNotice | undefined;
  await queueNoticeWrite(notice, async () => {
    const manager = getSessionManager();
    const messageId = `env-assist:${notice.id}`;
    const persisted = (await manager.getMessages(notice.sessionId)).find((m) => m.id === messageId);
    const current = persisted?.metadata?.envAssist;
    if (!persisted || current?.class !== 'login_expired' || current.phase !== 'unconfirmed') return;
    const { action: _action, ...rest } = current;
    const next: EnvAssistNotice = { ...rest, phase: 'declined', sentenceKey: 'env.sentence.loginSkipped', updatedAt: now };
    await manager.addMessageToSession(notice.sessionId, { ...persisted, metadata: { ...persisted.metadata, envAssist: next } });
    emitExternalAgentEvent(notice.sessionId, { type: 'env_assist_notice', data: next });
    updated = next;
  });
  return updated;
}

/** When a background probe sees login recovered externally, settle open login_expired cards for that target. */
export async function resolveOpenLoginNoticesForTarget(target: string, now = Date.now()): Promise<void> {
  const db = getDatabase().getDb?.();
  if (!db) return;
  const rows = db.prepare("SELECT id, session_id FROM messages WHERE id LIKE ?").all(`env-assist:%|login_expired|${target}`) as Array<{ id: string; session_id: string }>;
  const manager = getSessionManager();
  for (const row of rows) {
    const notice = (await manager.getMessages(row.session_id)).find((m) => m.id === row.id)?.metadata?.envAssist;
    // target equality guards against LIKE wildcards (_/%) inside a user-chosen server name.
    if (notice?.class === 'login_expired' && notice.target?.id === target && (notice.phase === 'needs_user' || notice.phase === 'unconfirmed')) {
      await resolveEnvAssistNotice(notice, now);
    }
  }
}
