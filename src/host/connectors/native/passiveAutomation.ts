import { automationProbe } from '../../permissions/envAssist/probes/passiveProbes';
import { createShellPassiveBridge } from '../../permissions/envAssist/probes/shellPassiveBridge';
import type { PassiveBridge, ProbeResult } from '../../permissions/envAssist/probes/types';
import { resolveShellBridgeClientFromEnv } from '../../permissions/envAssist/shellBridge/client';

// The shell hands bridge credentials over once per process; build the passive bridge once (null = no desktop shell).
let passiveBridge: PassiveBridge | null | undefined;

export function resetPassiveAutomationBridge(): void {
  passiveBridge = undefined;
}

export async function readPassiveAutomationStatus(targetBundleId: string): Promise<ProbeResult['status']> {
  if (process.platform !== 'darwin') return 'unavailable';
  passiveBridge ??= ((client) => (client ? createShellPassiveBridge(client) : null))(resolveShellBridgeClientFromEnv());
  const { status } = await automationProbe(passiveBridge, targetBundleId)();
  return status;
}
