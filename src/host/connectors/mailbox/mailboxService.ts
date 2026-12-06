import { encodeSecretRef } from '../../mcp/secretRef';
import { getConnectorRegistry } from '../registry';
import {
  MAILBOX_AUTH_CODE_FIELD,
  MAILBOX_CONNECTOR_ID,
  MAILBOX_INTEGRATION_ID,
  resolveMailboxServers,
  type MailboxServerEndpoints,
} from '../../../shared/constants';
import { MailboxOperationError, type MailboxFailureCode } from './errors';
import { getMailboxStore } from './store';

interface MailboxConnectInput {
  address?: unknown;
  authCode?: unknown;
  imapHost?: unknown;
  imapPort?: unknown;
  smtpHost?: unknown;
  smtpPort?: unknown;
}

type MailboxConnectResult =
  | { ok: true; messageCount: number; address: string }
  | { ok: false; code: MailboxFailureCode | 'invalid_args' };

function optionalPort(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function optionalHost(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export async function connectMailbox(input: MailboxConnectInput): Promise<MailboxConnectResult> {
  const address = typeof input.address === 'string' ? input.address.trim() : '';
  const authCode = typeof input.authCode === 'string' ? input.authCode : '';
  const override: Partial<MailboxServerEndpoints> = {
    imapHost: optionalHost(input.imapHost),
    imapPort: optionalPort(input.imapPort),
    smtpHost: optionalHost(input.smtpHost),
    smtpPort: optionalPort(input.smtpPort),
  };
  const servers = resolveMailboxServers(address, override);
  if (!servers || authCode.trim().length === 0) {
    return { ok: false, code: 'invalid_args' };
  }
  const connector = getConnectorRegistry().get(MAILBOX_CONNECTOR_ID);
  if (connector?.id !== MAILBOX_CONNECTOR_ID) {
    return { ok: false, code: 'network' };
  }
  try {
    const result = await connector.execute('test_connection', {
      address,
      authCode,
      ...servers,
    });
    const data = result.data as { messageCount?: number };
    const messageCount = typeof data.messageCount === 'number' ? data.messageCount : 0;
    await getMailboxStore().saveConnection({
      address,
      ...servers,
      authCodeRef: encodeSecretRef(MAILBOX_INTEGRATION_ID, MAILBOX_AUTH_CODE_FIELD),
      inboxCount: messageCount,
      needsReconnect: false,
    }, authCode);
    return { ok: true, messageCount, address };
  } catch (error) {
    const code = error instanceof MailboxOperationError ? error.code : 'network';
    return { ok: false, code };
  }
}

export async function disconnectMailbox(): Promise<{ ok: true }> {
  await getMailboxStore().clear();
  return { ok: true };
}

const EMPTY_CARD = {
  configured: false,
  connected: false,
  needsReconnect: false,
  address: null,
  imapHost: null,
  imapPort: null,
  smtpHost: null,
  smtpPort: null,
  inboxCount: null,
};

export async function readMailboxCardState(): Promise<{
  configured: boolean;
  connected: boolean;
  needsReconnect: boolean;
  address: string | null;
  imapHost: string | null;
  imapPort: number | null;
  smtpHost: string | null;
  smtpPort: number | null;
  inboxCount: number | null;
}> {
  const connector = getConnectorRegistry().get(MAILBOX_CONNECTOR_ID);
  if (connector?.id !== MAILBOX_CONNECTOR_ID) return { ...EMPTY_CARD };
  const result = await connector.execute('get_status', {});
  const data = result.data as Record<string, unknown>;
  return {
    configured: data.configured === true,
    connected: data.connected === true,
    needsReconnect: data.needsReconnect === true,
    address: typeof data.address === 'string' ? data.address : null,
    imapHost: typeof data.imapHost === 'string' ? data.imapHost : null,
    imapPort: typeof data.imapPort === 'number' ? data.imapPort : null,
    smtpHost: typeof data.smtpHost === 'string' ? data.smtpHost : null,
    smtpPort: typeof data.smtpPort === 'number' ? data.smtpPort : null,
    inboxCount: typeof data.inboxCount === 'number' ? data.inboxCount : null,
  };
}
