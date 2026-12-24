import type { Message } from '../../../shared/contract';
import type { getSessionManager } from '../../services';
import { createLogger } from '../../services/infra/logger';
import { publishMailboxWaitMessage } from '../../services/mailboxWaitReply/replyContinuation';

const logger = createLogger('AgentOrchestrator');

export async function persistTurnInput(
  sessionManager: ReturnType<typeof getSessionManager>,
  sessionId: string | null,
  message: Message,
  isMailboxReply: boolean,
): Promise<void> {
  try {
    if (sessionId) {
      await sessionManager.addMessageToSession(sessionId, message);
      if (isMailboxReply) publishMailboxWaitMessage(sessionId, message);
    } else {
      await sessionManager.addMessage(message);
    }
  } catch (error) {
    // A reply must reach the original transcript before the continuation runs.
    if (isMailboxReply) throw error;
    logger.error('Failed to save user message:', error);
  }
}
