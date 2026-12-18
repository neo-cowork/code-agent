import type { Connector, ConnectorExecutionResult, ConnectorStatus } from '../base';
import { createLogger } from '../../services/infra/logger';
import { MAILBOX_CONNECTOR_ID } from '../../../shared/constants';
import { MailboxOperationError } from './errors';
import { listInbox, listReplyCandidates, probeInbox, readInboxMessage, type InboxMessageIdentity, type MailboxEndpoint } from './imap';
import { normalizeInReplyTo, normalizeReferences } from './messageHeaders';
import { rememberSentMessageId } from './sentMessageIds';
import { sendMailboxMessage } from './smtp';
import { getMailboxStore, type MailboxStore } from './store';

const logger = createLogger('Mailbox');
const CAPABILITIES = ['get_status', 'test_connection', 'list_messages', 'read_message', 'send_message'];

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

/** Same rule as the Mac Mail send path: array items are trimmed, a string is split on , ; or newlines. */
function addressList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/[,\n;]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function errorKind(error: unknown): string {
  if (error instanceof MailboxOperationError) return error.code;
  return error instanceof Error ? error.name : typeof error;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function endpointFromPayload(payload: Record<string, unknown>, authCode: string): MailboxEndpoint {
  const address = typeof payload.address === 'string' ? payload.address.trim() : '';
  const imapHost = typeof payload.imapHost === 'string' ? payload.imapHost.trim() : '';
  const imapPort = optionalNumber(payload.imapPort);
  if (!address || !imapHost || !imapPort || !authCode) {
    throw new MailboxOperationError('invalid_request', 'mailbox connection details are incomplete');
  }
  return { address, imapHost, imapPort, authCode };
}

function isInboxMessageIdentity(value: unknown): value is InboxMessageIdentity {
  if (!value || typeof value !== 'object') return false;
  const identity = value as Partial<InboxMessageIdentity>;
  return typeof identity.account === 'string' && typeof identity.uidValidity === 'number'
    && Number.isSafeInteger(identity.uidValidity) && typeof identity.senderAddress === 'string';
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
  let stage = 'account';
  try {
    account = store.loadAccount();
    stage = 'auth_code';
    authCode = store.loadAuthCode();
  } catch (error) {
    // Status stays "not configured", as before; the log says which read failed.
    logger.warn(`mailbox status unreadable stage=${stage} error=${errorKind(error)}`);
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
            query: typeof payload.query === 'string' ? payload.query : undefined,
            scanLimit: optionalNumber(payload.scanLimit),
            ...(payload.oldestFirst === true ? { oldestFirst: true } : {}),
          });
          return { data: listed };
        }
        if (action === 'list_reply_candidates') {
          const account = typeof payload.account === 'string' ? payload.account : '';
          const since = optionalNumber(payload.since);
          if (!account || since === undefined) {
            throw new MailboxOperationError('invalid_request', 'mailbox reply lookup is incomplete');
          }
          return { data: await listReplyCandidates(await storedEndpoint(store), {
            account,
            since,
            afterUid: optionalNumber(payload.afterUid) ?? 0,
            uidValidity: optionalNumber(payload.uidValidity),
          }) };
        }
        if (action === 'read_message') {
          const uid = optionalNumber(payload.uid);
          const dir = typeof payload.attachmentDir === 'string' ? payload.attachmentDir : '';
          if (!uid || !dir) {
            throw new MailboxOperationError('invalid_request', 'message uid or attachment directory is missing');
          }
          const saveAttachments = payload.saveAttachments !== false;
          const { identity } = payload;
          if (identity !== undefined && !isInboxMessageIdentity(identity)) {
            throw new MailboxOperationError('invalid_request', 'message identity is invalid');
          }
          return { data: await readInboxMessage(await storedEndpoint(store), uid, dir, saveAttachments, identity) };
        }
        if (action === 'send_message') {
          const account = store.loadAccount();
          const authCode = store.loadAuthCode();
          if (!account || !authCode) {
            throw new MailboxOperationError('auth_failed', 'mailbox authorization code is missing');
          }
          if (payload.waitForReply === true && payload.from !== account.address) {
            throw new MailboxOperationError('invalid_request', 'mailbox account changed');
          }
          const subject = typeof payload.subject === 'string' ? payload.subject : '';
          const to = addressList(payload.to);
          if (!subject || to.length === 0) {
            throw new MailboxOperationError('invalid_request', 'subject and recipients are required');
          }
          const inReplyTo = normalizeInReplyTo(payload.inReplyTo);
          const references = normalizeReferences(payload.references);
          const sent = await sendMailboxMessage({
            address: account.address,
            smtpHost: account.smtpHost,
            smtpPort: account.smtpPort,
            authCode,
            to,
            cc: addressList(payload.cc),
            bcc: addressList(payload.bcc),
            subject,
            content: typeof payload.content === 'string' ? payload.content : '',
            attachments: stringList(payload.attachments),
            ...(inReplyTo ? { inReplyTo } : {}),
            ...(references.length > 0 ? { references } : {}),
          });
          // Its copy can come back to this inbox; the mail-forward poller must not read it as a new task.
          rememberSentMessageId(sent.messageId);
          return { data: { ...sent, sendingAccount: account.address } };
        }
        throw new MailboxOperationError('invalid_request', `unsupported mailbox action: ${action}`);
      } catch (error) {
        // Anything not already classified is named by its kind only: its message could carry input.
        const classified = error instanceof MailboxOperationError
          ? error
          : new MailboxOperationError('server_error', `mailbox request failed: ${errorKind(error)}`);
        logger.warn(`mailbox failed action=${action} code=${classified.code} response=${classified.message}`);
        if (classified.code === 'auth_failed' && action !== 'test_connection') {
          await store.markNeedsReconnect().catch((markError: unknown) => {
            logger.warn(`mailbox needs-reconnect flag not saved error=${errorKind(markError)}`);
          });
        }
        throw classified;
      }
    },
  };
}

