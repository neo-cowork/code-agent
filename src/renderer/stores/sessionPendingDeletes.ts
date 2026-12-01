import { IPC_DOMAINS } from '@shared/ipc';
import { composerDraftStorageKey, removeComposerDraft } from '../components/features/chat/ChatInput/composerDraftStore';
import { notifyProjectSpaceList } from '../services/projectSpaceListEvents';
import { createLogger } from '../utils/logger';
import { useSurfaceExecutionStore } from './surfaceExecutionStore';

const STORAGE_KEY = 'neo.sessionPendingDeletes.v1';
const logger = createLogger('SessionPendingDeletes');
const committingBatches = new Set<Set<string>>();

export function isSessionDeleteInFlight(id: string): boolean {
  for (const batch of committingBatches) {
    if (batch.has(id)) return true;
  }
  return false;
}

export function readPendingDeleteIds(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) throw new Error('Invalid pending session delete record');
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0));
  } catch (error) {
    logger.warn('Failed to read pending session deletes', { reason: String(error) });
    return new Set();
  }
}

function writePendingDeleteIds(ids: Set<string>): void {
  try {
    if (ids.size > 0) globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...ids]));
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch (error) {
    logger.warn('Failed to save pending session deletes', { count: ids.size, reason: String(error) });
  }
}

export function recordPendingDeleteIds(ids: string[]): void {
  writePendingDeleteIds(new Set([...readPendingDeleteIds(), ...ids]));
}

export function forgetPendingDeleteIds(ids: string[]): void {
  const remaining = readPendingDeleteIds();
  for (const id of ids) remaining.delete(id);
  writePendingDeleteIds(remaining);
}

export async function commitPendingDeletes(ids: Iterable<string>): Promise<void> {
  const batch = new Set(ids);
  committingBatches.add(batch);
  try {
    for (const id of batch) {
      try {
        const response = await window.domainAPI?.invoke(IPC_DOMAINS.SESSION, 'delete', { sessionId: id });
        if (!response?.success) {
          throw new Error(response?.error?.message || 'Failed to delete session');
        }
        forgetPendingDeleteIds([id]);
        // The host deletion makes the updated space list available to the sidebar.
        notifyProjectSpaceList('sessions');
        useSurfaceExecutionStore.getState().clearConversation(id);
        removeComposerDraft(composerDraftStorageKey(id, false));
      } catch (error) {
        logger.warn('Failed to commit pending session delete', { id, count: 1, reason: String(error) });
      } finally {
        batch.delete(id);
      }
    }
  } finally {
    committingBatches.delete(batch);
  }
}
