import { AsyncLocalStorage } from 'node:async_hooks';

type ReportedHelper = { id: string; name?: string };

const wakeSession = new AsyncLocalStorage<{ sessionId: string; failed: boolean; taskId?: string; failureNotified?: boolean; helpers?: ReportedHelper[]; outputsMissing?: boolean; producedPaths?: readonly string[] }>();

/**
 * Keep banner context attached to the wake's async work, including event persistence.
 * `outputsMissing`: the task ended, but files the user asked for are not on disk yet.
 * `producedPaths`: the files the task itself recorded as its deliverables.
 */
export function withBackgroundCompletionWake<T>(sessionId: string, run: () => Promise<T>, failed = false, taskId?: string, helpers?: ReportedHelper[], outputsMissing = false, producedPaths?: readonly string[]): Promise<T> {
  return wakeSession.run({ sessionId, failed, taskId, helpers, outputsMissing, producedPaths }, run);
}

export function backgroundWakeForSession(sessionId: string) {
  const wake = wakeSession.getStore();
  return wake?.sessionId === sessionId ? wake : undefined;
}

export function isBackgroundCompletionWake(sessionId: string): boolean {
  return wakeSession.getStore()?.sessionId === sessionId;
}


export function didBackgroundCompletionWakeFail(sessionId: string): boolean {
  const wake = wakeSession.getStore();
  return wake?.sessionId === sessionId && wake.failed;
}
