import { AsyncLocalStorage } from 'node:async_hooks';

const stops = new AsyncLocalStorage<AbortSignal>();

/**
 * Runs a write so that the user's Stop also ends a script that still waits for a macOS permission dialog. Otherwise
 * allowing access after Stop would let the write go through.
 */
export function stoppableWhileWaiting<T>(stop: AbortSignal, write: () => Promise<T>): Promise<T> {
  return stops.run(stop, write);
}

export function currentWaitStop(): AbortSignal | undefined {
  return stops.getStore();
}
