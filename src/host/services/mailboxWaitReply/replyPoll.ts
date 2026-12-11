import { MAILBOX_CONNECTOR_ID, MAILBOX_REPLY_TEXT_MAX_CHARS } from '../../../shared/constants';
import type { Connector } from '../../connectors/base';
import { getConnectorRegistry } from '../../connectors/registry';
import { normalizeInReplyTo } from '../../connectors/mailbox/messageHeaders';
import { getDatabase } from '../core/databaseService';
import { createLogger } from '../infra/logger';
import { mailboxReplyContinuation } from './replyContinuation';
import { getMailboxWaitStore, replyDecision, type MailboxReplyWait, type MailboxWaitStore, type ReplyHeaders } from './waitStore';
import { publishWaitingReceipt } from './waitTranscript';

const logger = createLogger('MailboxWaitReply');

interface CandidatePage {
  uidValidity: number;
  messages: ReplyHeaders[];
  nextUid?: number;
}

async function claimInboxReply(store: MailboxWaitStore, wait: MailboxReplyWait, connector: Connector) {
  let afterUid = 0;
  let uidValidity: number | undefined;
  do {
    const result = await connector.execute('list_reply_candidates', {
      account: wait.account,
      outboundId: wait.outbound_id,
      recipients: JSON.parse(wait.recipients_json),
      afterUid,
      uidValidity,
    });
    const page = result.data as CandidatePage;
    uidValidity = page.uidValidity;
    for (const header of page.messages) {
      const decision = replyDecision(wait, wait.account, header);
      logger.info('Mailbox reply poll decision', { waitId: wait.id, uid: header.uid, uidValidity, decision });
      if (decision !== 'match') continue;
      const identity = { account: wait.account, uidValidity, senderAddress: header.sender };
      const read = await connector.execute('read_message', {
        uid: header.uid, attachmentDir: '.', saveAttachments: false, identity,
      });
      const { text } = read.data as { text: string };
      const claimed = store.claim(wait, {
        uidValidity,
        sender: header.sender,
        uid: header.uid,
        messageId: normalizeInReplyTo(header.messageId) ?? '',
        text: text.slice(0, MAILBOX_REPLY_TEXT_MAX_CHARS),
      });
      if (claimed) {
        logger.info('Mailbox reply claimed', {
          waitId: wait.id, sessionId: wait.session_id, continuationId: claimed.continuation_id,
          uid: header.uid, uidValidity,
        });
      }
      return claimed;
    }
    afterUid = page.nextUid ?? 0;
  } while (afterUid > 0);
  return undefined;
}

async function dispatchReply(store: MailboxWaitStore, wait: MailboxReplyWait): Promise<void> {
  const id = wait.continuation_id;
  if (!id) return;
  const db = getDatabase();
  const reconcile = async () => {
    const admitted = await db.getDurableRunRepository().get(id);
    if (admitted?.sessionId !== wait.session_id) return false;
    store.markAdmitted(wait.id, Date.now());
    logger.info('Mailbox reply admitted', { waitId: wait.id, sessionId: wait.session_id, continuationId: id });
    return true;
  };
  if (await reconcile()) return;
  const { getTaskManager } = await import('../../task');
  const tm = getTaskManager();
  const session = db.getSession(wait.session_id);
  if (!session || tm.hasActivePrimaryRun(session.id) || !tm.canStartTask(session.id).canStart) return;
  const continuation = mailboxReplyContinuation(session.id, id);
  const orchestrator = continuation && tm.getOrCreateCurrentOrchestrator(session.id);
  if (!continuation || !orchestrator) return;

  orchestrator.setMessages(db.getMessages(session.id).filter((message) => !message.isMeta));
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

  async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const store = getMailboxWaitStore();
      const waits = store?.listOpen();
      if (!store || !waits?.length) return;
      const connector = getConnectorRegistry().get(MAILBOX_CONNECTOR_ID);
      const status = waits.some((wait) => !wait.continuation_id) && connector
        ? (await connector.execute('get_status', {}).catch(() => null))?.data as { connected?: boolean; address?: string } | undefined
        : undefined;
      const connectedAccount = status?.connected ? status.address?.toLowerCase() : undefined;
      for (const wait of waits) {
        try {
          await publishWaitingReceipt(wait);
          const ready = wait.continuation_id
            ? wait
            : connector && connectedAccount === wait.account
              ? await claimInboxReply(store, wait, connector)
              : undefined;
          if (ready && !this.dispatching.has(ready.id)) {
            this.dispatching.add(ready.id);
            void dispatchReply(store, ready).catch((error: unknown) => {
              logger.warn('Mailbox reply dispatch deferred', { waitId: ready.id, error: error instanceof Error ? error.name : typeof error });
            }).finally(() => this.dispatching.delete(ready.id));
          }
        } catch (error) {
          logger.warn('Mailbox reply poll deferred', { waitId: wait.id, error: error instanceof Error ? error.name : typeof error });
        }
      }
    } catch (error) {
      logger.warn('Mailbox reply queue unavailable', { error: error instanceof Error ? error.name : typeof error });
    } finally {
      this.polling = false;
    }
  }
}
