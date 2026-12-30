import type { CalendarSettingResult, EnvAssistNotice, EnvAssistActResult } from '../../shared/contract/envAssist';
import { AUTOMATION_BUNDLE_IDS, ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS } from '../../shared/constants/envAssist';
import { getRunInterruptCause } from '../../shared/contract/durableRun';
import type { ModelProvider } from '../../shared/contract/model';
import { getProviderDisplayName } from '../../shared/constants';
import { EnvAssistSchemas } from '../../shared/ipc/schemas/envAssist';
import { ipcHost } from '../platform';
import { defineDomainRoutes, installDomainRoutes } from './domainRoutes/registry';
import { getDatabase } from '../services/core/databaseService';
import { getSessionManager } from '../services/infra/sessionManager';
import { getModelSessionState } from '../session/modelSessionState';
import { persistModelOverride } from '../session/modelOverridePersistence';
import { canOpenEnvSettings, openEnvSettings } from '../permissions/envAssist/settingsPane';

import { createCuaHelperGrantBridge, type CuaHelperGrantBridge } from '../permissions/envAssist/grants/cuaHelperGrantBridge';
import { createShellPermissionGuide, type PermissionGuide } from '../permissions/envAssist/grants/permissionGuide';
import { createDefaultGrantBridge, mintClickToken, requestGrant, requestHelperGrant } from '../permissions/envAssist/grants/requestGrant';
import { accessibilityProbe, automationProbe, calendarAccess, inputMonitoringProbe, screenRecordingProbe } from '../permissions/envAssist/probes/passiveProbes';
import { askCalendarOnce, enableCalendarReminder, recheckCalendarReminder, type CalendarSettingDeps, type PendingEnable } from '../permissions/envAssist/calendarSetting';
import { askCalendarFromClick, isCalendarNotice, settleCalendarGranted } from '../permissions/envAssist/calendarGrant';
import type { CalendarAccess } from '../permissions/envAssist/probes/passiveProbes';
import { readCuaHelperPermissionState, type CuaHelperPermissionState } from '../permissions/envAssist/cua/helperPermissionState';
import { isHelperEnvBlocker } from '../permissions/envAssist/EnvBlockedError';
import { cuaHelperProbe } from '../permissions/envAssist/probes/cuaHelperProbe';
import { createShellPassiveBridge } from '../permissions/envAssist/probes/shellPassiveBridge';
import type { ProbeResult, ReadOnlyProbe } from '../permissions/envAssist/probes/types';
import { resolveShellBridgeClientFromEnv } from '../permissions/envAssist/shellBridge/client';
import {
  markLoginNoticeDeclined,
  markLoginNoticeUnconfirmed,
  resolveEnvAssistNotice,
  resolveOpenLoginNoticesForTarget,
  updateNativePermissionNotice,
} from '../permissions/envAssist/toolNotice';
import {
  markSkippedLoginToolCall,
  probeLoginStatus,
  reauthorizeLoginTarget,
} from '../permissions/envAssist/loginRecovery';
import { isRuntimeNotice, libreOfficeResumeProbe, recheckRuntimeNotice, retryRuntimeInstall } from '../permissions/envAssist/runtimeNotice';
import { createLogger } from '../services/infra/logger';
import { applyPhotosPassiveAutomationStatus, getPhotosStateEpoch, photosConnector } from '../connectors/native/photos';
import { hasFreshNativeRefusal, isNativeAutomationTarget, nativePermissionPane, readNativeAutomation, readNativeAutomationReadiness, recordFreshNativeRefusal } from '../permissions/envAssist/nativeToolPermission';
import { armEnvResumeOnSessionReturn, clearEnvResumeWaiter, continueParkedEnvRun, isRunParkedOnCall, recheckOfflineRun, type EnvResumeProbeFactory } from '../runtime/envResumeWaiter';
import { probeOfflineNetwork } from '../permissions/envAssist/probes/offlineProbe';
import { getApplicationRunRegistry } from '../app/applicationRunRegistry';

const logger = createLogger('EnvAssistIpc');

async function findNotice(id: string): Promise<EnvAssistNotice | undefined> {
  const messageId = `env-assist:${id}`;
  const row = getDatabase().getDb()?.prepare('SELECT session_id FROM messages WHERE id = ?').get(messageId) as { session_id: string } | undefined;
  if (!row) return undefined;
  // SessionManager applies the signed-in user's session ownership fence.
  return (await getSessionManager().getMessages(row.session_id)).find((m) => m.id === messageId)?.metadata?.envAssist;
}

interface EnvAssistDependencies {
  passiveBridge?: Parameters<typeof accessibilityProbe>[0];
  grantBridge?: Parameters<typeof requestGrant>[2];
  /** cua helper identity (separate from the shell bridges above). */
  cuaHelperState?: () => Promise<CuaHelperPermissionState>;
  cuaHelperGrantBridge?: CuaHelperGrantBridge | null;
  /** Desktop shell drag panel; absent without a shell, where the plain Settings page opens instead. */
  guide?: PermissionGuide;
  now?: () => number;
  available: () => boolean;
  open: (pane: string) => Promise<boolean>;
  findNotice: (id: string) => Promise<EnvAssistNotice | undefined>;
  /** Persists + broadcasts the notice as resolved once a probe reads granted or a model switch is confirmed (default: resolveEnvAssistNotice). */
  resolve?: (
    notice: EnvAssistNotice,
    now?: number,
    options?: { doneKey?: string; sentenceParams?: Record<string, string | number> },
  ) => Promise<EnvAssistNotice | void | undefined>;
  /** Reads / writes the gated setting (default: configService). Only the host turns it on, after a granted probe. */
  calendarReminderSetting?: { read: () => boolean; write: (on: boolean) => Promise<void> };
  /** A probe read calendar full access: settle every calendar card in every session (default: settleCalendarGranted). */
  calendarGranted?: (entry: string) => Promise<void>;
  /** "Retry install" on a runtime card (default: retryRuntimeInstall). */
  runtimeRetry?: (notice: EnvAssistNotice) => Promise<EnvAssistNotice>;
  sleep?: CalendarSettingDeps['sleep'];
  /** S7 login_expired overrides for tests; defaults use MCP reauthorizeMcpServer / CLI connect + status probe. */
  reauthorize?: (serverName: string, requiredScope?: string) => Promise<{ success: boolean; error?: string }>;
  probeLogin?: (target: string) => Promise<'green' | 'red' | 'unavailable'>;
  markUnconfirmed?: (notice: EnvAssistNotice) => Promise<EnvAssistNotice | undefined>;
  markDeclined?: (notice: EnvAssistNotice) => Promise<EnvAssistNotice | undefined>;
  continueAfterSkip?: (notice: EnvAssistNotice) => Promise<void>;
}

async function defaultCalendarReminderSetting(): Promise<NonNullable<EnvAssistDependencies['calendarReminderSetting']>> {
  const { getConfigService } = await import('../services/core/configService');
  const config = getConfigService();
  return {
    read: () => config.getSettings().meeting?.calendarReminder === true,
    write: (on) => config.updateSettings({ meeting: { calendarReminder: on } }),
  };
}

/** One pending-enable flag per installed handler set (one per process in production). */
const calendarPending = new WeakMap<EnvAssistDependencies, PendingEnable>();
function pendingFor(deps: EnvAssistDependencies): PendingEnable {
  let state = calendarPending.get(deps);
  if (!state) calendarPending.set(deps, state = { pending: false });
  return state;
}

async function calendarSettingDeps(deps: EnvAssistDependencies): Promise<CalendarSettingDeps> {
  const setting = deps.calendarReminderSetting ?? await defaultCalendarReminderSetting();
  return {
    access: () => calendarAccess(deps.passiveBridge ?? null),
    // The IPC call is the user's click on the switch: one token, one dialog request.
    prompt: () => requestGrant(mintClickToken('setting:meetingCalendarReminder', deps.now), { pane: 'calendars' }, deps.grantBridge ?? null, deps.now)
      .catch(() => 'not_available' as const),
    open: deps.open,
    available: deps.available,
    readSetting: setting.read,
    writeSetting: setting.write,
    sleep: deps.sleep,
    now: deps.now,
    granted: () => (deps.calendarGranted ?? settleCalendarGranted)('meeting_reminder_setting'),
  };
}

/** The one calendar truth as a card outcome: anything short of full access reads as not granted. */
function calendarOutcome(access: CalendarAccess): ProbeResult {
  if (access === 'granted' || access === 'undecided') return { status: access };
  return access === 'unavailable' ? { status: 'unavailable', reason: 'calendar_probe_unavailable' } : { status: 'denied' };
}

const automationBundleId = (targetId: string | undefined): string | undefined =>
  isNativeAutomationTarget(targetId) ? AUTOMATION_BUNDLE_IDS[targetId] : undefined;

function resolveGrantProbe(
  pane: string,
  bridge: EnvAssistDependencies['passiveBridge'],
  targetBundleId: string | undefined,
): ReadOnlyProbe | null {
  const passive = bridge ?? null;
  switch (pane) {
    case 'accessibility': return accessibilityProbe(passive);
    case 'screenCapture': return screenRecordingProbe(passive);
    case 'inputMonitoring': return inputMonitoringProbe(passive);
    case 'automation': return targetBundleId ? automationProbe(passive, targetBundleId) : null;
    default: return null;
  }
}

/** The bridge gave up waiting on a system dialog; the dialog itself stays up for the user. */
const bridgeWaitTimedOut = (error: unknown): boolean => (error as { bridgeFailure?: unknown } | null)?.bridgeFailure === 'timeout';

function cachedPhotosProbeOutcome(): ProbeResult {
  const cached = photosConnector.getCachedStatus?.();
  if (cached?.connected && cached.readiness === 'ready') return { status: 'granted' };
  if (cached?.readiness === 'failed' && cached.errorCode === 'not_authorized') return { status: 'denied' };
  return { status: 'undecided' };
}

async function readAndSyncPhotosAutomation(
  bridge: EnvAssistDependencies['passiveBridge'],
  options?: { promoteUnchecked?: boolean },
): Promise<{ outcome: ProbeResult; applied: boolean; syncedEpoch: number }> {
  const startEpoch = getPhotosStateEpoch();
  const outcome = await readNativeAutomationReadiness(bridge ?? null, 'photos');
  const applied = applyPhotosPassiveAutomationStatus(outcome.status, {
    promoteUnchecked: options?.promoteUnchecked === true && outcome.status === 'granted',
    expectedEpoch: startEpoch,
  });
  if (!applied) {
    return { outcome: cachedPhotosProbeOutcome(), applied: false, syncedEpoch: getPhotosStateEpoch() };
  }
  return { outcome, applied: true, syncedEpoch: getPhotosStateEpoch() };
}

/** Passive (never-prompting) probe for the permission a notice is waiting on. */
function noticeProbe(deps: EnvAssistDependencies, notice: EnvAssistNotice, pane: string): ReadOnlyProbe | null {
  if (isHelperNotice(notice)) {
    return pane === 'accessibility' || pane === 'screenCapture' ? cuaHelperProbe(deps.cuaHelperState ?? readCuaHelperPermissionState, pane) : null;
  }
  const targetId = notice.target?.id;
  if (pane === 'automation' && isNativeAutomationTarget(targetId)) {
    if (targetId === 'photos') {
      return async () => (await readAndSyncPhotosAutomation(deps.passiveBridge, { promoteUnchecked: true })).outcome;
    }
    return () => readNativeAutomationReadiness(deps.passiveBridge ?? null, targetId);
  }
  return resolveGrantProbe(pane, deps.passiveBridge, automationBundleId(targetId));
}

/** Each helper permission has its own Settings pane. */
const helperPane = (target?: string) => target === 'helperScreen' ? 'screenCapture' as const : 'accessibility' as const;
const isHelperNotice = (notice: EnvAssistNotice): boolean => notice.target?.id.startsWith('helper') === true;

/** Settings with the drag panel when the shell offers it, plain Settings otherwise. */
async function openPane(deps: EnvAssistDependencies, notice: EnvAssistNotice, pane: string): Promise<boolean> {
  if (await deps.guide?.show(pane, isHelperNotice(notice) ? 'helper' : 'neo')) return true;
  return deps.open(pane);
}

function continueAfterSkip(deps: EnvAssistDependencies, notice: EnvAssistNotice): void {
  const resume = deps.continueAfterSkip ?? (async (current: EnvAssistNotice) => {
    const registry = getApplicationRunRegistry();
    const { sessionId, runId, parkedToolCallId: toolCallId } = current;
    if (!toolCallId || !await isRunParkedOnCall(registry, { sessionId, runId, toolCallId })) {
      logger.info('Env-assist skip: the run does not wait on this step', { noticeId: current.id });
      return;
    }
    // The registered continue route also delivers messages the user queued while the run went on.
    await continueParkedEnvRun({ sessionId, runId });
  });
  void resume(notice).catch((error: unknown) => {
    logger.warn('Env-assist skip continuation failed', { noticeId: notice.id, error: error instanceof Error ? error.message : String(error) });
  });
}

async function reconcileStalePhotosNotice<T extends EnvAssistActResult>(
  deps: EnvAssistDependencies,
  notice: EnvAssistNotice,
  result: T,
): Promise<T> {
  const latestNotice = await deps.findNotice(notice.id).catch(() => undefined) ?? notice;
  const authoritative = cachedPhotosProbeOutcome();
  const base: T = { ...result, outcome: authoritative };
  if (latestNotice.phase === 'resolved') {
    return { ...base, notice: latestNotice };
  }
  if (authoritative.status === 'granted') {
    return settle(deps, latestNotice, base, { photosEpoch: getPhotosStateEpoch(), reconciled: true });
  }
  if (authoritative.status === 'denied' && nativePermissionPane(latestNotice) && latestNotice.target) {
    try {
      const updated = await updateNativePermissionNotice(latestNotice, { denied: true, skipped: false }, deps.now?.());
      return { ...base, notice: updated ?? latestNotice };
    } catch (error) {
      logger.warn('Env-assist stale Photos notice sync failed', {
        noticeId: latestNotice.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return { ...base, notice: latestNotice };
    }
  }
  return { ...base, notice: latestNotice };
}

async function settle<T extends EnvAssistActResult>(
  deps: EnvAssistDependencies, notice: EnvAssistNotice, result: T,
  options?: { fresh?: boolean; calendarAccess?: CalendarAccess; photosEpoch?: number; reconciled?: boolean },
): Promise<T> {
  if (notice.class === 'perm_automation' && notice.target?.id === 'photos'
    && options?.photosEpoch !== undefined && getPhotosStateEpoch() !== options.photosEpoch) {
    if (options.reconciled) {
      const latestNotice = await deps.findNotice(notice.id).catch(() => undefined) ?? notice;
      return { ...result, outcome: cachedPhotosProbeOutcome(), notice: latestNotice };
    }
    return reconcileStalePhotosNotice(deps, notice, result);
  }
  if (result.outcome?.status === 'denied' && nativePermissionPane(notice) && notice.target) {
    const access = options?.calendarAccess;
    if (access === 'restricted') return result;
    const skip = options?.fresh === true && Boolean(notice.parkedToolCallId)
      && !hasFreshNativeRefusal(notice.runId, notice.target.id);
    if (skip) recordFreshNativeRefusal(notice.runId, notice.target.id);
    try {
      const updated = await updateNativePermissionNotice(notice, { denied: access !== 'write_only', skipped: skip }, deps.now?.());
      return updated ? { ...result, notice: updated } : result;
    } catch (error) {
      logger.warn('Env-assist permission notice update failed', { noticeId: notice.id, error: error instanceof Error ? error.message : String(error) });
      return result;
    } finally {
      if (skip) continueAfterSkip(deps, notice);
    }
  }
  if (result.outcome?.status !== 'granted') return result;
  if (notice.class === 'perm_automation' && notice.target?.id === 'photos') {
    if (options?.photosEpoch !== undefined && getPhotosStateEpoch() !== options.photosEpoch) {
      if (options.reconciled) {
        const latestNotice = await deps.findNotice(notice.id).catch(() => undefined) ?? notice;
        return { ...result, outcome: cachedPhotosProbeOutcome(), notice: latestNotice };
      }
      return reconcileStalePhotosNotice(deps, notice, result);
    }
    const accepted = applyPhotosPassiveAutomationStatus('granted', {
      promoteUnchecked: true,
      expectedEpoch: options?.photosEpoch,
    });
    if (!accepted) {
      if (options?.reconciled) {
        const latestNotice = await deps.findNotice(notice.id).catch(() => undefined) ?? notice;
        return { ...result, outcome: cachedPhotosProbeOutcome(), notice: latestNotice };
      }
      return reconcileStalePhotosNotice(deps, notice, result);
    }
  }
  if (isHelperNotice(notice)) void deps.guide?.hide(helperPane(notice.target?.id));
  // The grant itself already happened; a failed write-back must not turn the click into an error.
  try { await (deps.resolve ?? resolveEnvAssistNotice)(notice); } catch (error) {
    logger.warn('Env-assist notice resolve failed', { noticeId: notice.id, error: error instanceof Error ? error.message : String(error) });
  }
  // Wake the run this card parked (no-op when nothing is parked or a waiter is already polling; never throws).
  armEnvResumeOnSessionReturn(notice.sessionId, getApplicationRunRegistry(), 'env_assist_granted');
  // One calendar permission: the same grant also closes calendar cards in every other session and wakes their runs.
  if (isCalendarNotice(notice)) await (deps.calendarGranted ?? settleCalendarGranted)('env_assist_granted');
  return withResolvedNotice(deps, notice.id, result);
}

/**
 * Hand the card its persisted resolved copy. 11-15 real run: a grant made from the settings page resolved the card in
 * the database, but the chat view wasn't listening for the broadcast, so the card kept its button until a reload.
 */
async function withResolvedNotice<T extends EnvAssistActResult>(deps: EnvAssistDependencies, id: string, result: T): Promise<T> {
  const stored = await deps.findNotice(id).catch(() => undefined);
  return stored?.phase === 'resolved' ? { ...result, notice: stored } : result;
}

const confirmingModelSwitches = new Set<string>();

type EnvAssistActRoute = 'helper' | 'calendar' | 'grant' | 'open_settings' | 'reauthorize' | 'model_switch' | 'runtime' | 'rejected_input';

interface EnvAssistActAnswer {
  result: EnvAssistActResult;
  route: EnvAssistActRoute;
  noticeClass: EnvAssistNotice['class'] | null;
}

function actLogFields(payload: unknown): { noticeId: string | null; actionKind: string | null; pane: string | null } {
  const request = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  const nested = request?.payload && typeof request.payload === 'object' ? request.payload as Record<string, unknown> : null;
  const stringOrNull = (value: unknown): string | null => typeof value === 'string' ? value : null;
  return { noticeId: stringOrNull(request?.noticeId), actionKind: stringOrNull(request?.actionKind), pane: stringOrNull(nested?.pane) };
}

const defaults: EnvAssistDependencies = { available: canOpenEnvSettings, open: openEnvSettings, findNotice, runtimeRetry: retryRuntimeInstall };
/** A cua-helper card can be reused across runs, with one grant attempt per run. */
const consumedHelperAttempts = new Set<string>();
const routes = defineDomainRoutes(EnvAssistSchemas.REQUEST, {
  getAvailability: (deps: EnvAssistDependencies) => ({ available: deps.available() }),
  /** Card mount / window focus: a passive re-read, so a grant made in System Settings also closes the card. */
  recheck: async (deps: EnvAssistDependencies, payload: unknown): Promise<EnvAssistActResult> => {
    const parsed = EnvAssistSchemas.recheck.safeParse(payload);
    if (!parsed.success) return { status: 'rejected' };
    const notice = await deps.findNotice(parsed.data.noticeId);
    // A runtime card asks for its current copy (no pane). The one exception is a card saying the download servers were
    // unreachable: its mount / focus / back-online asks the host to probe them (read-only) and retry once one answers.
    if (notice && isRuntimeNotice(notice)) return { status: 'checked', notice: await recheckRuntimeNotice(notice) };
    // Already resolved elsewhere (another card, the reminder switch, System Settings): give the card its done copy.
    if (notice?.phase === 'resolved') return { status: 'checked', outcome: { status: 'granted' }, notice };
    if (notice?.class === 'login_expired' && (notice.phase === 'needs_user' || notice.phase === 'unconfirmed') && notice.target?.id) {
      const status = await (deps.probeLogin ?? probeLoginStatus)(notice.target.id);
      if (status === 'green') return settle(deps, notice, { status: 'checked', outcome: { status: 'granted' } });
      return { status: 'checked', outcome: status === 'unavailable' ? { status: 'unavailable', reason: 'login_probe_unavailable' } : { status: 'denied' } };
    }
    const actionPayload = notice?.action?.payload;
    if (notice?.phase !== 'needs_user' || !actionPayload || !('pane' in actionPayload)) return { status: 'rejected' };
    if (isCalendarNotice(notice)) {
      const access = await calendarAccess(deps.passiveBridge ?? null);
      return settle(deps, notice, { status: 'checked', outcome: calendarOutcome(access) }, { calendarAccess: access });
    }
    if (actionPayload.pane === 'automation' && notice.target?.id === 'photos') {
      const synced = await readAndSyncPhotosAutomation(deps.passiveBridge, { promoteUnchecked: true });
      if (!synced.applied) return reconcileStalePhotosNotice(deps, notice, { status: 'checked', outcome: synced.outcome });
      return settle(deps, notice, { status: 'checked', outcome: synced.outcome }, { photosEpoch: synced.syncedEpoch });
    }
    const probe = noticeProbe(deps, notice, actionPayload.pane);
    if (!probe) return { status: 'rejected' };
    return settle(deps, notice, { status: 'checked', outcome: await probe() });
  },
  recheckOffline: async (deps: EnvAssistDependencies, payload: unknown): Promise<EnvAssistActResult> => {
    const parsed = EnvAssistSchemas.recheck.safeParse(payload);
    if (!parsed.success) return { status: 'rejected' };
    const notice = await deps.findNotice(parsed.data.noticeId);
    if (notice?.class !== 'offline') return { status: 'rejected' };
    if (notice.phase === 'resolved') return { status: 'checked', notice };
    if (!await recheckOfflineRun(notice.sessionId, notice.runId, getApplicationRunRegistry())) return { status: 'checked' };
    return withResolvedNotice(deps, notice.id, { status: 'checked' });
  },
  /** Settings switch off→on (the click): passive check → one-shot dialog → poll; the host writes the setting only when granted. */
  enableSettingGrant: async (deps: EnvAssistDependencies, payload: unknown): Promise<CalendarSettingResult> => {
    if (!EnvAssistSchemas.settingGrant.safeParse(payload).success) return { on: false, reason: 'unavailable' };
    return enableCalendarReminder(await calendarSettingDeps(deps), pendingFor(deps));
  },
  /** Settings page mount / window focus: passive only, never prompts. */
  recheckSettingGrant: async (deps: EnvAssistDependencies, payload: unknown): Promise<CalendarSettingResult> => {
    if (!EnvAssistSchemas.settingGrant.safeParse(payload).success) return { on: false, reason: 'unavailable' };
    return recheckCalendarReminder(await calendarSettingDeps(deps), pendingFor(deps));
  },
  act: async (deps: EnvAssistDependencies, payload: unknown): Promise<EnvAssistActResult> => {
    const fields = actLogFields(payload);
    const run = async (): Promise<EnvAssistActAnswer> => {
      const parsed = EnvAssistSchemas.act.safeParse(payload);
      if (!parsed.success) return { result: { status: 'rejected' }, route: 'rejected_input', noticeClass: null };
      const request = parsed.data;
      const notice = await deps.findNotice(request.noticeId);
      const action = notice?.action;
      const answer = (result: EnvAssistActResult, route: EnvAssistActRoute): EnvAssistActAnswer => ({
        result, route, noticeClass: notice?.class ?? null,
      });
      const rejectedInput = (): EnvAssistActAnswer => answer({ status: 'rejected' }, 'rejected_input');
      if (request.actionKind === 'reauthorize') {
        if (notice?.class !== 'login_expired'
          || (notice.phase !== 'needs_user' && notice.phase !== 'unconfirmed')
          || action?.kind !== 'reauthorize'
          || !action.payload || !('serverName' in action.payload)
          || action.payload.serverName !== request.payload.serverName
          || action.payload.requiredScope !== request.payload.requiredScope) {
          return rejectedInput();
        }
        const res = await (deps.reauthorize ?? reauthorizeLoginTarget)(request.payload.serverName, request.payload.requiredScope);
        if (res.success) {
          return answer(await settle(deps, notice, { status: 'checked', outcome: { status: 'granted' } }), 'reauthorize');
        }
        clearEnvResumeWaiter(notice.runId);
        const unconfirmed = await (deps.markUnconfirmed ?? markLoginNoticeUnconfirmed)(notice);
        return answer({ status: 'checked', outcome: { status: 'denied' }, ...(unconfirmed ? { notice: unconfirmed } : {}) }, 'reauthorize');
      }
      if (request.actionKind === 'skip_step') {
        if (notice?.class !== 'login_expired' || notice.phase !== 'unconfirmed') return rejectedInput();
        if (request.payload?.serverName && request.payload.serverName !== notice.target?.id) return rejectedInput();
        clearEnvResumeWaiter(notice.runId);
        const declined = await (deps.markDeclined ?? markLoginNoticeDeclined)(notice);
        if (notice.parkedToolCallId) {
          markSkippedLoginToolCall(notice.runId, notice.parkedToolCallId);
          continueAfterSkip(deps, notice);
        }
        return answer({ status: 'checked', outcome: { status: 'denied' }, ...(declined ? { notice: declined } : {}) }, 'reauthorize');
      }
      if (request.actionKind === 'recheck') {
        // "Retry install" on a runtime card. Only that card, while it is the one asking, gets a new attempt.
        if (notice?.phase !== 'needs_user' || !isRuntimeNotice(notice) || action?.kind !== 'recheck') return rejectedInput();
        const next = await (deps.runtimeRetry ?? retryRuntimeInstall)(notice);
        // Re-arm the env-resume waiter (it stopped when the earlier attempt failed/stalled) so the parked run resumes once ready.
        armEnvResumeOnSessionReturn(notice.sessionId, getApplicationRunRegistry(), 'env_assist_runtime_retry');
        return answer({ status: 'checked', notice: next }, 'runtime');
      }
      if (notice?.phase !== 'needs_user' || action?.kind !== request.actionKind || !action?.payload) {
        return rejectedInput();
      }
      if (request.actionKind === 'open_app_settings') {
        if (!('route' in action.payload) || action.payload.route !== request.payload.route) {
          return answer({ status: 'rejected' }, 'open_settings');
        }
        if (notice.class !== 'quota_exhausted' && notice.class !== 'model_capability') return answer({ status: 'opened' }, 'open_settings');
        const resolved = await (deps.resolve ?? resolveEnvAssistNotice)(notice, deps.now?.(), {
          doneKey: 'env.done.modelSettingsOpened',
        });
        return answer(resolved ? { status: 'opened', notice: resolved } : { status: 'opened' }, 'open_settings');
      }
      if (request.actionKind === 'confirm_model_switch') {
        if (!('provider' in action.payload) || !('model' in action.payload)
          || action.payload.provider !== request.payload.provider
          || action.payload.model !== request.payload.model) {
          return answer({ status: 'rejected' }, 'model_switch');
        }
        const registry = getApplicationRunRegistry();
        const parked = registry.getDurableEnvelope(notice.runId);
        if (parked?.status !== 'waiting' || parked.sessionId !== notice.sessionId
          || getRunInterruptCause(parked) !== 'env_blocked'
          || (notice.class !== 'quota_exhausted' && notice.class !== 'model_capability')
          || parked.envBlocked?.class !== notice.class || parked.envBlocked.target !== notice.target?.id
          || confirmingModelSwitches.has(notice.sessionId)) {
          return answer({ status: 'rejected' }, 'model_switch');
        }
        confirmingModelSwitches.add(notice.sessionId);
        try {
          const provider = action.payload.provider as ModelProvider;
          const override = { provider, model: action.payload.model, adaptive: false };
          getModelSessionState().setOverride(notice.sessionId, override);
          await persistModelOverride(notice.sessionId, override);
          const now = deps.now ? deps.now() : Date.now();
          let resolved: EnvAssistNotice | void = undefined;
          try {
            resolved = await (deps.resolve ?? resolveEnvAssistNotice)(notice, now, {
              doneKey: 'env.done.modelSwitch',
              sentenceParams: { to: getProviderDisplayName(provider) ?? provider },
            });
          } catch (error) {
            logger.warn('Env-assist model switch notice resolve failed', { noticeId: notice.id, error });
          }
          void continueParkedEnvRun({ sessionId: notice.sessionId, runId: notice.runId }).catch((error: unknown) => {
            logger.warn('Model-switch continuation failed; run remains manually continuable', { noticeId: notice.id, runId: notice.runId, error });
          });
          if (resolved?.phase === 'resolved') return answer({ status: 'checked', notice: resolved }, 'model_switch');
          return answer(await withResolvedNotice(deps, notice.id, { status: 'checked' }), 'model_switch');
        } finally {
          confirmingModelSwitches.delete(notice.sessionId);
        }
      }
      if (!('pane' in action.payload) || action.payload.pane !== request.payload.pane) {
        return rejectedInput();
      }
      if (request.actionKind === 'request_grant' && isHelperNotice(notice)) {
        const pane = request.payload.pane;
        if (pane !== 'accessibility' && pane !== 'screenCapture') return answer({ status: 'rejected' }, 'helper');
        const attempt = JSON.stringify([notice.id, notice.runId]);
        if (consumedHelperAttempts.has(attempt)) return answer({ status: 'rejected' }, 'helper');
        consumedHelperAttempts.add(attempt);
        const grant = await requestHelperGrant(mintClickToken(notice.id, deps.now), deps.cuaHelperGrantBridge ?? null, deps.now);
        const outcome = await cuaHelperProbe(deps.cuaHelperState ?? readCuaHelperPermissionState, pane)();
        if (grant === 'not_available') consumedHelperAttempts.delete(attempt);
        // Still denied after the one helper action: fall back to the settings pane.
        if (outcome.status !== 'granted' && deps.available()) {
          return answer({ status: await openPane(deps, notice, pane) ? 'opened' : 'not_available', outcome }, 'helper');
        }
        if (grant === 'already_running' && outcome.status !== 'granted') {
          return answer({ status: 'not_available', outcome }, 'helper');
        }
        const status = grant === 'requested' || grant === 'already_running' ? 'checked' : grant;
        return answer(await settle(deps, notice, { status, outcome }), 'helper');
      }
      if (request.actionKind === 'request_grant' && isCalendarNotice(notice)) {
        // Same exit as the reminder switch and the connector page: one click token, one dialog, then poll for the answer.
        const asked = await askCalendarFromClick({
          access: () => calendarAccess(deps.passiveBridge ?? null),
          prompt: () => requestGrant(mintClickToken(notice.id, deps.now), { pane: 'calendars' }, deps.grantBridge ?? null, deps.now)
            .catch(() => 'not_available' as const),
          open: deps.open, available: deps.available, sleep: deps.sleep, now: deps.now,
        });
        return answer(await settle(deps, notice, { status: asked.opened ? 'opened' : 'checked', outcome: calendarOutcome(asked.access) },
          { calendarAccess: asked.access, fresh: asked.prompted && asked.access === 'denied' }), 'calendar');
      }
      if (request.actionKind === 'request_grant') {
        // No grant API exists for files: Settings is the only route.
        if (request.payload.pane === 'filesAndFolders') return answer({ status: 'rejected' }, 'grant');
        const targetBundleId = automationBundleId(notice.target?.id);
        const probe = noticeProbe(deps, notice, request.payload.pane);
        if (!probe) return answer({ status: 'rejected' }, 'grant');
        // Only "undecided" can show the system dialog. Refused (-1743) never prompts again and a target that isn't running (-600)
        // can't be asked, so both go straight to Settings instead of a click that does nothing (ADR-090 §3 row 1).
        // ponytail: not_running opens Settings rather than launching the target first; launch-then-ask when S4 owns Apple events.
        const target = notice.target?.id;
        let before: ProbeResult | undefined;
        let beforePhotosEpoch: number | undefined;
        if (request.payload.pane === 'automation') {
          if (target === 'photos') {
            const synced = await readAndSyncPhotosAutomation(deps.passiveBridge, { promoteUnchecked: true });
            if (!synced.applied) {
              return answer(await reconcileStalePhotosNotice(deps, notice, { status: 'checked', outcome: synced.outcome }), 'grant');
            }
            before = synced.outcome;
            beforePhotosEpoch = synced.syncedEpoch;
            if (before.status === 'granted') {
              return answer(await settle(deps, notice, { status: 'checked', outcome: before }, { photosEpoch: beforePhotosEpoch }), 'grant');
            }
          } else {
            before = await (isNativeAutomationTarget(target) ? readNativeAutomation(deps.passiveBridge ?? null, target) : probe());
          }
        }
        if (target === 'reminders' && before?.status === 'granted') {
          return answer(await settle(deps, notice, { status: 'checked', outcome: await probe() }), 'grant');
        }
        if (before?.status === 'denied' || before?.status === 'not_running') {
          const opened = deps.available() && await deps.open('automation');
          return answer(await settle(deps, notice, { status: opened ? 'opened' : 'not_available', outcome: before }, { photosEpoch: beforePhotosEpoch }), 'grant');
        }
        const token = mintClickToken(notice.id, deps.now);
        let grant: Awaited<ReturnType<typeof requestGrant>>;
        try {
          grant = await requestGrant(token, { pane: request.payload.pane, targetBundleId }, deps.grantBridge ?? null, deps.now);
        } catch (error) {
          // The call waits with the system dialog this click raised. A user who needs longer than the bridge waits
          // leaves that dialog open with the answer only not in yet: that is still a requested dialog, not a failed click.
          if (!bridgeWaitTimedOut(error)) throw error;
          grant = 'requested';
        }
        if (request.payload.pane === 'automation' && target === 'photos') {
          const afterSynced = await readAndSyncPhotosAutomation(deps.passiveBridge, { promoteUnchecked: true });
          const status = grant === 'requested' ? 'checked' : grant;
          if (!afterSynced.applied) {
            return answer(await reconcileStalePhotosNotice(deps, notice, { status, outcome: afterSynced.outcome }), 'grant');
          }
          const settled = await settle(deps, notice, { status, outcome: afterSynced.outcome },
            { fresh: before?.status === 'undecided' && grant === 'requested', photosEpoch: afterSynced.syncedEpoch });
          if (grant === 'requested' && settled.outcome?.status !== 'granted' && settled.outcome?.status !== 'denied') {
            clearEnvResumeWaiter(notice.runId);
            armEnvResumeOnSessionReturn(notice.sessionId, getApplicationRunRegistry(), 'env_assist_grant_requested', undefined, { tolerateUnavailableProbe: true });
          }
          return answer(settled, 'grant');
        }
        const settled = await settle(deps, notice, { status: grant === 'requested' ? 'checked' : grant, outcome: await probe() },
          { fresh: before?.status === 'undecided' && grant === 'requested' });
        // No answer yet: the dialog is still up, and the shell answers nothing else while it is. Wait for the answer
        // from this click on, also when the window that started at parking has ended by now.
        if (grant === 'requested' && settled.outcome?.status !== 'granted' && settled.outcome?.status !== 'denied') {
          clearEnvResumeWaiter(notice.runId);
          armEnvResumeOnSessionReturn(notice.sessionId, getApplicationRunRegistry(), 'env_assist_grant_requested', undefined, { tolerateUnavailableProbe: true });
        }
        return answer(settled, 'grant');
      }
      if (!deps.available()) return answer({ status: 'not_available' }, 'open_settings');
      const pane = nativePermissionPane(notice);
      return answer({ status: await (pane ? deps.open(pane) : openPane(deps, notice, request.payload.pane)) ? 'opened' : 'not_available' }, 'open_settings');
    };
    const settled = await run();
    logger.info('Env-assist act settled', {
      noticeId: fields.noticeId,
      actionKind: fields.actionKind,
      pane: fields.pane,
      noticeClass: settled.noticeClass,
      status: settled.result.status,
      outcome: settled.result.outcome?.status ?? null,
      route: settled.route,
    });
    return settled.result;
  },
});

function buildDefaultDependencies(calendarTimeoutMs?: number): EnvAssistDependencies {
  const client = resolveShellBridgeClientFromEnv();
  if (!client) {
    return { ...defaults, passiveBridge: null, grantBridge: null, cuaHelperGrantBridge: createCuaHelperGrantBridge() };
  }
  return {
    ...defaults,
    cuaHelperGrantBridge: createCuaHelperGrantBridge(),
    passiveBridge: createShellPassiveBridge(client, calendarTimeoutMs),
    grantBridge: createDefaultGrantBridge(client),
    guide: createShellPermissionGuide(client),
  };
}

/**
 * Connector page「修复权限」on the calendar (the user's click, via connector IPC): the same calendar exit as the card
 * and the reminder switch — one click token, one dialog, poll; refused opens Privacy → Calendars; granted settles every card.
 */
export async function grantCalendarFromConnectorClick(): Promise<CalendarAccess> {
  const deps = buildDefaultDependencies(ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS);
  const access = () => calendarAccess(deps.passiveBridge ?? null);
  let promptFailed = false;
  const asked = await askCalendarFromClick({
    access,
    prompt: async () => {
      const result = await requestGrant(mintClickToken('connector:calendar'), { pane: 'calendars' }, deps.grantBridge ?? null)
        .catch(() => 'not_available' as const);
      promptFailed = result !== 'requested';
      return result;
    },
    open: deps.open, available: deps.available,
  });
  if (asked.access === 'granted') await settleCalendarGranted('connector_repair');
  // A responsive shell may fail to raise the dialog. Confirm access rather than reporting desktop-only.
  return promptFailed ? access() : asked.access;
}

/**
 * ADR-090 修订（N-ENV-ASSIST-FOREGROUND-DIRECT-PROMPT）：用户本人在前台发起的这一轮里，日历工具碰到「未决定」——
 * 用户就在跟前、请求是他自己的，直接弹一次系统框并等答复，不先出卡。凭证仍只在本文件签发；
 * 只有「未决定」才弹（已拒绝/只写/受限不弹，调用方照旧出卡）。调用方负责只在前台、非无人值守、非子代理时调用。
 */
export async function grantCalendarForForegroundRequest(toolCallId: string, signal?: AbortSignal): Promise<{ access: CalendarAccess | 'aborted'; prompted: boolean }> {
  const deps = buildDefaultDependencies();
  const asked = await askCalendarOnce({
    access: () => calendarAccess(deps.passiveBridge ?? null),
    prompt: () => requestGrant(mintClickToken(`foreground:${toolCallId}`), { pane: 'calendars' }, deps.grantBridge ?? null)
      .catch(() => 'not_available' as const),
  }, undefined, signal);
  if (asked?.aborted) {
    logger.info('Calendar foreground request: stopped while waiting', { prompted: asked.prompted });
    void asked.completion?.then(async (answer) => {
      if (answer?.access === 'granted') await settleCalendarGranted('foreground_request');
    }).catch((error: unknown) => {
      logger.warn('Calendar foreground request: completion failed', { error: error instanceof Error ? error.message : String(error) });
    });
    return { access: 'aborted', prompted: asked.prompted };
  }
  const access = asked?.access ?? 'unavailable';
  logger.info('Calendar foreground request: direct dialog', { prompted: asked?.prompted === true, access });
  if (access === 'granted') await settleCalendarGranted('foreground_request');
  return { access, prompted: asked?.prompted === true };
}

/** Opener injection is also used by hosts without a desktop; it never grants permission. */
export function registerEnvAssistHandlers(deps: EnvAssistDependencies = defaults): void {
  const resolved = deps === defaults ? buildDefaultDependencies() : deps;
  installDomainRoutes(ipcHost, routes, resolved);
}
registerEnvAssistHandlers.routes = routes;

/**
 * S3 resume probe for a parked run: the same passive (never-prompting) check the card uses.
 * Distinguishable degrade reasons are logged; 'unavailable' stops the waiter (manual Continue still works).
 */
export const envResumeProbeFactory: EnvResumeProbeFactory = (block, scope) => {
  if (block.class === 'offline') return async () => await probeOfflineNetwork(block) ? 'green' : 'red';
  if (block.class === 'login_expired') {
    return async () => {
      const status = await probeLoginStatus(block.target);
      if (status === 'green') {
        await resolveOpenLoginNoticesForTarget(block.target).catch((error: unknown) => {
          logger.warn('Failed to settle login_expired notice after probe turned green', {
            target: block.target,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
      return status;
    };
  }
  // A runtime Neo installs itself resumes on the install state (passive, in-process).
  if (block.class === 'runtime_missing' && block.target === 'libreoffice') return libreOfficeResumeProbe(scope);
  // Computer-control helper permissions resume on the helper's own passive state (never prompts, never connects).
  if (isHelperEnvBlocker(block)) {
    const pane = helperPane(block.target);
    const probe = cuaHelperProbe(readCuaHelperPermissionState, pane);
    const client = resolveShellBridgeClientFromEnv();
    return async () => {
      const { status } = await probe();
      // The run continues without the card being touched again, so the drag panel is closed here too.
      if (status === 'granted' && client) void createShellPermissionGuide(client).hide(pane);
      return status === 'granted' ? 'green' : status === 'unavailable' ? 'unavailable' : 'red';
    };
  }
  // Calendar runs (perm_calendars, and perm_automation runs parked before the switch) resume on the EventKit truth.
  if (block.target === 'calendar' && (block.class === 'perm_calendars' || block.class === 'perm_automation')) {
    const client = resolveShellBridgeClientFromEnv();
    const passive = client ? createShellPassiveBridge(client) : null;
    return async () => {
      const access = await calendarAccess(passive);
      return access === 'granted' ? 'green' : access === 'unavailable' ? 'unavailable' : 'red';
    };
  }
  const target = block.target;
  if (block.class === 'perm_automation' && isNativeAutomationTarget(target)) {
    const client = resolveShellBridgeClientFromEnv(); // logs env_assist_bridge:no_shell itself
    const passive = client ? createShellPassiveBridge(client) : null;
    let awaiting = block.permissionCode === 'awaiting_permission';
    return async () => {
      const startEpoch = target === 'photos' ? getPhotosStateEpoch() : undefined;
      const outcome = await readNativeAutomationReadiness(passive, target);
      const { status } = outcome;
      if (target === 'photos') {
        const applied = applyPhotosPassiveAutomationStatus(status, {
          promoteUnchecked: status === 'granted',
          expectedEpoch: startEpoch,
        });
        if (!applied) {
          const cached = photosConnector.getCachedStatus?.();
          if (cached?.connected && cached.readiness === 'ready') {
            return scope ? { status: 'green', settleAutomationNotice: true } : 'green';
          }
          return 'red';
        }
      }
      if (status === 'unavailable' && outcome.reason === 'reminders_data_blocked') return 'red';
      if (status === 'granted') return scope ? { status: 'green', settleAutomationNotice: true } : 'green';
      if (status === 'denied' && awaiting && scope) return 'declined';
      if (status === 'undecided') awaiting = true;
      // The open system dialog can keep the bridge busy until the user answers.
      return status === 'unavailable' && !awaiting ? 'unavailable' : 'red';
    };
  }
  logger.warn('Env resume probe unavailable', { reason: 'unsupported_target', class: block.class, target });
  return async () => 'unavailable';
};

// Only reached from the explicit Allow button. Passive discovery never opens a guide.
export async function showExcelDemoAccessibilityGuide(): Promise<boolean> {
  const client = resolveShellBridgeClientFromEnv();
  if (!client) return false;
  return createShellPermissionGuide(client).show('accessibility', 'neo');
}
