import { execFile } from 'child_process';
import { promisify } from 'util';
import { ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS } from '../../../shared/constants/envAssist';
import { automationProbe } from '../../permissions/envAssist/probes/passiveProbes';
import { createShellPassiveBridge } from '../../permissions/envAssist/probes/shellPassiveBridge';
import { resolveShellBridgeClientFromEnv } from '../../permissions/envAssist/shellBridge/client';
import { createLogger } from '../infra/logger';

const execFileAsync = promisify(execFile);
const logger = createLogger('SystemEventsReadGuard');
const SYSTEM_EVENTS_BUNDLE_ID = 'com.apple.systemevents';
export const TELL_SYSTEM_EVENTS = `tell application id "${SYSTEM_EVENTS_BUNDLE_ID}"`;

export type SystemEventsReadConsent = 'passive' | 'may-prompt';

type SkipReason = 'not_determined' | 'denied' | 'not_running' | 'no_bridge' | 'probe_error';
type ReadDecision = { allowed: true } | { allowed: false; reason: SkipReason };

function skip(reason: SkipReason): ReadDecision {
  logger.warn('System Events read skipped', { reason });
  return { allowed: false, reason };
}

export async function checkSystemEventsRead(consent: SystemEventsReadConsent = 'passive'): Promise<ReadDecision> {
  if (consent === 'may-prompt') return { allowed: true };

  try {
    const client = resolveShellBridgeClientFromEnv();
    if (!client) return skip('no_bridge');

    const probe = automationProbe(createShellPassiveBridge(client), SYSTEM_EVENTS_BUNDLE_ID);
    let { status } = await probe();
    if (status === 'not_running') {
      try {
        await execFileAsync('open', ['-g', '-b', SYSTEM_EVENTS_BUNDLE_ID], {
          timeout: ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS,
        });
      } catch {
        return skip('not_running');
      }
      ({ status } = await probe());
    }

    switch (status) {
      case 'granted': return { allowed: true };
      case 'undecided': return skip('not_determined');
      case 'denied': return skip('denied');
      case 'not_running': return skip('not_running');
      default: return skip('probe_error');
    }
  } catch {
    return skip('probe_error');
  }
}
