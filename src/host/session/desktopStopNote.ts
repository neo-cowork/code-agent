/**
 * The user took the computer back while Neo was operating it (double Esc or the real mouse).
 *
 * The stop itself is the ordinary Stop. What the model must additionally know is kept as one
 * hidden row in the conversation, so it survives a restart, and is put in front of the next
 * request. Hidden rows never enter model history on their own.
 */
import type { Message } from '../../shared/contract';
import { generateMessageId } from '../../shared/utils/id';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';

const logger = createLogger('DesktopStopNote');

/** Rows a cancelled run may still append behind the note stay well below this. */
const LOOKBACK_ROWS = 50;

const NOTE = [
  '<computer_use_stopped>',
  'The user stopped you while you were operating their computer and took the computer back. The last desktop task was cut off and is not finished.',
  'Do not retry it and do not continue operating the computer on your own. Tell the user it was stopped because they stopped it, and ask what they want to do next.',
  'Operate the computer again only if the user clearly asks for it in <user_request>.',
  '</computer_use_stopped>',
].join('\n');

interface CurrentRequest {
  messageId?: string;
  text?: string;
}

function isCurrentRequest(message: Message, current: CurrentRequest): boolean {
  if (current.messageId) return message.id === current.messageId;
  return current.text !== undefined && message.content === current.text;
}

/** The note no user message has answered yet. The request being built is already stored and does not count. */
function findPendingNote(sessionId: string, current: CurrentRequest): Message | undefined {
  const rows = getDatabase().getRecentMessages(sessionId, LOOKBACK_ROWS);
  let currentSkipped = false;
  for (const row of rows.reverse()) {
    if (row.metadata?.computerUseStopped) return row;
    if (row.role !== 'user' || row.isMeta) continue;
    if (currentSkipped || !isCurrentRequest(row, current)) return undefined;
    currentSkipped = true;
  }
  return undefined;
}

/** Stores the note once per stop. A failed write is logged: the stop has already happened. */
export async function recordDesktopStop(sessionId: string): Promise<void> {
  try {
    if (findPendingNote(sessionId, {})) return;
    await getSessionManager().addMessageToSession(sessionId, {
      id: generateMessageId(),
      role: 'system',
      content: NOTE,
      timestamp: Date.now(),
      isMeta: true,
      metadata: { computerUseStopped: true },
    });
  } catch (error) {
    logger.warn('The stop note was not stored', { sessionId, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Text for the request that follows an emergency stop, or null for every other request. */
export function buildDesktopStopNotice(sessionId: string | null | undefined, current: CurrentRequest): string | null {
  if (!sessionId) return null;
  try {
    return findPendingNote(sessionId, current)?.content ?? null;
  } catch (error) {
    logger.warn('The stop note could not be read', { sessionId, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
