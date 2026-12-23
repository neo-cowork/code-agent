import { MAILBOX_CONNECTOR_ID, MAILBOX_REPLY_TEXT_MAX_CHARS } from '../../../shared/constants';
import type { Connector } from '../../connectors/base';
import { getConnectorRegistry } from '../../connectors/registry';
import { normalizeInReplyTo, normalizeReferences } from '../../connectors/mailbox/messageHeaders';
import { projectInferenceHistory } from '../../context/inferenceHistory';
import { getDatabase } from '../core/databaseService';
import { createLogger } from '../infra/logger';
import { mailboxReplyContinuation } from './replyContinuation';
import { getMailboxWaitStore, replyDecision, type MailboxReplyWait, type MailboxWaitStore, type PollWait, type ReplyHeaders } from './waitStore';
import { publishWaitingReceipt } from './waitTranscript';

const logger = createLogger('MailboxWaitReply');

interface CandidatePage {
  uidValidity: number;
  messages: ReplyHeaders[];
  scannedThrough: number;
  hasMore: boolean;
}

async function scanInbox(store: MailboxWaitStore, waits: PollWait[], connector: Connector) {
  const account = waits[0].account;
  const uidValidity = waits[0].uid_validity;
  const sameEpoch = waits.every((wait) => wait.uid_validity === uidValidity);
  const result = await connector.execute('list_reply_candidates', {
    account,
    since: Math.min(...waits.map((wait) => wait.created_at)),
    uidValidity: sameEpoch ? uidValidity : undefined,
    afterUid: sameEpoch ? Math.min(...waits.map((wait) => wait.after_uid)) : 0,
  });
  const page = result.data as CandidatePage;
  // Each wait owns its progress. A new send, an interrupted text read, or a
  // UIDVALIDITY reset must never advance another wait past an unread match.
  const headers = page.messages.map((message) => ({
    message,
    thread: normalizeReferences([message.inReplyTo ?? '', ...(message.references ?? [])]),
  }));
  let toRead: { wait: PollWait; header: ReplyHeaders } | undefined;
  for (const wait of waits) {
    const cursor = wait.uid_validity === page.uidValidity ? wait.after_uid : 0;
    const recipients = JSON.parse(wait.recipients_json) as string[];
    const match = headers.find(({ message, thread }) => {
      if (message.uid <= cursor) return false;
      if (!thread.includes(wait.outbound_id) && !recipients.includes(message.sender)) return false;
      const matched = replyDecision(wait, account, message);
      const decision = matched === 'match' && !store.reserve(wait.id, message) ? 'later-reply' : matched;
      logger.info('Mailbox reply poll decision', {
        waitId: wait.id, uid: message.uid, uidValidity: page.uidValidity, decision,
      });
      return decision === 'match';
    });
    if (!match) {
      store.saveProgress(wait, page.uidValidity, Math.max(cursor, page.scannedThrough), page.hasMore);
      continue;
    }
    if (toRead) {
      store.saveProgress(wait, page.uidValidity, match.message.uid - 1, true);
    } else {
      toRead = { wait, header: match.message };
    }
  }
  if (!toRead) return undefined;
  const { wait, header } = toRead;
  const identity = { account, uidValidity: page.uidValidity, senderAddress: header.sender };
  const read = await connector.execute('read_message', {
    uid: header.uid, attachmentDir: '.', saveAttachments: false, identity,
  });
  const { text } = read.data as { text: string };
  const claimed = store.claim(wait, {
    uidValidity: page.uidValidity,
    sender: header.sender,
    uid: header.uid,
    messageId: normalizeInReplyTo(header.messageId) ?? '',
    text: text.slice(0, MAILBOX_REPLY_TEXT_MAX_CHARS),
  });
  if (claimed) {
    logger.info('Mailbox reply claimed', {
      waitId: wait.id, sessionId: wait.session_id, continuationId: claimed.continuation_id,
      uid: header.uid, uidValidity: page.uidValidity,
    });
  }
  return claimed;
}

async function dispatchReply(store: MailboxWaitStore, wait: MailboxReplyWait): Promise<void> {
  const id = wait.continuation_id;
  if (!id) return;
  const db = getDatabase();
  const runs = db.getDurableRunRepository();
  const reconcile = async () => {
    const admitted = await runs.get(id);
    if (admitted?.sessionId !== wait.session_id) return false;
    store.markAdmitted(wait.id, Date.now());
    logger.info('Mailbox reply admitted', { waitId: wait.id, sessionId: wait.session_id, continuationId: id });
    return true;
  };
  if (await reconcile()) return;
  const { getTaskManager } = await import('../../task');
  const tm = getTaskManager();
  // Parked turns retain the session's unique root slot after the live handle
  // is gone. Keep the claim queued without touching the orchestrator.
  if (await runs.getLatestActiveRootBySession(wait.session_id)) return;
  const session = db.getSession(wait.session_id);
  if (!session || tm.hasActivePrimaryRun(session.id) || !tm.canStartTask(session.id).canStart) return;
  const continuation = mailboxReplyContinuation(session.id, id);
  const orchestrator = continuation && tm.getOrCreateCurrentOrchestrator(session.id);
  if (!continuation || !orchestrator) return;

  orchestrator.setMessages(projectInferenceHistory(db.getMessages(session.id)));
  if (session.workingDirectory) {
    orchestrator.setWorkingDirectory(session.workingDirectory, { syncWorkspaceServices: false });
  }
  await tm.startTask(session.id, continuation.content, undefined, continuation.options, continuation.metadata, id);
  await reconcile();
}

/** The wait table is the queue. Inbox polling and model execution have separate lifetimes. */
export class MailboxReplyPoll {
  private polling = false;
  private readonly dispatching = new Set<string>();

  private dispatch(store: MailboxWaitStore, ready: MailboxReplyWait): void {
    if (this.dispatching.has(ready.id)) return;
    this.dispatching.add(ready.id);
    void dispatchReply(store, ready).catch((error: unknown) => {
      logger.warn('Mailbox reply dispatch deferred', { waitId: ready.id, error: error instanceof Error ? error.name : typeof error });
    }).finally(() => this.dispatching.delete(ready.id));
  }

  async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const store = getMailboxWaitStore();
      if (!store) return;
      const now = Date.now();
      for (const wait of store.missingEndReceipts(now)) {
        try {
          await publishWaitingReceipt(wait, true);
        } catch {
          logger.warn('Mailbox end receipt deferred', { waitId: wait.id });
        }
      }
      const waits = store.listOpen(now);
      if (!waits.length) return;
      const pending: PollWait[] = [];
      for (const wait of waits) {
        try {
          await publishWaitingReceipt(wait);
          if (wait.continuation_id) this.dispatch(store, wait);
          else pending.push(wait);
        } catch (error) {
          logger.warn('Mailbox reply poll deferred', { waitId: wait.id, error: error instanceof Error ? error.name : typeof error });
        }
      }
      if (!pending.length) return;
      const connector = getConnectorRegistry().get(MAILBOX_CONNECTOR_ID);
      if (!connector) return;
      const status = (await connector.execute('get_status', {})).data as { connected?: boolean; address?: string };
      const connected = pending.filter((wait) => status.connected && wait.account === status.address?.toLowerCase());
      if (!connected.length) return;
      const claimed = await scanInbox(store, connected, connector);
      if (claimed) this.dispatch(store, claimed);
    } catch (error) {
      logger.warn('Mailbox reply queue unavailable', { error: error instanceof Error ? error.name : typeof error });
    } finally {
      this.polling = false;
    }
  }
}
