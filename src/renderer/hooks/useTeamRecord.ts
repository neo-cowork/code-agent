import type { AgentRow } from '../utils/agentRows';
import type { Translations } from '../i18n';
import { teamProgress } from '../utils/teamProgress';
import { useEffect, useRef, useState } from 'react';
import { getSwarmRunScopeKey, parseScopedSwarmMessageId, parseSwarmTraceStorageId } from '@shared/contract/swarm';
import type { TeamMemberModel, TeamPost, TeamRecordPage } from '@shared/contract/teamRecord';
import { IPC_CHANNELS } from '@shared/ipc';
import ipcService from '../services/ipcService';
import { useSwarmStore } from '../stores/swarmStore';

function isTaskTeamRun(runId: string) {
  return /^team_[a-f0-9]{32}$/.test(runId);
}

/** A Task Team waiting for its launch approval has no members yet, so this is its only trace. */
export function usePendingTeamLaunch(sessionId: string | null) {
  return useSwarmStore(state => state.launchRequests?.find(request =>
    request.status === 'pending' && request.sessionId === sessionId && request.runId === state.activeRunId
    && request.treeId === state.activeTreeId && isTaskTeamRun(request.runId)));
}

export function taskTeamScope(session: string | null, storageId?: string) {
  const scope = storageId && parseSwarmTraceStorageId(storageId);
  // Only stableAgentTeamRunId runs have a public record. Recipe and single traces do not.
  return scope && scope.sessionId === session && isTaskTeamRun(scope.runId) ? scope : null;
}

type Progress = Pick<TeamRecordPage, 'brief' | 'members' | 'stallBlockers' | 'waiting'>;

interface Snapshot {
  progress: Progress;
  key: string;
  posts: TeamPost[];
  models: TeamMemberModel[];
  incomplete: boolean;
  failed: boolean;
}

export function useTeamRecord(session: string | null, storageId: string | undefined, trace: unknown) {
  const scope = taskTeamScope(session, storageId);
  const key = scope && getSwarmRunScopeKey(scope);
  const signal = useSwarmStore(s => s.activeSessionId === session ? s.lastEventAt : null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const reader = useRef<() => void>(() => {});
  const retry = () => reader.current();

  useEffect(() => {
    const target = taskTeamScope(session, storageId);
    if (!target || !key) return;
    let disposed = false;
    let busy = false;
    let dirty = false;
    let cursor = 0;
    let committed = new Map<number, TeamPost>();
    const read = async () => {
      if (busy) { dirty = true; return; }
      busy = true;
      try {
        let after = cursor;
        let next = cursor ? new Map(committed) : new Map<number, TeamPost>();
        let incomplete = false;
        let progress: Progress = {};
        let models: TeamMemberModel[] = [];
        for (;;) {
          const page = await ipcService.invoke(IPC_CHANNELS.SWARM_GET_TEAM_RECORD, { ...target, after });
          if (disposed) return;
          if (page.incomplete && cursor) {
            cursor = after = 0;
            next = new Map();
            continue;
          }
          incomplete ||= page.incomplete;
          for (const post of page.posts) {
            const origin = parseScopedSwarmMessageId(post.postId);
            if (!origin || getSwarmRunScopeKey(origin.scope) !== key) { incomplete = true; continue; }
            next.set(post.seq, post);
          }
          models = page.models;
          progress = { brief: page.brief, members: page.members, stallBlockers: page.stallBlockers, waiting: page.waiting };
          if (page.hasMore && page.nextAfter <= after) throw new Error('TEAM_PAGE_STALLED');
          after = page.nextAfter;
          if (!page.hasMore) break;
        }
        incomplete ||= next.size !== after;
        committed = next;
        cursor = incomplete ? 0 : after;
        const posts = [...next.values()].sort((a, b) => a.seq - b.seq);
        setSnapshot(old => old?.key === key && !old.failed && !incomplete && !old.incomplete
          && old.posts.length === posts.length && JSON.stringify(old.models) === JSON.stringify(models)
          && JSON.stringify(old.progress) === JSON.stringify(progress)
          ? old : { key, progress, posts, models, incomplete, failed: false });
      } catch {
        if (!disposed) setSnapshot(old => ({ key, progress: old?.key === key ? old.progress : {}, posts: old?.key === key ? old.posts : [],
          models: old?.key === key ? old.models : [], incomplete: true, failed: true }));
      } finally {
        busy = false;
        if (dirty && !disposed) { dirty = false; void read(); }
      }
    };
    reader.current = read;
    window.addEventListener('online', read);
    window.addEventListener('focus', read);
    return () => {
      disposed = true;
      reader.current = () => {};
      window.removeEventListener('online', read);
      window.removeEventListener('focus', read);
    };
  }, [key, session, storageId]);
  // Swarm pushes and durable trace polling are invalidations only, never public content.
  useEffect(() => {
    if (key) retry();
  }, [key, signal, trace]);
  return key && snapshot?.key === key ? { ...snapshot, retry } : null;
}

export function usePanelRecord(session: string | null, rows: AgentRow[], t: Translations) {
  const trace = rows.find(row => row.member?.record)?.member?.record;
  const storageId = trace?.runId;
  const record = useTeamRecord(session, storageId, trace);
  const scope = taskTeamScope(session, storageId);
  return storageId && scope
    ? { scope, record, progress: teamProgress(rows, storageId, record?.posts ?? [], t, record?.progress.members) } : null;
}
