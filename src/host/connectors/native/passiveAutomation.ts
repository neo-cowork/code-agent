import { automationProbe, remindersDataAccess, type RemindersDataAccess } from '../../permissions/envAssist/probes/passiveProbes';
import { createShellPassiveBridge } from '../../permissions/envAssist/probes/shellPassiveBridge';
import type { PassiveBridge, ProbeResult, RemindersDataBridge } from '../../permissions/envAssist/probes/types';
import { resolveShellBridgeClientFromEnv } from '../../permissions/envAssist/shellBridge/client';

import { isAutomationWaitOverridden, isDataAccessWaitOverridden } from '../../services/infra/devFaultLoader';
import { APPLE_EVENTS_PERMISSION_HELD_CHECK_MS, APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS, AUTOMATION_BUNDLE_IDS } from '../../../shared/constants/envAssist';

// The shell hands bridge credentials over once per process; build the passive bridge once (null = no desktop shell).
let passiveBridge: (PassiveBridge & RemindersDataBridge) | null | undefined;

type AutomationAnswer = ProbeResult['status'] | 'held';
const openChecks = new Map<string, { startedAt: number; answer: Promise<AutomationAnswer> }>();
/** Apps the user has already allowed or refused: no dialog can be open for them, so a slow check is only slow. */
const answeredTargets = new Set<string>();
/** Apps a script has returned from. That proves access, while EventKit can keep saying "not determined" in this process. */
const provenTargets = new Set<string>();
/** Last answer to the second question. Only Reminders has one; `checking` stands in until the first answer is known. */
const dataAccess = new Map<string, RemindersDataAccess | 'checking'>();

/** Apps that gave no answer during a full wait. The next script of the same tool call must not wait in full again. */
const notStartedUntil = new Map<string, number>();

export function noteDidNotStart(targetBundleId: string): void {
  notStartedUntil.set(targetBundleId, Date.now() + APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS);
}

export function didNotStartJustNow(targetBundleId: string): boolean {
  return (notStartedUntil.get(targetBundleId) ?? 0) > Date.now();
}

export function noteScriptReturned(targetBundleId: string): void {
  answeredTargets.add(targetBundleId);
  provenTargets.add(targetBundleId);
  dataAccess.delete(targetBundleId);
}

/** Automation is allowed and macOS is asking about the app's data, which an automation request cannot answer. */
export function isDataAccessPending(targetBundleId: string): boolean {
  const last = dataAccess.get(targetBundleId);
  return last === 'checking' || last === 'undecided';
}

export function isDataAccessRefused(targetBundleId: string): boolean {
  return dataAccess.get(targetBundleId) === 'refused';
}

async function readDataAccess(bridge: RemindersDataBridge | null, targetBundleId: string): Promise<RemindersDataAccess> {
  if (targetBundleId !== AUTOMATION_BUNDLE_IDS.reminders) return 'granted';
  const known = dataAccess.get(targetBundleId) ?? 'unavailable';
  if (known === 'unavailable') dataAccess.set(targetBundleId, 'checking');
  const startedAt = Date.now();
  let access = await remindersDataAccess(bridge);
  // A previous successful script can disambiguate stale or unavailable EventKit answers,
  // but it cannot override a later explicit refusal or the Dev second-dialog fault.
  if (access === 'refused') provenTargets.delete(targetBundleId);
  else if (provenTargets.has(targetBundleId) && !isDataAccessWaitOverridden(targetBundleId)) {
    dataAccess.delete(targetBundleId);
    return 'granted';
  }
  // An open dialog holds the check until it gives up. That is no answer, unlike an error that comes back at once.
  if (access === 'unavailable' && Date.now() - startedAt >= APPLE_EVENTS_PERMISSION_HELD_CHECK_MS) {
    access = known === 'granted' || known === 'refused' ? known : 'undecided';
  }
  dataAccess.set(targetBundleId, access);
  return access;
}

export function resetPassiveAutomationTarget(targetBundleId: string): void {
  openChecks.delete(targetBundleId);
  answeredTargets.delete(targetBundleId);
  provenTargets.delete(targetBundleId);
  notStartedUntil.delete(targetBundleId);
  dataAccess.delete(targetBundleId);
}

export function resetPassiveAutomationBridge(): void {
  passiveBridge = undefined;
  openChecks.clear();
  answeredTargets.clear();
  provenTargets.clear();
  notStartedUntil.clear();
  dataAccess.clear();
}

/** `undecided` covers both questions; a data status that cannot be read leaves the automation answer as it is. */
export async function readPassiveAutomationStatus(targetBundleId: string): Promise<ProbeResult['status']> {
  if (process.platform !== 'darwin') return 'unavailable';
  if (passiveBridge === undefined) {
    const client = resolveShellBridgeClientFromEnv();
    passiveBridge = client ? createShellPassiveBridge(client) : null;
  }
  if (!passiveBridge && !isAutomationWaitOverridden(targetBundleId) && !isDataAccessWaitOverridden(targetBundleId)) return 'unavailable';
  const { status } = await automationProbe(passiveBridge, targetBundleId)();
  if (status !== 'granted') dataAccess.delete(targetBundleId);
  else if (await readDataAccess(passiveBridge, targetBundleId) === 'undecided') {
    answeredTargets.delete(targetBundleId);
    return 'undecided';
  }
  if (status === 'granted' || status === 'denied') answeredTargets.add(targetBundleId);
  else if (status === 'undecided') answeredTargets.delete(targetBundleId);
  return status;
}

/**
 * Whether macOS still waits for the user's answer. An open dialog blocks the silent check itself (an app with a stuck
 * main thread still answers it), so a check without an answer counts as pending until an answer is known; a check that
 * fails at once does not.
 * Callers share an open check, so calls queued behind one dialog do not each wait for it again.
 */
export async function readAutomationAnswer(targetBundleId: string): Promise<AutomationAnswer> {
  let check = openChecks.get(targetBundleId);
  if (!check) {
    const opened = {
      startedAt: Date.now(),
      answer: readPassiveAutomationStatus(targetBundleId).finally(() => {
        if (openChecks.get(targetBundleId) === opened) openChecks.delete(targetBundleId);
      }),
    };
    openChecks.set(targetBundleId, opened);
    check = opened;
  }
  const { answer, startedAt } = check;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const held = new Promise<'held'>((resolve) => {
    timer = setTimeout(() => resolve('held'), Math.max(0, startedAt + APPLE_EVENTS_PERMISSION_HELD_CHECK_MS - Date.now()));
  });
  try {
    const current = await Promise.race([answer, held]);
    return current === 'held' && answeredTargets.has(targetBundleId) ? 'unavailable' : current;
  } finally {
    clearTimeout(timer);
  }
}

export function isAnswerPending(answer: AutomationAnswer | undefined): boolean {
  return answer === 'undecided' || answer === 'held';
}
