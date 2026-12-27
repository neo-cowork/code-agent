import type { ExpertHomeRequest } from '../../../shared/contract/expertThread';
import { expertHomeLinks, latestVisibleUserMessages, listExpertRosterCandidates, resolveExpertHome } from '../core/repositories/expertHomes';
import { getAuthService } from '../auth/authService';
import { getDatabase } from '../core';
import type { SessionManager } from './sessionManager';

function connection() {
  const db = getDatabase().getDb();
  if (!db) throw new Error('DATABASE_UNAVAILABLE');
  return db;
}

export function resolveHome(manager: SessionManager, owner: string | null, request: ExpertHomeRequest, scheduled = false) {
  return resolveExpertHome(connection(), owner, request, async options => {
    const { resolveSessionDefaultModelConfig } = await import('../core/sessionDefaults');
    const { withSettingsPermissionDefault } = await import('../../permissions/modes');
    const input = { ...options, modelConfig: resolveSessionDefaultModelConfig() };
    return manager.createSession(scheduled ? withSettingsPermissionDefault(input) : input);
  });
}

export function listHomeLinks(owner: string | null, id: string, busy: (id: string) => boolean) {
  return expertHomeLinks(connection(), owner, id, busy);
}

export function listCurrentOwnerRosterCandidates() {
  const owner = getAuthService().getCurrentUser()?.id ?? null;
  return listExpertRosterCandidates(connection(), owner);
}

export function readLatestVisibleUserMessages(sessionIds: readonly string[]) {
  return latestVisibleUserMessages(connection(), sessionIds);
}
