import type { Message } from '../../../shared/contract';
import { BROWSER_CAPACITY_WAIT_REPLY } from '../../../shared/constants/circuitBreaker';
import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { formatDeleteCompleteReply } from '../../../shared/i18n/deleteIncomplete';
import { formatPptComposedReply } from '../../../shared/i18n/pptComposedReply';
import { browserFormReply } from '../../../shared/i18n/sessionTaskDeliveryFailure';
import { getReapedSystemPromptReply } from '../../../shared/i18n/sessionTaskSlot';
import { stripCardToolCallMarkup } from '../../../shared/modelMarkupStrip';
import { withTurnCorrelation } from '../../session/assistantCorrelation';
import { normalizeBackgroundTaskReportText } from './backgroundTaskReportCleanup';
import { composedDeck } from './pptSample';
import type { SessionCommandTask } from './sessionCommandCenter';
import { readTaskUnconfirmedWriteOutcome } from './sessionTaskOutcomeFields';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';

export interface FixedWakeReplyTarget {
  deliverForegroundReply(sessionId: string, message: Message): Promise<void>;
}

/**
 * Deterministic foreground replies for terminal outcomes that must not be
 * paraphrased or contradicted by a second wake model turn.
 */
export async function tryDeliverFixedForegroundWakeReply(input: {
  manager: FixedWakeReplyTarget;
  sessionId: string;
  task: SessionCommandTask;
  status: 'completed' | 'failed';
  resolveReplyLocale: () => 'zh' | 'en';
  logger: { info(message: string, details?: unknown): void };
}): Promise<boolean> {
  const { manager, sessionId, task, status, resolveReplyLocale, logger } = input;
  const correlation = task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {};

  if (task.desktopVerification === 'unverified') {
    const warning = desktopVerification[resolveSessionTaskResultLocale()].explanation;
    const report = normalizeBackgroundTaskReportText(
      stripCardToolCallMarkup(task.resultDisplayText ?? task.detail ?? ''),
      task.workspaceScope?.primaryRoot,
    );
    await manager.deliverForegroundReply(sessionId, {
      id: `session-desktop-check-${task.id}`,
      role: 'assistant',
      content: report?.startsWith(warning) ? report : [warning, status === 'failed' && report].filter(Boolean).join('\n\n'),
      timestamp: Date.now(),
      metadata: {
        desktopVerification: task.desktopVerification,
        ...(task.parentTurnId ? withTurnCorrelation(undefined, task.parentTurnId) : {}),
      },
    });
    return true;
  }

  if (status === 'failed' && readTaskUnconfirmedWriteOutcome(task) && !task.leftoverPaths && !task.verdict) {
    const content = normalizeBackgroundTaskReportText(
      stripCardToolCallMarkup(task.resultDisplayText ?? task.detail ?? ''),
      task.workspaceScope?.primaryRoot,
    );
    if (content) {
      await manager.deliverForegroundReply(sessionId, {
        id: `session-write-unconfirmed-${task.id}`,
        role: 'assistant',
        content,
        timestamp: Date.now(),
        ...correlation,
      });
      return true;
    }
  }

  if (status === 'failed' && task.browserFormInterrupted && task.browserFormReceipt && !task.leftoverPaths) {
    const content = browserFormReply[resolveReplyLocale()][task.browserFormReceipt];
    await manager.deliverForegroundReply(sessionId, {
      id: `session-form-receipt-${task.id}`,
      role: 'assistant',
      content,
      timestamp: Date.now(),
      ...correlation,
    });
    return true;
  }

  if (status === 'failed' && (task.verdict === 'browser_capacity' || task.reapedAtSystemPrompt)) {
    const locale = resolveReplyLocale();
    const capacity = task.verdict === 'browser_capacity';
    await manager.deliverForegroundReply(sessionId, {
      id: capacity ? `session-browser-capacity-${task.id}` : `session-reaped-system-prompt-${task.id}`,
      role: 'assistant',
      content: capacity ? BROWSER_CAPACITY_WAIT_REPLY[locale] : getReapedSystemPromptReply(locale),
      timestamp: Date.now(),
      ...correlation,
    });
    return true;
  }

  if (
    status === 'completed'
    && task.deletedTargetBasenames?.length
    && !task.deliverableArtifacts?.length
    && !task.userInputCount
  ) {
    const locale = resolveReplyLocale();
    const content = formatDeleteCompleteReply(locale, task.deletedTargetBasenames);
    task.resultDisplayText = content;
    await manager.deliverForegroundReply(sessionId, {
      id: `session-delete-complete-${task.id}`,
      role: 'assistant',
      content,
      timestamp: Date.now(),
      ...correlation,
    });
    return true;
  }

  // The foreground still holds its drafted file name and page list: the host states what the delivered deck holds.
  const deck = status === 'completed' ? await composedDeck(task) : undefined;
  if (deck) {
    await manager.deliverForegroundReply(sessionId, {
      id: `session-ppt-composed-${task.id}`,
      role: 'assistant',
      content: formatPptComposedReply(resolveReplyLocale(), deck),
      timestamp: Date.now(),
      ...correlation,
    });
    logger.info('Foreground wake delivered the composed PPT', { sessionId, taskId: task.id, slides: deck.titles.length });
    return true;
  }

  return false;
}
