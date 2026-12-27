import type { SubagentResultImage } from '../../shared/contract/subagentResultImage';
import { AsyncLocalStorage } from 'node:async_hooks';

type ReportedHelper = { id: string; name?: string };

const wakeSession = new AsyncLocalStorage<{ sessionId: string; failed: boolean; taskId?: string; failureNotified?: boolean; helpers?: ReportedHelper[]; undelivered?: readonly string[]; onlyHostWarned?: boolean; images?: SubagentResultImage[] }>();

/**
 * Keep banner context attached to the wake's async work, including event persistence.
 * `undelivered`: files the user asked for that are still missing although the task ended.
 * `onlyHostWarned`: the report broke off without a word, and the host named the missing files in its place.
 */
export function withBackgroundCompletionWake<T>(sessionId: string, run: () => Promise<T>, failed = false, taskId?: string, helpers?: ReportedHelper[], undelivered?: readonly string[], images?: SubagentResultImage[]): Promise<T> {
  return wakeSession.run({ sessionId, failed, taskId, helpers, undelivered, images }, run);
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
