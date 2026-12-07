export async function createBackgroundWakeCompletionFallback(
  sessionId: string,
  logger: { info(message: string, meta?: unknown): void; warn(message: string, meta?: unknown): void },
  taskId?: string,
): Promise<(reason: string) => Promise<void>> {
  const { getBackgroundTaskManager } = await import('../session/backgroundTaskManager');
  const manager = getBackgroundTaskManager();
  // TaskManager can dismiss a terminal row when the wake starts. Preserve its
  // ownership for this wake even after that row is removed.
  const alreadySettled = manager.isInBackground(sessionId) && !manager.isTaskRunning(sessionId);
  let attempted = false;
  return async (reason) => {
    if (attempted) return;
    attempted = true;
    const details = { sessionId, ...(taskId === undefined ? {} : { taskId }), reason };
    try {
      const { notifyForegroundTaskComplete } = await import('./backgroundTaskTerminal');
      if (alreadySettled || manager.isInBackground(sessionId)) {
        logger.info('Background wake completion fallback suppressed: background settlement owns notice', details);
        return;
      }
      await notifyForegroundTaskComplete(sessionId, {});
      logger.info('Background wake completion fallback banner', details);
    } catch (error) {
      logger.warn('Background wake completion fallback banner failed', { ...details, error: String(error) });
    }
  };
}
