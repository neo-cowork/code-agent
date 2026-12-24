import { automationProbe } from '../../permissions/envAssist/probes/passiveProbes';
import { createShellPassiveBridge } from '../../permissions/envAssist/probes/shellPassiveBridge';
import type { PassiveBridge, ProbeResult } from '../../permissions/envAssist/probes/types';
import { resolveShellBridgeClientFromEnv } from '../../permissions/envAssist/shellBridge/client';

import { isAutomationWaitOverridden } from '../../services/infra/devFaultLoader';
import { APPLE_EVENTS_PERMISSION_HELD_CHECK_MS } from '../../../shared/constants/envAssist';

// The shell hands bridge credentials over once per process; build the passive bridge once (null = no desktop shell).
let passiveBridge: PassiveBridge | null | undefined;

type AutomationAnswer = ProbeResult['status'] | 'held';
const openChecks = new Map<string, { startedAt: number; answer: Promise<AutomationAnswer> }>();
/** Apps the user has already allowed or refused: no dialog can be open for them, so a slow check is only slow. */
const answeredTargets = new Set<string>();

export function noteAutomationAnswered(targetBundleId: string): void {
  answeredTargets.add(targetBundleId);
}

export function resetPassiveAutomationBridge(): void {
  passiveBridge = undefined;
  openChecks.clear();
  answeredTargets.clear();
}

export async function readPassiveAutomationStatus(targetBundleId: string): Promise<ProbeResult['status']> {
  if (process.platform !== 'darwin') return 'unavailable';
  if (passiveBridge === undefined) {
    const client = resolveShellBridgeClientFromEnv();
    passiveBridge = client ? createShellPassiveBridge(client) : null;
  }
  if (!passiveBridge) return isAutomationWaitOverridden(targetBundleId) ? 'undecided' : 'unavailable';
  const { status } = await automationProbe(passiveBridge, targetBundleId)();
  if (status === 'granted' || status === 'denied') noteAutomationAnswered(targetBundleId);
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
