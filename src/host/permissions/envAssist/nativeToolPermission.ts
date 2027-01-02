import { setTimeout as delay } from 'node:timers/promises';
import { AUTOMATION_BUNDLE_IDS, ENV_ASSIST_AUTOMATION_OBSERVE_MS, ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS } from '../../../shared/constants/envAssist';
import type { EnvAssistNotice } from '../../../shared/contract/envAssist';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import { isQuotaWaitParkableRun } from '../../runtime/quotaWaitParkability';
import { isAutomationDenialOverridden } from '../../services/infra/devFaultLoader';
import { isDataAccessPending, isDataAccessRefused } from '../../connectors/native/passiveAutomation';
import { automationProbe, calendarAccess, remindersDataAccess } from './probes/passiveProbes';
import { createShellPassiveBridge } from './probes/shellPassiveBridge';
import type { PassiveBridge, ProbeResult, RemindersDataBridge } from './probes/types';
import { resolveShellBridgeClientFromEnv } from './shellBridge/client';

type AutomationTarget = 'mail' | 'reminders' | 'photos';
type NativeTarget = 'calendar' | AutomationTarget;
const toolTargets = new Map<string, NativeTarget>([
  ['calendar', 'calendar'], ['calendar_create_event', 'calendar'], ['calendar_update_event', 'calendar'], ['calendar_delete_event', 'calendar'],
  ['mail', 'mail'], ['mail_draft', 'mail'], ['mail_send', 'mail'],
  ['reminders', 'reminders'], ['reminders_create', 'reminders'], ['reminders_update', 'reminders'], ['reminders_delete', 'reminders'],
  ['photo_archive', 'photos'],
]);

export function nativeToolPermissionTarget(toolName: string): NativeTarget | undefined {
  return toolTargets.get(toolName);
}

export function isNativeAutomationTarget(target: string | undefined): target is AutomationTarget {
  return target === 'mail' || target === 'reminders' || target === 'photos';
}

export function isNativeAutomationRead(tool: string): boolean {
  return isNativeAutomationTarget(tool) && nativeToolPermissionTarget(tool) === tool;
}

export function isNativeAutomationFailure(target: AutomationTarget, code: unknown): code is 'not_authorized' | 'awaiting_permission' {
  if (code !== 'not_authorized' && code !== 'awaiting_permission') return false;
  // These answers are recorded only after Automation itself grants access.
  return target !== 'reminders' || !(isDataAccessPending(AUTOMATION_BUNDLE_IDS.reminders)
    || isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders));
}

export function nativePermissionPane(notice: EnvAssistNotice): 'calendars' | 'automation' | undefined {
  const { target, class: kind } = notice;
  if (target?.id === 'calendar' && (kind === 'perm_calendars' || kind === 'perm_automation')) return 'calendars';
  if (kind === 'perm_automation' && isNativeAutomationTarget(target?.id)) return 'automation';
}

export function nativeDeniedSentence(notice: EnvAssistNotice): string | undefined {
  if (nativePermissionPane(notice)) return `env.sentence.${notice.target?.id}Denied`;
}

export function nativePermissionAction(
  notice: EnvAssistNotice,
  pane: 'automation' | 'calendars',
  kind: 'request_grant' | 'open_settings_pane',
): NonNullable<EnvAssistNotice['action']> {
  return { kind, labelKey: kind === 'request_grant' ? `env.allow.${notice.target?.id}` : 'env.allow.openSettings', payload: { pane } };
}

export function nativeToolPassiveBridge(): PassiveBridge | null {
  const client = resolveShellBridgeClientFromEnv();
  return client ? createShellPassiveBridge({
    post: (route, body) => client.post(route, body, ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS),
  }) : null;
}

export function readNativeAutomation(bridge: PassiveBridge | null, target: keyof typeof AUTOMATION_BUNDLE_IDS): Promise<ProbeResult> {
  if (isAutomationDenialOverridden(target)) return Promise.resolve({ status: 'denied' });
  return automationProbe(bridge, AUTOMATION_BUNDLE_IDS[target])();
}

/**
 * Only Automation can be requested from the card. A refusal of the reminders data is no grant. Data that is not decided
 * yet neither way is asked for by using Reminders, and the run this card parked is what uses it: waiting for that
 * answer first left the run parked after the user clicked Allow (2026-12-26 real run on a device never asked before).
 */
export async function readNativeAutomationReadiness(bridge: (PassiveBridge & Partial<RemindersDataBridge>) | null, target: AutomationTarget): Promise<ProbeResult> {
  const outcome = await readNativeAutomation(bridge, target);
  if (outcome.status !== 'granted' || target !== 'reminders') return outcome;
  const readDataAccess = bridge?.EKAuthorizationStatusForReminders?.bind(bridge);
  const data = await remindersDataAccess(readDataAccess ? { EKAuthorizationStatusForReminders: readDataAccess } : null);
  if (data === 'refused' || (data === 'unavailable' && isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders))) {
    return { status: 'unavailable', reason: 'reminders_data_blocked' };
  }
  return outcome;
}

const refusals = new Map<string, Set<string>>();

export function recordFreshNativeRefusal(runId: string | undefined, target: string): void {
  if (!runId) return;
  let targets = refusals.get(runId);
  if (!targets) refusals.set(runId, targets = new Set());
  targets.add(target);
}

export function hasFreshNativeRefusal(runId: string | undefined, target: string): boolean {
  return !!runId && refusals.get(runId)?.has(target) === true;
}

/** Whether a refusal from this run still holds. It ends once macOS reports access as granted: the user turned it on in System Settings since. */
export async function isNativeRefusalInForce(runId: string | undefined, target: NativeTarget): Promise<boolean> {
  if (!runId || !hasFreshNativeRefusal(runId, target)) return false;
  const bridge = nativeToolPassiveBridge();
  const access = target === 'calendar' ? await calendarAccess(bridge) : (await readNativeAutomation(bridge, target)).status;
  if (access !== 'granted') return true;
  refusals.get(runId)?.delete(target);
  return false;
}

/** Parked runs the user started in front of Neo. The resumed loop has no foreground tool face to tell this from. */
const attendedResumes = new Set<string>();

export function recordAttendedResume(runId: string): void {
  attendedResumes.add(runId);
}

export function isAttendedResume(runId: string | undefined): boolean {
  return runId !== undefined && attendedResumes.has(runId);
}

export function clearFreshNativeRefusals(runId: string): void {
  refusals.delete(runId);
  attendedResumes.delete(runId);
}

/**
 * Tool-result metadata the host adds when a tool did not run because macOS access is off and the user was at the run.
 * The run conclusion reads it; the card's notice alone is not enough because scheduled runs get the same notice.
 */
export function attendedRefusalMetadata(target: string): { attendedRefusal: string } {
  return { attendedRefusal: target };
}

export function isAttendedRefusal(toolName: string, metadata: Record<string, unknown> | undefined): boolean {
  const target = nativeToolPermissionTarget(toolName);
  return target !== undefined && metadata?.attendedRefusal === target;
}

/** Observe TCC around the actual tool call, without launching the app or requesting access. */
export async function observeNativeAutomation<T extends { ok: boolean; code?: string }>(
  toolName: string, runId: string | undefined, signal: AbortSignal, execute: () => Promise<T>,
  parkable?: boolean,
): Promise<T> {
  const target = nativeToolPermissionTarget(toolName);
  if (!target || target === 'calendar' || signal.aborted || hasFreshNativeRefusal(runId, target)
    || !(parkable ?? isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), runId))) return execute();
  const bridge = nativeToolPassiveBridge();
  if (!bridge) return execute();
  const read = async () => (await readNativeAutomation(bridge, target)).status;
  let status = await read();
  const controller = new AbortController();
  const watch = (async () => {
    while (status === 'not_running' && !controller.signal.aborted && !signal.aborted) {
      if (!await delay(ENV_ASSIST_AUTOMATION_OBSERVE_MS, true, { signal: controller.signal }).catch(() => false)) return;
      status = await read();
    }
  })();
  let result: T;
  try { result = await execute(); }
  finally { controller.abort(); await watch; }
  if (!result.ok && result.code === 'not_authorized' && !signal.aborted && status === 'undecided' && await read() === 'denied') {
    recordFreshNativeRefusal(runId, target);
  }
  return result;
}
