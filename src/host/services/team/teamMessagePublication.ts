import { readFileSync } from 'node:fs';
import type { AgentEvent, Message } from '@shared/contract';
import { TEAM_NOTICE_UNSAVED, type TeamUnsavedCode } from '@shared/constants/teamCheck';
import { IPC_CHANNELS } from '@shared/ipc';
import { classifyAgentError } from '@shared/utils/agentErrorClassification';
import { broadcastToRenderer } from '../../platform';
import { envelopeRendererAgentEvent } from '../../protocol/rendererAgentStreamCursor';
import { createLogger } from '../infra/logger';
import { getSessionManager } from '../infra/sessionManager';
import { getLibraryService } from '../library/libraryService';
import { generateMessageId } from '../../../shared/utils/id';

const logger = createLogger('TeamMessagePublication');

/** What the conversation holds after a team settles: the saved message, or why it is missing. */
type TeamPublication = { message: Message; unsaved?: undefined } | { message?: undefined; unsaved: TeamUnsavedCode };

export function emitRendererAgentEvent(sessionId: string, event: AgentEvent): void {
  broadcastToRenderer(IPC_CHANNELS.AGENT_EVENT, envelopeRendererAgentEvent(sessionId, event));
}

async function saveAssistantMessage(sessionId: string, content: string, metadata?: Message['metadata']): Promise<Message> {
  const messageId = generateMessageId();
  const message: Message = {
    id: messageId,
    role: 'assistant',
    content,
    timestamp: Date.now(),
    metadata: { ...metadata, correlation: { turnId: messageId } },
  };
  await getSessionManager().addMessageToSession(sessionId, message);
  return message;
}

/** Save text to the library, then confirm the saved file opens with exactly that text. */
export function archiveReadable(entry: Parameters<ReturnType<typeof getLibraryService>['archiveText']>[0],
  onVerified?: (itemId: string) => void): boolean {
  let stage = 'archive';
  let reason = 'content_changed';
  try {
    const item = getLibraryService().archiveText(entry);
    stage = 'reopen';
    if (readFileSync(item.pathOrUri).equals(Buffer.from(entry.text))) {
      onVerified?.(item.id);
      return true;
    }
  } catch (error) {
    // The message can carry a full path, so keep only the code or the error type.
    reason = (error as NodeJS.ErrnoException | undefined)?.code ?? (error instanceof Error ? error.name : 'unknown');
  }
  logger.warn('Team text is not readable in the library', { sessionId: entry.sourceSessionId, stage, reason });
  return false;
}

/**
 * Save the team's closing message. The text is written at most once, so a write that failed
 * late can never put the conclusion in the conversation twice. If it is rejected, leave a
 * failure card for the next load where possible. emitTeamPublication shows the live one.
 * onRejected says which card is true, after keeping a readable copy elsewhere if there is one.
 */
export async function publishTeamMessage(
  sessionId: string,
  content: string,
  onRejected: () => TeamUnsavedCode = () => TEAM_NOTICE_UNSAVED,
): Promise<TeamPublication> {
  try {
    return { message: await saveAssistantMessage(sessionId, content) };
  } catch (error) {
    logger.warn('Failed to save team closing message', {
      sessionId, error: error instanceof Error ? error.message : String(error),
    });
  }
  const unsaved = onRejected();
  const agentError = classifyAgentError({ code: unsaved, message: unsaved });
  if (agentError) {
    await saveAssistantMessage(sessionId, '', { agentError }).catch((error: unknown) => {
      logger.warn('Failed to save team failure card', {
        sessionId, unsaved, error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return { unsaved };
}

export function emitTeamPublication(sessionId: string, publication: TeamPublication): void {
  if (publication.message) {
    const { message } = publication;
    emitRendererAgentEvent(sessionId, { type: 'turn_start', data: { turnId: message.id, iteration: 1 } });
    emitRendererAgentEvent(sessionId, { type: 'message', data: message });
    return;
  }
  // Stable code only. The renderer owns the wording.
  emitRendererAgentEvent(sessionId, { type: 'error', data: { code: publication.unsaved, message: publication.unsaved } });
}
