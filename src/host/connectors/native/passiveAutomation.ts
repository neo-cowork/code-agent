import { automationProbe } from '../../permissions/envAssist/probes/passiveProbes';
import { createShellPassiveBridge } from '../../permissions/envAssist/probes/shellPassiveBridge';
import type { PassiveBridge, ProbeResult } from '../../permissions/envAssist/probes/types';
import { resolveShellBridgeClientFromEnv } from '../../permissions/envAssist/shellBridge/client';

import { isAutomationWaitOverridden } from '../../services/infra/devFaultLoader';

// The shell hands bridge credentials over once per process; build the passive bridge once (null = no desktop shell).
let passiveBridge: PassiveBridge | null | undefined;

export function resetPassiveAutomationBridge(): void {
  passiveBridge = undefined;
}

export async function readPassiveAutomationStatus(targetBundleId: string): Promise<ProbeResult['status']> {
  if (process.platform !== 'darwin') return 'unavailable';
  if (passiveBridge === undefined) {
    const client = resolveShellBridgeClientFromEnv();
    passiveBridge = client ? createShellPassiveBridge(client) : null;
  }
  if (!passiveBridge) return isAutomationWaitOverridden(targetBundleId) ? 'undecided' : 'unavailable';
  const { status } = await automationProbe(passiveBridge, targetBundleId)();
  return status;
}
