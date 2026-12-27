import type { Task } from '@shared/contract/backgroundTask';
import { isTerminalTaskStatus } from '@shared/contract/backgroundTask';
import {
  readPersistedExpertThread,
  type ExpertRosterActivity,
  type ExpertRosterChat,
  type ExpertRosterChatKind,
} from '@shared/contract/expertThread';
import { isNeoTaskFolderPath } from '@shared/utils/neoTaskFolderPath';
import type { UserQuestionRequest } from '@shared/contract';
import type { SessionWithMeta } from '../../../stores/sessionStore';
import {
  getSessionWaitingDetail,
  type SessionPermissionNeedsInputState,
} from '../../../utils/sessionNeedsInput';
import {
  getSidebarGroupKeyForSession,
  UNCATEGORIZED_WORKSPACE_KEY,
} from '../../../utils/workspaceGrouping';
import {
  composerDraftStorageKey,
  readComposerDraftEntry,
} from '../chat/ChatInput/composerDraftStore';

export const ROSTER_EXPANDED_LIMIT = 5;
const FOLDED_GROUPS_STORAGE_KEY = 'roster.foldedGroups';

interface ResolvedRosterChat extends ExpertRosterChat {
  hasDraft: boolean;
}

export interface ExpertRosterSummary {
  waitingCount: number;
  running: boolean;
  primaryChats: ResolvedRosterChat[];
  quietSideChats: ResolvedRosterChat[];
  allChats: ResolvedRosterChat[];
}

export interface LiveRosterSources {
  sessions: readonly SessionWithMeta[];
  runningSessionIds: ReadonlySet<string>;
  sessionStates: Readonly<Record<string, { status?: string } | undefined>>;
  permissionState: SessionPermissionNeedsInputState;
  backgroundTasks: readonly Task[];
  pendingUserQuestionsBySessionId: Map<string, readonly UserQuestionRequest[]>;
  answeredLocallyIds?: ReadonlySet<string>;
}

function readRoleFromSession(session: SessionWithMeta): { roleId: string; kind: ExpertRosterChatKind } | null {
  const thread = readPersistedExpertThread(session.metadata);
  if (thread) return { roleId: thread.roleId, kind: 'home' };

  const side = session.metadata?.expertSide;
  if (side && typeof side === 'object' && !Array.isArray(side)) {
    const rec = side as Record<string, unknown>;
    if (typeof rec.homeId === 'string' && rec.homeId && typeof rec.roleId === 'string' && rec.roleId) {
      return { roleId: rec.roleId, kind: 'side' };
    }
  }

  const originMeta = session.origin?.metadata;
  if (originMeta && typeof originMeta === 'object' && !Array.isArray(originMeta)) {
    const roleId = (originMeta as Record<string, unknown>).roleId;
    if (typeof roleId === 'string' && roleId) {
      return { roleId, kind: 'wake' };
    }
  }

  return null;
}

function toExpertWorkspaceKey(session: SessionWithMeta): string {
  const raw = getSidebarGroupKeyForSession(session);
  if (raw === UNCATEGORIZED_WORKSPACE_KEY) return 'quick';
  if (raw.startsWith('project:')) return raw;
  return `path:${raw}`;
}

function nonPlannedDirKey(session: SessionWithMeta): string | null {
  const dir = session.workingDirectory?.trim();
  if (!dir || isNeoTaskFolderPath(dir)) return null;
  return `path:${dir}`;
}

function chatPriority(chat: ResolvedRosterChat): number {
  if (chat.waiting) return 0;
  if (chat.busy) return 1;
  return 2;
}

function compareRosterChats(a: ResolvedRosterChat, b: ResolvedRosterChat): number {
  const tierDiff = chatPriority(a) - chatPriority(b);
  if (tierDiff !== 0) return tierDiff;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  return a.sessionId.localeCompare(b.sessionId);
}

export function collectLiveWaitingSessionIds(sources: LiveRosterSources): Set<string> {
  const ids = new Set<string>();
  const durableWaitingApprovalSessionIds = new Set(
    sources.sessions.filter((s) => s.durableWaitingInput === true).map((s) => s.id),
  );
  const needsInputSources = {
    permissionState: sources.permissionState,
    backgroundTasks: sources.backgroundTasks,
    pendingUserQuestionsBySessionId: sources.pendingUserQuestionsBySessionId,
    durableWaitingApprovalSessionIds,
  };

  const candidates = new Set<string>(durableWaitingApprovalSessionIds);
  if (sources.permissionState.pendingPermissionSessionId) {
    candidates.add(sources.permissionState.pendingPermissionSessionId);
  }
  if (sources.permissionState.queuedPermissionRequests) {
    for (const sid of Object.keys(sources.permissionState.queuedPermissionRequests)) {
      candidates.add(sid);
    }
  }
  for (const sid of sources.pendingUserQuestionsBySessionId.keys()) {
    candidates.add(sid);
  }
  for (const task of sources.backgroundTasks) {
    if (task.sessionId && task.status === 'waiting_input') {
      candidates.add(task.sessionId);
    }
  }

  for (const sid of candidates) {
    if (getSessionWaitingDetail(sid, needsInputSources) !== undefined) {
      ids.add(sid);
    }
  }
  return ids;
}

/**
 * Changes whenever a chat starts, stops or parks according to the task stores, so the page
 * re-reads the host snapshot. Progress updates of a running task do not change it.
 */
export function rosterActivityRefreshKey(sources: Pick<LiveRosterSources, 'sessionStates' | 'backgroundTasks'>): string {
  const marks = new Set<string>();
  for (const [sessionId, state] of Object.entries(sources.sessionStates)) {
    if (state?.status && state.status !== 'idle') marks.add(`${sessionId}:${state.status}`);
  }
  for (const task of sources.backgroundTasks) {
    if (task.sessionId && !isTerminalTaskStatus(task.status)) {
      marks.add(`${task.sessionId}:task:${task.status === 'waiting_input'}`);
    }
  }
  return [...marks].sort().join('|');
}

export function buildExpertRosterSummaries(
  hostActivity: ExpertRosterActivity | null,
  sources: LiveRosterSources,
  liveWaitingIds: ReadonlySet<string>,
): Map<string, ExpertRosterSummary> {
  const sessionById = new Map<string, SessionWithMeta>();
  for (const session of sources.sessions) {
    sessionById.set(session.id, session);
  }

  const activeBgSessionIds = new Set<string>();
  for (const task of sources.backgroundTasks) {
    if (task.sessionId && !isTerminalTaskStatus(task.status)) {
      activeBgSessionIds.add(task.sessionId);
    }
  }

  const byRole = new Map<string, Map<string, ResolvedRosterChat>>();
  const ensureRoleMap = (roleId: string) => {
    let map = byRole.get(roleId);
    if (!map) {
      map = new Map<string, ResolvedRosterChat>();
      byRole.set(roleId, map);
    }
    return map;
  };

  const boundWorkspacesByRole = new Map<string, Set<string>>();
  const recordBoundWorkspace = (roleId: string, key: string) => {
    let keys = boundWorkspacesByRole.get(roleId);
    if (!keys) {
      keys = new Set<string>();
      boundWorkspacesByRole.set(roleId, keys);
    }
    keys.add(key);
  };

  const resolveFlags = (sessionId: string, hostBusy: boolean, hostWaiting: boolean) => {
    const loaded = sessionById.get(sessionId);
    const taskState = sources.sessionStates[sessionId];
    const rendererBusy = sources.runningSessionIds.has(sessionId)
      || loaded?.status === 'running'
      || (taskState?.status !== undefined && taskState.status !== 'idle' && taskState.status !== 'error')
      || activeBgSessionIds.has(sessionId);
    const liveWaiting = liveWaitingIds.has(sessionId);
    const answeredLocally = sources.answeredLocallyIds?.has(sessionId) ?? false;
    const waiting = liveWaiting || (hostWaiting && !answeredLocally);
    const busy = hostBusy || rendererBusy;
    const hasDraft = Boolean(readComposerDraftEntry(composerDraftStorageKey(sessionId, false)));
    return { busy, waiting, hasDraft };
  };

  if (hostActivity) {
    for (const [roleId, chats] of Object.entries(hostActivity)) {
      const roleMap = ensureRoleMap(roleId);
      for (const chat of chats) {
        if (chat.kind === 'home' && chat.bound) {
          if (chat.workspaceKey) recordBoundWorkspace(roleId, chat.workspaceKey);
          const loadedBound = sessionById.get(chat.sessionId);
          if (loadedBound) {
            recordBoundWorkspace(roleId, toExpertWorkspaceKey(loadedBound));
            const dirKey = nonPlannedDirKey(loadedBound);
            if (dirKey) recordBoundWorkspace(roleId, dirKey);
          }
        }
        const flags = resolveFlags(chat.sessionId, chat.busy, chat.waiting);
        if (chat.kind === 'wake' && !flags.busy && !flags.waiting) continue;
        if (chat.kind === 'other' && !flags.busy && !flags.waiting && !flags.hasDraft) continue;
        roleMap.set(chat.sessionId, {
          ...chat,
          ...flags,
        });
      }
    }
  }

  // Merge live renderer sessions not yet in host snapshot (e.g. freshly started or store-only updates)
  for (const session of sources.sessions) {
    if (session.status === 'archived') continue;
    const identity = readRoleFromSession(session);
    if (!identity) continue;
    const roleMap = ensureRoleMap(identity.roleId);
    if (roleMap.has(session.id)) continue;
    const flags = resolveFlags(session.id, false, false);
    let kind: ExpertRosterChatKind = identity.kind;
    if (kind === 'home') {
      const boundKeys = boundWorkspacesByRole.get(identity.roleId);
      if (boundKeys) {
        const wsKey = toExpertWorkspaceKey(session);
        const dirKey = nonPlannedDirKey(session);
        if (boundKeys.has(wsKey) || (dirKey !== null && boundKeys.has(dirKey))) {
          // Host already has a live expert_homes binding in this workspace; do not add unbound idle chats back.
          kind = 'other';
        }
      }
    }
    if (kind === 'wake' && !flags.busy && !flags.waiting) continue;
    if (kind === 'other' && !flags.busy && !flags.waiting && !flags.hasDraft) continue;
    roleMap.set(session.id, {
      sessionId: session.id,
      title: session.title,
      workspace: null,
      updatedAt: session.updatedAt,
      kind,
      ...flags,
    });
  }

  const summaries = new Map<string, ExpertRosterSummary>();
  for (const [roleId, roleMap] of byRole.entries()) {
    const allChats = [...roleMap.values()].sort(compareRosterChats);
    const primaryChats: ResolvedRosterChat[] = [];
    const quietSideChats: ResolvedRosterChat[] = [];

    for (const chat of allChats) {
      if (chat.kind === 'side' && !chat.waiting && !chat.busy && !chat.hasDraft) {
        quietSideChats.push(chat);
      } else {
        primaryChats.push(chat);
      }
    }

    let waitingCount = 0;
    let running = false;
    for (const chat of allChats) {
      if (chat.waiting) waitingCount += 1;
      else if (chat.busy) running = true;
    }

    summaries.set(roleId, {
      waitingCount,
      running,
      primaryChats,
      quietSideChats,
      allChats,
    });
  }

  return summaries;
}

export function loadFoldedRosterGroups(): Record<string, boolean> {
  try {
    const raw = typeof localStorage !== 'undefined'
      ? localStorage.getItem(FOLDED_GROUPS_STORAGE_KEY)
      : null;
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (v === true) next[k] = true;
      }
      return next;
    }
  } catch {
    // localStorage may be unavailable or malformed
  }
  return {};
}

export function saveFoldedRosterGroups(folded: Record<string, boolean>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FOLDED_GROUPS_STORAGE_KEY, JSON.stringify(folded));
    }
  } catch {
    // localStorage may be disabled in private modes
  }
}
