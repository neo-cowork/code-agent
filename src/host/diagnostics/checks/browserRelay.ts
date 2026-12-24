import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DOCTOR_FIX_CODES } from '../../../shared/constants/doctor';
import type { ManagedBrowserExternalBridgeState } from '../../../shared/contract/desktop';
import { BROWSER_RELAY_PROTOCOL_VERSION_V2 } from '../../../shared/contract/browserRelay';
import type { DoctorItem } from '../types';
import { doctorCopy } from '../i18n/doctorCopy';

type PathExists = (path: string) => boolean;

function extensionAvailable(
  state: ManagedBrowserExternalBridgeState,
  pathExists: PathExists,
): boolean {
  return typeof state.extensionPath === 'string'
    && state.extensionPath.length > 0
    && pathExists(join(state.extensionPath, 'manifest.json'));
}

function safeRelayError(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return value
    .replace(/(token|authorization|cookie|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .slice(0, 500);
}

export function checkBrowserRelay(
  state: ManagedBrowserExternalBridgeState,
  pathExists: PathExists = existsSync,
): DoctorItem[] {
  const { names, browserRelay: copy } = doctorCopy();
  const installed = extensionAvailable(state, pathExists);
  const protocol = `protocol ${BROWSER_RELAY_PROTOCOL_VERSION_V2}`;
  const connected = state.connectedTabCount ?? 0;
  const attached = state.attachedTabCount ?? 0;
  const tabSummary = `${connected} connection(s), ${attached} active lease(s)`;
  const manifest = installed ? 'Packaged extension manifest found.' : 'Packaged extension manifest not found.';
  const base = {
    category: 'provider_health' as const,
    name: names.browserRelay,
    rawDetails: protocol,
    includeDetailsInText: true,
  };

  if (state.status === 'connected') {
    return [{
      ...base,
      status: installed ? 'pass' : 'warn',
      message: copy.connected,
      details: copy.connectionCounts(connected, attached),
      rawDetails: `${protocol} · ${tabSummary}\nPairing is local-only; every tab requires an explicit owner/domain/action/time-scoped lease.`,
      ...(!installed ? {
        suggestion: copy.reinstall,
        fix: { code: DOCTOR_FIX_CODES.OPEN_BROWSER_RELAY_SETTINGS },
      } : {}),
    }];
  }

  if (state.status === 'error') {
    const cause = safeRelayError(state.lastError) || safeRelayError(state.reason);
    return [{
      ...base,
      status: 'fail',
      message: copy.error,
      details: cause,
      rawDetails: [protocol, cause].filter(Boolean).join('\n'),
      suggestion: copy.reload,
      fix: { code: DOCTOR_FIX_CODES.OPEN_BROWSER_RELAY_SETTINGS },
    }];
  }

  if (state.status === 'listening') {
    return [{
      ...base,
      status: 'warn',
      message: copy.listening,
      details: installed ? copy.extensionFound : copy.extensionMissing,
      rawDetails: `${protocol}\n${manifest}`,
      suggestion: installed
        ? copy.pair
        : copy.restore,
      fix: { code: DOCTOR_FIX_CODES.OPEN_BROWSER_RELAY_SETTINGS },
    }];
  }

  if (state.status === 'stopped') {
    return [{
      ...base,
      status: 'warn',
      message: copy.stopped,
      details: installed ? copy.extensionFound : copy.extensionMissing,
      rawDetails: `${protocol}\n${manifest}`,
      suggestion: copy.start,
      fix: { code: DOCTOR_FIX_CODES.OPEN_BROWSER_RELAY_SETTINGS },
    }];
  }

  return [{
    ...base,
    status: 'fail',
    message: copy.unsupported,
    suggestion: copy.switchBrowser,
    fix: { code: DOCTOR_FIX_CODES.OPEN_BROWSER_RELAY_SETTINGS },
  }];
}

export async function checkCurrentBrowserRelay(): Promise<DoctorItem[]> {
  const { browserRelayService } = await import('../../services/infra/browserRelayService');
  return checkBrowserRelay(browserRelayService.getState());
}
