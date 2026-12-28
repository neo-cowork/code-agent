import { AsyncLocalStorage } from 'node:async_hooks';
import { hasMaterialReads } from './roleMaterialPaths';

// Keep the flag on the automation's async chain. A wake can write its own
// history after the agent loop and its tool context have already finished.
const wake = new AsyncLocalStorage<{ used: boolean }>();

// One entry per running tool call. A program or a delegated role reads material inside another call,
// so a read also marks every call around it.
interface MaterialReadScope { used: boolean; outer?: MaterialReadScope }
const toolCall = new AsyncLocalStorage<MaterialReadScope>();

export async function withMaterialReadTracking<T>(sessionId: string, resuming: boolean, run: () => Promise<T>): Promise<T> {
  let used = false;
  if (resuming) {
    // A resumed run may already have read material before it was paused.
    try {
      const { getSessionManager } = await import('../infra/sessionManager');
      const session = await getSessionManager().getSession(sessionId);
      used = !session || hasMaterialReads(session.messages);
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
  for (let scope = toolCall.getStore(); scope; scope = scope.outer) scope.used = true;
}

/** Run one tool call and report whether it, or anything it started and awaited, read role material. */
export async function observeMaterialRead<T>(run: () => Promise<T>): Promise<{ value: T; read: boolean }> {
  const scope: MaterialReadScope = { used: false, outer: toolCall.getStore() };
  const value = await toolCall.run(scope, run);
  return { value, read: scope.used };
}

export function usedMaterialsDuringWake(): boolean {
  return wake.getStore()?.used === true;
}
