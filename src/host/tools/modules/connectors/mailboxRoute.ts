import path from 'node:path';
import { getConnectorRegistry } from '../../../connectors';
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

/** After the approval check: send through the direct mailbox when it is the chosen account. */
export async function shouldSendViaDirectMailbox(from: unknown): Promise<boolean> {
  const direct = await readDirectMailbox();
  if (!direct) return false;
  const fromText = typeof from === 'string' ? from.trim() : '';
  if (fromText) return sameMailbox(direct.address, fromText);
  return getConnectorRegistry().get('mail') == null;
}
