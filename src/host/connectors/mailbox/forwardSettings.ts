// Settings of "hand mail sent to this mailbox to an expert" (N-CONNECTOR-AGENTMAIL-FORWARD-TASK).
// settings.connectors.mailboxForward is the single source; an unset sender list means
// "only the connected mailbox address", so forwarding from that address works out of the box.

import type { MailboxForwardSettings } from '../../../shared/contract/settings';
import { MAILBOX_FORWARD } from '../../../shared/constants';
import { getConfigService } from '../../services/core/configService';

/** What the mailbox card shows and the poller applies. Sender addresses are lower-case. */
export interface MailboxForwardState {
  connectedAddress: string | null;
  enabled: boolean;
  allowedSenders: string[];
  defaultRoleId: string | null;
  replyWithResult: boolean;
}

const ADDRESS_PATTERN = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

function normalizeAddress(value: string): string {
  return value.trim().toLowerCase();
}

/** The bare address of a From value such as `Ada <ada@example.com>` (lower-case; '' when none). */
export function senderAddressOf(from: string): string {
  const angled = /<([^<>]+)>/.exec(from);
  const candidate = normalizeAddress(angled ? angled[1] : from);
  return ADDRESS_PATTERN.test(candidate) ? candidate : '';
}

export function readMailboxForward(connectedAddress: string | null): MailboxForwardState {
  const saved = getConfigService().getSettings().connectors?.mailboxForward;
  const allowed = saved?.allowedSenders ?? (connectedAddress ? [connectedAddress] : []);
  return {
    connectedAddress,
    enabled: saved?.enabled === true,
    allowedSenders: [...new Set(allowed.map(normalizeAddress).filter((item) => ADDRESS_PATTERN.test(item)))],
    defaultRoleId: saved?.defaultRoleId?.trim() || null,
    replyWithResult: saved?.replyWithResult === true,
  };
}

/** Card payload → settings; undefined when a field has the wrong shape or an address is not one. */
export function parseMailboxForwardInput(payload: unknown): MailboxForwardSettings | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const input = payload as Record<string, unknown>;
  if (typeof input.enabled !== 'boolean' || typeof input.replyWithResult !== 'boolean') return undefined;
  if (!Array.isArray(input.allowedSenders) || input.allowedSenders.length > MAILBOX_FORWARD.MAX_ALLOWED_SENDERS) {
    return undefined;
  }
  const senders: string[] = [];
  for (const item of input.allowedSenders) {
    if (typeof item !== 'string') return undefined;
    const address = normalizeAddress(item);
    if (!ADDRESS_PATTERN.test(address)) return undefined;
    if (!senders.includes(address)) senders.push(address);
  }
  if (input.defaultRoleId !== undefined && input.defaultRoleId !== null && typeof input.defaultRoleId !== 'string') {
    return undefined;
  }
  return {
    enabled: input.enabled,
    allowedSenders: senders,
    // Always written, '' = plain Neo: settings deep-merge, so an absent key would keep the old expert.
    defaultRoleId: typeof input.defaultRoleId === 'string' ? input.defaultRoleId.trim() : '',
    replyWithResult: input.replyWithResult,
  };
}

export async function saveMailboxForward(settings: MailboxForwardSettings): Promise<void> {
  const service = getConfigService();
  const connectors = service.getSettings().connectors;
  await service.updateSettings({
    connectors: {
      enabledNative: connectors?.enabledNative ?? [],
      mailboxForward: settings,
    },
  });
}
