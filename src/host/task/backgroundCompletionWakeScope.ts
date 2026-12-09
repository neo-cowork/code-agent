import { AsyncLocalStorage } from 'node:async_hooks';

const wakeSession = new AsyncLocalStorage<{ sessionId: string; failed: boolean }>();

/** Keep banner context attached to the wake's async work, including event persistence. */
export function withBackgroundCompletionWake<T>(sessionId: string, run: () => Promise<T>, failed = false): Promise<T> {
  return wakeSession.run({ sessionId, failed }, run);
}

export function isBackgroundCompletionWake(sessionId: string): boolean {
  return wakeSession.getStore()?.sessionId === sessionId;
}


export function didBackgroundCompletionWakeFail(sessionId: string): boolean {
  const wake = wakeSession.getStore();
  return wake?.sessionId === sessionId && wake.failed;
}
