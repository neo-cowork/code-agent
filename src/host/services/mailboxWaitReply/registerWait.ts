import type { ToolResult } from '../../../shared/contract';
import { MAILBOX_CONNECTOR_ID, MAILBOX_WAIT_ID_PREFIX } from '../../../shared/constants';
import { mailboxWaitReplyCopy } from '../../../shared/i18n/mailboxWaitReply';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { normalizeInReplyTo } from '../../connectors/mailbox/messageHeaders';
import { getDatabase } from '../core/databaseService';
import { createLogger } from '../infra/logger';
import { getMailboxWaitStore } from './waitStore';
import { publishWaitingReceipt } from './waitTranscript';

const logger = createLogger('MailboxWaitReply');

export async function registerApprovedMailboxWait(input: {
  sessionId?: string;
  runId?: string;
  turnId?: string;
  sourceMessageId?: string;
  result: ToolResult;
}): Promise<void> {
  const { result, sessionId, runId, turnId } = input;
  const meta = result.metadata;
  if (!result.success || meta?.mailboxWaitRequested !== true) return;
  const copy = mailboxWaitReplyCopy[getHostUiLocale()];
  const failure = () => { result.output = [result.output, copy.waitFailed].filter(Boolean).join('\n'); };
  const outboundId = normalizeInReplyTo(meta.messageId);
  const account = typeof meta.sendingAccount === 'string' ? meta.sendingAccount.trim().toLowerCase() : '';
  const recipients = Array.isArray(meta.acceptedPrimaryRecipients)
    ? meta.acceptedPrimaryRecipients.filter((value): value is string => typeof value === 'string' && value !== account)
    : [];
  if (meta.userApproved !== true || meta.connector !== MAILBOX_CONNECTOR_ID || meta.sent !== true
    || !sessionId || !runId || !turnId || !outboundId || !account || !recipients.length) {
    failure();
    return;
  }

  let registered = false;
  try {
    const execution = getDatabase().getToolExecutionsBySessionAndToolCallId(sessionId, result.toolCallId)
      .findLast((event) => event.phase === 'complete' && event.status === 'success' && event.toolName === 'mail_send');
    const wait = execution && getMailboxWaitStore()?.register({
      id: `${MAILBOX_WAIT_ID_PREFIX}${execution.executionId}`,
      session_id: sessionId,
      run_id: runId,
      turn_id: turnId,
      source_message_id: input.sourceMessageId ?? null,
      send_execution_id: execution.executionId,
      account,
      outbound_id: outboundId,
      recipients_json: JSON.stringify(recipients),
      created_at: execution.recordedAt,
    });
    if (!wait) {
      failure();
      return;
    }
    registered = true;
    result.output = [result.output, copy.waiting].filter(Boolean).join('\n');
    logger.info('Mailbox reply wait registered', {
      waitId: wait.id, sessionId, turnId, executionId: execution.executionId, messageId: outboundId,
    });
    await publishWaitingReceipt(wait);
  } catch (error) {
    if (!registered) failure();
    logger.warn('Mailbox reply wait receipt failed', { sessionId, error: error instanceof Error ? error.name : typeof error });
  }
}
