import path from 'node:path';
import { getConnectorRegistry } from '../../../connectors';
import { MailboxOperationError, type MailboxFailureCode } from '../../../connectors/mailbox/errors';
import type { ToolResult } from '../../../protocol/tools';
import { createLogger } from '../../../services/infra/logger';
import { MAILBOX_CONNECTOR_ID } from '../../../../shared/constants';

const logger = createLogger('Mailbox');

interface DirectMailbox {
  address: string;
  configured: boolean;
  connected: boolean;
  needsReconnect: boolean;
}

export async function readDirectMailbox(): Promise<DirectMailbox | null> {
  const connector = getConnectorRegistry().get(MAILBOX_CONNECTOR_ID);
  if (connector?.id !== MAILBOX_CONNECTOR_ID) return null;
  try {
    const result = await connector.execute('get_status', {});
    const data = result.data as {
      configured?: boolean;
      connected?: boolean;
      needsReconnect?: boolean;
      address?: string | null;
    };
    if (!data?.configured || typeof data.address !== 'string' || !data.address) return null;
    return {
      address: data.address,
      configured: true,
      connected: data.connected === true,
      needsReconnect: data.needsReconnect === true,
    };
  } catch (error) {
    // The mail tools then fall back to the Mac Mail path; the log says why the mailbox was not offered.
    logger.warn(`direct mailbox status unavailable error=${error instanceof Error ? error.name : typeof error}`);
    return null;
  }
}

export function sameMailbox(address: string, account: unknown): boolean {
  return typeof account === 'string' && account.trim().toLowerCase() === address.trim().toLowerCase();
}

export function mailboxAttachmentDir(workingDir: string, uid: number): string {
  return path.join(workingDir, 'mail-attachments', String(uid));
}

type MailRoute =
  | { kind: 'direct'; address: string }
  | { kind: 'mac_mail' }
  | { kind: 'not_connected'; address: string; requested: string };

/**
 * Which source an account (mail) or sender (mail_send) means. The direct mailbox serves its own
 * address, and a request that names none when the Mac Mail connector is not set up. Another
 * address with no Mac Mail gets the connected mailbox named, not a false "mail is not connected".
 */
export function chooseMailRoute(direct: DirectMailbox | null, requested: unknown): MailRoute {
  if (!direct) return { kind: 'mac_mail' };
  const text = typeof requested === 'string' ? requested.trim() : '';
  if (text && sameMailbox(direct.address, text)) return { kind: 'direct', address: direct.address };
  if (getConnectorRegistry().get('mail')) return { kind: 'mac_mail' };
  return text ? { kind: 'not_connected', address: direct.address, requested: text } : { kind: 'direct', address: direct.address };
}

export function accountNotConnected(
  route: { address: string; requested: string },
  field: 'account' | 'from',
): ToolResult<string> {
  return {
    ok: false,
    code: 'ACCOUNT_NOT_CONNECTED',
    error: `${route.requested} is not a connected mailbox. The connected mailbox is ${route.address}: pass that as ${field}, or leave ${field} out.`,
  };
}

const FAILURE_TEXT: Record<Exclude<MailboxFailureCode, 'not_found'>, { read: string; send: string }> = {
  // Also what a missing saved code reports: either way the mailbox has to be connected again.
  auth_failed: {
    read: 'The mailbox authorization code was rejected or is no longer saved; the mailbox needs to be connected again with a new code on the Connectors page.',
    send: 'The mailbox authorization code was rejected or is no longer saved; the mailbox needs to be connected again with a new code on the Connectors page.',
  },
  imap_disabled: {
    read: 'IMAP or SMTP is turned off for this mailbox.',
    send: 'IMAP or SMTP is turned off for this mailbox.',
  },
  network: {
    read: 'The mailbox server could not be reached.',
    send: 'The mailbox server could not be reached.',
  },
  invalid_request: {
    read: 'The mailbox request was incomplete.',
    send: 'The message was incomplete: a subject and at least one recipient are needed.',
  },
  local_file_failed: {
    read: 'The attachments could not be saved into the task folder on this computer.',
    send: 'An attachment could not be read on this computer.',
  },
  server_error: {
    read: 'The mail server could not complete this request.',
    send: 'The mail server did not accept this message.',
  },
};

/** Tool error text for a failed direct-mailbox call; each code says what really went wrong. */
export function mailboxFailure(
  error: unknown,
  action: 'read' | 'send',
  messageId?: number,
): { code: MailboxFailureCode; text: string } {
  const code = error instanceof MailboxOperationError ? error.code : 'server_error';
  if (code === 'not_found') {
    return { code, text: `No message with id ${messageId ?? '?'} is in the inbox. List the inbox again for current ids.` };
  }
  return { code, text: FAILURE_TEXT[code][action] };
}
