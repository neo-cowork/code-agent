import { AsyncLocalStorage } from 'node:async_hooks';

const wakeSession = new AsyncLocalStorage<string>();

/** Keep banner context attached to the wake's async work, including event persistence. */
export function withBackgroundCompletionWake<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
  return wakeSession.run(sessionId, run);
}

export function isBackgroundCompletionWake(sessionId: string): boolean {
  return wakeSession.getStore() === sessionId;
}
