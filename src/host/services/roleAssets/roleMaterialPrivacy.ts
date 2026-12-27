import { AsyncLocalStorage } from 'node:async_hooks';
import { isRoleMaterialRead } from './roleMaterialPaths';

// Keep the flag on the automation's async chain. A wake can write its own
// history after the agent loop and its tool context have already finished.
const wake = new AsyncLocalStorage<{ used: boolean }>();

export async function withMaterialReadTracking<T>(sessionId: string, resuming: boolean, run: () => Promise<T>): Promise<T> {
  let used = false;
  if (resuming) {
    // A resumed run may already have read material before it was paused.
    try {
      const { getSessionManager } = await import('../infra/sessionManager');
      const session = await getSessionManager().getSession(sessionId);
      used = !session || session.messages.some(message => message.toolCalls?.some(isRoleMaterialRead));
    } catch {
      // Do not copy unverifiable prior output into durable shared memory.
      used = true;
    }
  }
  return wake.run({ used }, run);
}

export function markMaterialRead(): void {
  const state = wake.getStore();
  if (state) state.used = true;
}

export function usedMaterialsDuringWake(): boolean {
  return wake.getStore()?.used === true;
}
