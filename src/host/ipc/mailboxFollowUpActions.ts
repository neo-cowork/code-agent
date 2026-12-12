import { z } from 'zod';
import { isMailboxFollowUpDate, type MailboxFollowUpView } from '../../shared/contract/mailboxFollowUp';
import { normalizeReferences } from '../connectors/mailbox/messageHeaders';
import { readSendCapableRoleIds } from '../cron/cronMailboxForwardJob';
import {
  claimMailboxFollowUpNudgeSend,
  markMailboxFollowUpNudgeSent,
  readMailboxFollowUp,
  readMailboxFollowUpSendSource,
  releaseMailboxFollowUpNudgeSend,
  updateMailboxFollowUp,
} from '../cron/mailboxFollowUpStore';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';
import { getTaskManager } from '../task';
import { ToolExecutor } from '../tools/toolExecutor';

const logger = createLogger('MailFollowUp');

const payloadSchema = z.object({
  sessionId: z.string().min(1),
  id: z.uuid(),
  dueDate: z.unknown().optional(),
  content: z.string().optional(),
});

function replySubject(subject: string | null): string {
  const title = subject?.trim() ?? '';
  if (!title) return 'Re:';
  return /^re:/i.test(title) ? title : `Re: ${title}`;
}

export async function mailboxFollowUpAction(
  action: 'get' | 'changeDate' | 'stop' | 'received',
  payload: unknown,
): Promise<MailboxFollowUpView | null> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { sessionId, id, dueDate } = parsed.data;
  if (!getSessionManager().sessionExists(sessionId)) return null;
  const capable = await readSendCapableRoleIds();
  if (action === 'changeDate') {
    return isMailboxFollowUpDate(dueDate) ? updateMailboxFollowUp(sessionId, id, { dueDate }, capable) : null;
  }
  if (action === 'received') return updateMailboxFollowUp(sessionId, id, { received: true }, capable);
  return action === 'stop'
    ? updateMailboxFollowUp(sessionId, id, { stop: true }, capable)
    : readMailboxFollowUp(sessionId, id, capable);
}

export async function mailboxFollowUpSend(payload: unknown): Promise<MailboxFollowUpView | null> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { sessionId, id, content } = parsed.data;
  if (!getSessionManager().sessionExists(sessionId)) return null;
  const source = readMailboxFollowUpSendSource(sessionId, id);
  const capable = await readSendCapableRoleIds();
  if (!source || !source.open || !source.reminded || source.nudgeSent) return null;
  if (source.roleId != null && !capable.includes(source.roleId)) return null;
  if (!source.mailboxAccount || source.counterpartyAddresses.length === 0) return null;
  const body = content !== undefined ? content : source.nudgeDraft;
  if (!body?.trim()) return null;
  const orchestrator = getTaskManager().getOrCreateCurrentOrchestrator(sessionId);
  if (!orchestrator) return null;
  const initiator = source.initiator.trim();
  const alreadyAddressed = source.counterpartyAddresses.some((address) => address.toLowerCase() === initiator.toLowerCase());
  const references = normalizeReferences(source.messageIds);
  const args: Record<string, unknown> = {
    from: source.mailboxAccount,
    to: source.counterpartyAddresses,
    subject: replySubject(source.subject),
    content: body,
    ...(initiator && !alreadyAddressed ? { cc: [initiator] } : {}),
    ...(references[0] ? { inReplyTo: references[0] } : {}),
    ...(references.length > 0 ? { references } : {}),
  };
  let claim: string | null = null;
  let sent = false;
  const executor = new ToolExecutor({
    workingDirectory: orchestrator.getWorkingDirectory(),
    ledgerOrigin: 'desktop',
    forcePermissionHandler: true,
    requestPermission: async (request) => {
      const decision = await orchestrator.requestInteractiveToolPermission({
        ...request,
        forceConfirm: true,
        outsideAgentTurn: true,
      });
      if (!decision.approved || decision.userDidIt) return decision;
      claim = claimMailboxFollowUpNudgeSend(sessionId, id);
      return claim ? decision : { approved: false, denialSource: 'fail-closed' };
    },
  });
  try {
    const result = await executor.execute('mail_send', args, { sessionId });
    if (!claim || !result.success || result.metadata?.sent !== true) return null;
    sent = true;
    const messageId = typeof result.metadata?.messageId === 'string' ? result.metadata.messageId : null;
    if (!markMailboxFollowUpNudgeSent(sessionId, id, claim, messageId)) {
      logger.warn('mailbox follow-up send receipt could not be saved');
      return null;
    }
    return readMailboxFollowUp(sessionId, id, capable);
  } catch (error) {
    logger.warn(`mailbox follow-up send failed code=${error instanceof Error ? error.name : typeof error}`);
    return null;
  } finally {
    // If SMTP succeeded but the receipt could not be saved, retain the claim to prevent another send.
    if (claim && !sent) releaseMailboxFollowUpNudgeSend(sessionId, id, claim);
  }
}
