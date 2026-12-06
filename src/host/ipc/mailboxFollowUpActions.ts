import { z } from 'zod';
import { isMailboxFollowUpDate, type MailboxFollowUpView } from '../../shared/contract/mailboxFollowUp';
import { readMailboxFollowUp, updateMailboxFollowUp } from '../cron/mailboxFollowUpStore';
import { getSessionManager } from '../services/infra/sessionManager';

const payloadSchema = z.object({
  sessionId: z.string().min(1),
  id: z.uuid(),
  dueDate: z.unknown().optional(),
});

export async function mailboxFollowUpAction(
  action: 'get' | 'changeDate' | 'stop' | 'received',
  payload: unknown,
): Promise<MailboxFollowUpView | null> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { sessionId, id, dueDate } = parsed.data;
  if (!getSessionManager().sessionExists(sessionId)) return null;
  if (action === 'changeDate') {
    return isMailboxFollowUpDate(dueDate) ? updateMailboxFollowUp(sessionId, id, { dueDate }) : null;
  }
  if (action === 'received') return updateMailboxFollowUp(sessionId, id, { received: true });
  return action === 'stop'
    ? updateMailboxFollowUp(sessionId, id, { stop: true })
    : readMailboxFollowUp(sessionId, id);
}
