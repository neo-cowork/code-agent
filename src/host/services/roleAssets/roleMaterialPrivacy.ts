import { AsyncLocalStorage } from 'node:async_hooks';
import { markRoleText } from '../../security/roleTextScope';
import { createLogger } from '../infra/logger';
import { hasMaterialReads } from './roleMaterialPaths';

const logger = createLogger('RoleMaterialPrivacy');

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
      used = !session || hasMaterialReads(session.messages);
    } catch (error) {
      // Do not copy unverifiable prior output into durable shared memory.
      logger.warn('Resumed wake history is unreadable; treating it as based on role materials', {
        sessionId, error: error instanceof Error ? error.message : String(error),
      });
      used = true;
    }
  }
  return wake.run({ used }, run);
}

export function markMaterialRead(): void {
  const state = wake.getStore();
  if (state) state.used = true;
  markRoleText();
}

export function usedMaterialsDuringWake(): boolean {
  return wake.getStore()?.used === true;
}
