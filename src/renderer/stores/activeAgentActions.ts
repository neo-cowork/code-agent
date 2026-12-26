import { readPersistedExpertIdentity } from '@shared/contract/expertThread';
import type { StoreApi } from 'zustand';
import type { AppState } from './appStoreTypes';
import {
  dropLegacyActiveAgentKey,
  readActiveAgentSessionMap,
  readNextExpertMap,
  writeActiveAgentSessionMap,
  writeNextExpertMap,
} from './activeAgentSessionMap';

type ActiveAgentActions = Pick<AppState,
  | 'setActiveAgentId'
  | 'bindAgentForSession'
  | 'syncActiveAgentForSession'
  | 'clearActiveAgentForSession'
  | 'setActiveAgentForSession'
  | 'consumeNextExpert'
>;

function updateNextExpert(sessionId: string, agentId: string | null) {
  const map = readNextExpertMap();
  if (agentId) map[sessionId] = agentId;
  else delete map[sessionId];
  writeNextExpertMap(map);
}

export function createActiveAgentActions(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
): ActiveAgentActions {
  return {
    setActiveAgentId: (agentId) => {
      const { activeAgentSessionKey: sessionKey, activeAgentOwnerId: owner } = get();
      if (sessionKey && owner) {
        updateNextExpert(sessionKey, agentId === owner ? null : agentId);
        set({ activeAgentId: agentId ?? owner });
        return;
      }
      set({ activeAgentId: agentId });
      if (!sessionKey) return; // draft：仅内存，会话创建时经 inheritCurrent 落盘
      const map = readActiveAgentSessionMap();
      if (agentId) map[sessionKey] = agentId;
      else delete map[sessionKey];
      writeActiveAgentSessionMap(map);
    },
    bindAgentForSession: (sessionId, agentId) => {
      const map = readActiveAgentSessionMap();
      map[sessionId] = agentId;
      writeActiveAgentSessionMap(map);
      set({ activeAgentId: agentId });
    },
    syncActiveAgentForSession: (sessionId, opts) => {
      dropLegacyActiveAgentKey();
      if (!sessionId) {
        set({ activeAgentSessionKey: null, activeAgentId: null, activeAgentOwnerId: null });
        return;
      }
      // Composer hydration follows the host sync without repeating its metadata.
      if (!opts && get().activeAgentSessionKey === sessionId) return;
      const map = readActiveAgentSessionMap(sessionId, opts?.metadata);
      if (opts?.inheritCurrent) {
        const draftSelection = get().activeAgentId;
        if (draftSelection && !map[sessionId]) {
          map[sessionId] = draftSelection;
          writeActiveAgentSessionMap(map);
        }
      }
      const owner = readPersistedExpertIdentity(opts?.metadata)?.roleId ?? null;
      const next = owner ? readNextExpertMap()[sessionId] : undefined;
      set({ activeAgentSessionKey: sessionId, activeAgentId: next ?? map[sessionId] ?? null, activeAgentOwnerId: owner });
    },
    clearActiveAgentForSession: (sessionId, opts) => {
      // A delayed routing event must match the pending guest, not the cached owner.
      if (opts?.onlyIfAgentId && readNextExpertMap()[sessionId]) {
        get().consumeNextExpert(sessionId, opts.onlyIfAgentId);
        return;
      }
      const map = readActiveAgentSessionMap();
      if (sessionId in map) {
        if (opts?.onlyIfAgentId && map[sessionId] !== opts.onlyIfAgentId) return;
        delete map[sessionId];
        writeActiveAgentSessionMap(map);
      }
      updateNextExpert(sessionId, null);
      if (get().activeAgentSessionKey === sessionId) {
        set({ activeAgentId: null, activeAgentOwnerId: null });
      }
    },
    setActiveAgentForSession: (sessionKey, agentId) => {
      if (sessionKey) {
        const map = readActiveAgentSessionMap();
        if (agentId) map[sessionKey] = agentId;
        else delete map[sessionKey];
        writeActiveAgentSessionMap(map);
      }
      if (get().activeAgentSessionKey === sessionKey) {
        set({ activeAgentId: agentId });
      }
    },
    consumeNextExpert: (sessionId, agentId) => {
      if (!agentId || readNextExpertMap()[sessionId] !== agentId) return;
      updateNextExpert(sessionId, null);
      const state = get();
      if (state.activeAgentSessionKey === sessionId) {
        set({ activeAgentId: state.activeAgentOwnerId });
      }
    },
  };
}
