import { getWakeService } from './wakeService';
import { getSessionManager } from '../infra/sessionManager';
import { generateMessageId } from '../../../shared/utils/id';
import { timeWakesCancelledNote } from '../../../shared/i18n/wakeUserReturn';
import type { Message } from '../../../shared/contract';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { createLogger } from '../infra/logger';
import type { AgentRunOptions } from '../../research/types';

const logger = createLogger('WakeUserReturn');

/**
 * Ordinary messages (AgentOrchestrator and the /api/run main chain) and in-flight user
 * redirects pass through this boundary. Returns the persisted session note when a timed
 * wake was cancelled, so a caller with a live stream can show it right away.
 */
export async function cancelTimeWakesOnUserReturn(
  sessionId: string,
  options?: Pick<AgentRunOptions, 'inputSource' | 'historyVisibility' | 'inputHistoryVisibility'>,
): Promise<Message | undefined> {
  if (options?.inputSource === 'automation' || options?.historyVisibility === 'meta'
    || options?.inputHistoryVisibility === 'meta') return undefined;
  try {
    const count = getWakeService().cancelForSession(sessionId, 'time');
    if (count === 0) return undefined;
    const note: Message = {
      id: generateMessageId(), role: 'system', timestamp: Date.now(),
      content: timeWakesCancelledNote(getHostUiLocale(), count),
    };
    await getSessionManager().addMessageToSession(sessionId, note);
    return note;
  } catch (error) {
    logger.warn('Failed to cancel or record time wakes on user return', { sessionId, error });
    return undefined;
  }
}
