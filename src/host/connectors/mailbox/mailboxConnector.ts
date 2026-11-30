import type { Connector, ConnectorExecutionResult, ConnectorStatus } from '../base';
import { createLogger } from '../../services/infra/logger';
import { MAILBOX_CONNECTOR_ID } from '../../../shared/constants';
import { MailboxOperationError } from './errors';
import { listInbox, probeInbox, readInboxMessage, type MailboxEndpoint } from './imap';
import { sendMailboxMessage } from './smtp';
import { getMailboxStore, type MailboxStore } from './store';

const logger = createLogger('Mailbox');
const CAPABILITIES = ['get_status', 'test_connection', 'list_messages', 'read_message', 'send_message'];

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function endpointFromPayload(payload: Record<string, unknown>, authCode: string): MailboxEndpoint {
  const address = typeof payload.address === 'string' ? payload.address.trim() : '';
  const imapHost = typeof payload.imapHost === 'string' ? payload.imapHost.trim() : '';
  const imapPort = optionalNumber(payload.imapPort);
  if (!address || !imapHost || !imapPort || !authCode) {
    throw new MailboxOperationError('network', 'mailbox connection details are incomplete');
  }
  return { address, imapHost, imapPort, authCode };
}

async function storedEndpoint(store: MailboxStore): Promise<MailboxEndpoint> {
  const account = store.loadAccount();
  const authCode = store.loadAuthCode();
  if (!account || !authCode) {
    throw new MailboxOperationError('auth_failed', 'mailbox authorization code is missing');
  }
  return {
    address: account.address,
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    authCode,
  };
}

function statusData(store: MailboxStore): Record<string, unknown> {
  let account: ReturnType<MailboxStore['loadAccount']>;
  let authCode: string | null;
  try {
    account = store.loadAccount();
    authCode = store.loadAuthCode();
  } catch {
    account = null;
    authCode = null;
  }
  const configured = Boolean(account?.address);
  const needsReconnect = Boolean(account?.needsReconnect) || (configured && !authCode);
  return {
    configured,
    connected: configured && !needsReconnect,
    needsReconnect,
    address: account?.address ?? null,
    imapHost: account?.imapHost ?? null,
    imapPort: account?.imapPort ?? null,
    smtpHost: account?.smtpHost ?? null,
    smtpPort: account?.smtpPort ?? null,
    inboxCount: account?.inboxCount ?? null,
  };
}

export function createMailboxConnector(store: MailboxStore = getMailboxStore()): Connector {
  return {
    id: MAILBOX_CONNECTOR_ID,
    label: 'Mailbox',
    capabilities: CAPABILITIES,
    async getStatus(): Promise<ConnectorStatus> {
      const data = statusData(store);
      return {
        connected: data.connected === true,
        readiness: data.needsReconnect === true ? 'failed' : data.configured === true ? 'ready' : 'unchecked',
        capabilities: CAPABILITIES,
      };
    },
    async execute(action, payload): Promise<ConnectorExecutionResult> {
      try {
        if (action === 'get_status') {
          return { data: statusData(store) };
        }
        if (action === 'test_connection') {
          const authCode = typeof payload.authCode === 'string' ? payload.authCode : '';
          const probed = await probeInbox(endpointFromPayload(payload, authCode));
          return { data: { ok: true, ...probed } };
        }
        if (action === 'list_messages') {
          const listed = await listInbox(await storedEndpoint(store), {
            limit: optionalNumber(payload.limit),
            uidValidity: optionalNumber(payload.uidValidity),
            sinceUid: optionalNumber(payload.sinceUid),
          });
          return { data: listed };
        }
        if (action === 'read_message') {
          const uid = optionalNumber(payload.uid);
          const dir = typeof payload.attachmentDir === 'string' ? payload.attachmentDir : '';
          if (!uid || !dir) {
            throw new MailboxOperationError('network', 'message uid or attachment directory is missing');
          }
          const saveAttachments = payload.saveAttachments !== false;
          return { data: await readInboxMessage(await storedEndpoint(store), uid, dir, saveAttachments) };
        }
        if (action === 'send_message') {
          const account = store.loadAccount();
          const authCode = store.loadAuthCode();
          if (!account || !authCode) {
            throw new MailboxOperationError('auth_failed', 'mailbox authorization code is missing');
          }
          const subject = typeof payload.subject === 'string' ? payload.subject : '';
          const to = stringList(payload.to);
          if (!subject || to.length === 0) {
            throw new MailboxOperationError('network', 'subject and recipients are required');
          }
          const sent = await sendMailboxMessage({
            address: account.address,
            smtpHost: account.smtpHost,
            smtpPort: account.smtpPort,
            authCode,
            to,
            cc: stringList(payload.cc),
            bcc: stringList(payload.bcc),
            subject,
            content: typeof payload.content === 'string' ? payload.content : '',
            attachments: stringList(payload.attachments),
          });
          return { data: sent };
        }
        throw new MailboxOperationError('network', `unsupported mailbox action: ${action}`);
      } catch (error) {
        const classified = error instanceof MailboxOperationError
          ? error
          : new MailboxOperationError('network', 'mailbox request failed');
        logger.warn(`mailbox failed action=${action} code=${classified.code} response=${classified.message}`);
        if (classified.code === 'auth_failed' && action !== 'test_connection') {
          await store.markNeedsReconnect().catch(() => undefined);
        }
        throw classified;
      }
    },
  };
}

