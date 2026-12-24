import { parallelWakeOutcome } from '../session/backgroundSettlementHold';
import { taskNoticeMark } from '../services/infra/taskNoticeMarks';

interface NoticeLogger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
}

// Command-center children whose completion banner was handed to the parent's wake, with the
// session's notice mark at that moment. Spawned helpers keep their mark on the registry entry.
const withheldBySessionTask = new Map<string, {
  sessionId: string;
  mark: number;
  inherited: Map<string, string>;
  inheritedIds: Set<string>;
}>();
const takenHelperIdsByTask = new Map<string, Set<string>>();

/** The helper's completion banner now belongs to the wake that will report it. */
export function withholdHelperCompletionNotice(sessionId: string, taskId: string): void {
  const existing = withheldBySessionTask.get(taskId);
  const inherited = existing?.inherited ?? new Map<string, string>();
  const inheritedIds = existing?.inheritedIds ?? new Set<string>();
  withheldBySessionTask.set(taskId, { sessionId, mark: taskNoticeMark(sessionId), inherited, inheritedIds });
}

/** A newer wake replaced this one, so it also inherits the withheld banner. */
export function moveWithheldCompletionNotice(fromTaskId: string, toTaskId: string, completedName?: string): void {
  const from = withheldBySessionTask.get(fromTaskId);
  if (!from || fromTaskId === toTaskId) return;
  withheldBySessionTask.delete(fromTaskId);
  const to = withheldBySessionTask.get(toTaskId);
  const inherited = from.inherited;
  const inheritedIds = new Set<string>([...from.inheritedIds, fromTaskId, ...(to?.inheritedIds ?? [])]);
  if (completedName !== undefined) inherited.set(fromTaskId, completedName);
  for (const [id, name] of to?.inherited ?? []) inherited.set(id, name);
  inherited.delete(toTaskId);
  inheritedIds.delete(toTaskId);
  withheldBySessionTask.set(toTaskId, {
    sessionId: from.sessionId, mark: Math.max(from.mark, to?.mark ?? from.mark), inherited, inheritedIds,
  });
}

/** Read the report's helpers without consuming the mark needed for fallback settlement. */
export function reportedCompletionHelpers(sessionId: string, taskId: string, shortName: string) {
  const withheld = withheldBySessionTask.get(taskId);
  const helpers = new Map(parallelWakeOutcome(sessionId, taskId)?.deferredHelpers);
  if (withheld?.sessionId === sessionId) {
    for (const [id, name] of withheld.inherited) helpers.set(id, name);
  }
  helpers.set(taskId, shortName);
  return Array.from(helpers, ([id, name]) => ({ id, name }));
}

export function takeWithheldCompletionNoticeMarks(sessionId: string, taskId: string): number[] {
  const withheld = withheldBySessionTask.get(taskId);
  if (withheld?.sessionId !== sessionId) return [];
  withheldBySessionTask.delete(taskId);
  takenHelperIdsByTask.set(taskId, new Set<string>([taskId, ...withheld.inheritedIds]));
  return [withheld.mark];
}

/**
 * Ends a wake's ownership of the helper banners it took. Notices already underway may still
 * reach the notification service, so they finish first. A fallback goes out only when no
 * task notice for the session arrived after the newest mark.
 */
export async function settleWakeCompletionNotice(input: {
  sessionId: string;
  marks: readonly number[];
  reason: string;
  logger: NoticeLogger;
  taskId?: string;
  whenAgentEventsSettled?: () => Promise<void>;
}): Promise<void> {
  const { sessionId, marks, reason, logger, taskId } = input;
  const ignoreChildIds = taskId ? takenHelperIdsByTask.get(taskId) : undefined;
  if (taskId) takenHelperIdsByTask.delete(taskId);
  const parallelMark = taskId ? parallelWakeOutcome(sessionId, taskId)?.noticeMark : undefined;
  if (marks.length === 0 && parallelMark === undefined) return;
  const details = { sessionId, ...(taskId === undefined ? {} : { taskId }), reason };
  try {
    await input.whenAgentEventsSettled?.();
    const { getBackgroundTaskManager } = await import('../session/backgroundTaskManager');
    await getBackgroundTaskManager().whenNoticesSettled(sessionId);
    if (taskNoticeMark(sessionId) > Math.max(parallelMark ?? -1, ...marks)) {
      logger.info('Background wake completion notice already sent', details);
      return;
    }
    const group = parallelWakeOutcome(sessionId, taskId);
    if (group?.deferNotice) return;
    const { notifyForegroundTaskComplete } = await import('./backgroundTaskTerminal');
    await notifyForegroundTaskComplete(
      sessionId,
      group?.failed
        ? { succeeded: false, summary: group.failureSummary, fromWake: true, ignoreChildIds }
        : { fromWake: true, ignoreChildIds },
    );
    logger.info('Background wake completion fallback banner', details);
  } catch (error) {
    logger.warn('Background wake completion fallback banner failed', { ...details, error: String(error) });
  }
}
