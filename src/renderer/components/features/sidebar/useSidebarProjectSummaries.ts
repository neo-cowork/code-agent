import { useEffect, useRef, useState } from 'react';
import { UI } from '@shared/constants';
import type { SessionWithMeta } from '../../../stores/sessionStore';
import { useTerminalRunGuardStore } from '../../../stores/terminalRunGuardStore';
import type { SessionState } from '../../../stores/taskStore';
import type { ProjectDetail } from '@shared/contract/project';
import { createLogger } from '../../../utils/logger';
import { primarySourceFolderMissing, type SidebarProjectMeta } from '../../../utils/sidebarProjectSummary';
import { getProjectArtifacts, getProjectDetail } from '../../../services/projectClient';
import { subscribeProjectSourcesSaved } from '../../../services/projectSourceEvents';

const logger = createLogger('Sidebar');

function projectSourceMeta(detail: ProjectDetail): Pick<SidebarProjectMeta, 'name' | 'primaryPath' | 'folderMissing'> {
  return {
    name: detail.project.name,
    primaryPath: detail.sources.find((source) => source.role === 'primary')?.path
      || detail.project.workspacePath || undefined,
    folderMissing: primarySourceFolderMissing(detail.sources),
  };
}

async function loadSummary(projectId: string): Promise<SidebarProjectMeta> {
  const [detail, artifacts] = await Promise.all([getProjectDetail(projectId), getProjectArtifacts(projectId)]);
  const visibleGoals = detail.goals.filter((goal) => goal.status !== 'archived');
  const activeGoals = visibleGoals.filter((goal) => goal.status === 'active');
  const sortedGoals = [...visibleGoals].sort((left, right) => {
    const statusRank = (status: typeof left.status) => (status === 'active' ? 0 : status === 'aborted' ? 1 : 2);
    const rankDiff = statusRank(left.status) - statusRank(right.status);
    if (rankDiff !== 0) return rankDiff;
    return (right.updatedAt || 0) - (left.updatedAt || 0);
  });
  return {
    ...projectSourceMeta(detail),
    status: detail.project.status,
    description: detail.project.description,
    spacePromotedAt: detail.project.spacePromotedAt ?? null,
    cloudProjectId: detail.project.cloudProjectId ?? null,
    goalCount: visibleGoals.length,
    activeGoalTitles: activeGoals.map((goal) => goal.goal),
    goals: sortedGoals.slice(0, 5).map((goal) => ({
      id: goal.id,
      title: goal.goal,
      verify: goal.verify,
      review: goal.review,
      status: goal.status,
      updatedAt: goal.updatedAt,
      lastRunSessionId: goal.lastRunSessionId,
    })),
    roleCount: detail.roles.length,
    roleIds: detail.roles.map((role) => role.roleId),
    artifactCount: artifacts.length,
    recentArtifactTitles: artifacts.map((artifact) => artifact.title || artifact.kind),
    recentArtifacts: artifacts.slice(0, 5).map((artifact) => ({
      id: artifact.id,
      sessionId: artifact.sessionId,
      messageId: artifact.messageId,
      title: artifact.title || artifact.kind,
      kind: artifact.kind,
      sessionTitle: artifact.sessionTitle,
      createdAt: artifact.createdAt,
      path: artifact.path,
      url: artifact.url,
      toolCallId: artifact.toolCallId,
      toolName: artifact.toolName,
      previewItemId: artifact.previewItemId,
    })),
    sessionCount: detail.sessionIds.length,
    updatedAt: detail.project.updatedAt,
  };
}

interface ProjectWatch {
  sessions?: Map<string, boolean>;
  pending: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
  request?: Promise<SidebarProjectMeta>;
  savedSource?: ReturnType<typeof projectSourceMeta>;
}

export function useSidebarProjectSummaries(
  visibleProjectIdsKey: string,
  collaborationSpaceRevision: number,
  sessions: SessionWithMeta[],
  sessionStates: Record<string, SessionState>,
) {
  const [projectMetaById, setProjectMetaById] = useState<Record<string, SidebarProjectMeta>>({});
  const unendedRuns = useTerminalRunGuardStore((state) => state.unendedRuns);
  const watches = useRef(new Map<string, ProjectWatch>());

  function refresh(projectId: string, watch: ProjectWatch) {
    const request = loadSummary(projectId);
    watch.request = request;
    watch.savedSource = undefined;
    void request.then((meta) => {
      if (watch.request !== request) return;
      const summary = { ...meta, ...watch.savedSource };
      setProjectMetaById((current) => ({ ...current, [projectId]: summary }));
    }).catch((error: unknown) => {
      logger.warn('Failed to load sidebar project summary', {
        projectId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    });
  }

  useEffect(() => {
    const projects = watches.current;
    const ids = visibleProjectIdsKey ? visibleProjectIdsKey.split('\n') : [];

    for (const id of ids) {
      const watch: ProjectWatch = { pending: new Set() };
      projects.set(id, watch);
      refresh(id, watch);
    }
    const visible = new Set(ids);
    setProjectMetaById((current) => Object.fromEntries(Object.entries(current).filter(([id]) => visible.has(id))));
    return () => {
      for (const watch of projects.values()) {
        clearTimeout(watch.timer);
        watch.request = undefined;
      }
      projects.clear();
    };
  }, [collaborationSpaceRevision, visibleProjectIdsKey]);

  useEffect(() => {
    // Compare membership and running -> settled edges only. SSE activity and
    // reordering must neither start requests nor postpone a pending refresh.
    const byProject = new Map<string, Map<string, boolean>>();
    for (const session of sessions) {
      const id = session.projectId?.trim();
      if (!id || !watches.current.has(id) || session.isArchived || session.status === 'archived') continue;
      const members = byProject.get(id) ?? new Map<string, boolean>();
      const status = sessionStates[session.id]?.status;
      // Task idle can precede the final assistant message (including Mermaid).
      // Wait for the stream's terminal event when we saw its turn_start.
      const running = unendedRuns.has(session.id) || status === 'running'
        || status === 'queued' || status === 'paused' || status === 'cancelling';
      members.set(session.id, running);
      byProject.set(id, members);
    }
    for (const [id, watch] of watches.current) {
      const next = byProject.get(id) ?? new Map<string, boolean>();
      const previous = watch.sessions;
      watch.sessions = next;
      if (!previous) continue;
      let changed = false;
      for (const [sessionId, running] of next) {
        if (previous.get(sessionId) === running) continue;
        // Fold a new session's first send into its completion, without
        // delaying a different session's completion in the same project.
        if (running) watch.pending.delete(sessionId);
        else watch.pending.add(sessionId);
        changed = true;
      }
      for (const sessionId of previous.keys()) {
        if (!next.has(sessionId)) {
          watch.pending.add(sessionId);
          changed = true;
        }
      }
      if (!changed) continue;
      clearTimeout(watch.timer);
      if (watch.pending.size) {
        watch.timer = setTimeout(() => {
          watch.pending.clear();
          refresh(id, watch);
        }, UI.DEBOUNCE_DELAY);
      }
    }
  }, [collaborationSpaceRevision, visibleProjectIdsKey, sessions, sessionStates, unendedRuns]);

  // 编辑项目保存后只改这一个项目的主文件夹相关字段，其它项目和其余详情不重拉。
  useEffect(() => subscribeProjectSourcesSaved((detail) => {
    const projectId = detail.project.id;
    const source = projectSourceMeta(detail);
    const watch = watches.current.get(projectId);
    if (watch) watch.savedSource = source;
    setProjectMetaById((current) => (current[projectId]
      ? { ...current, [projectId]: { ...current[projectId], ...source } }
      : current));
  }), []);

  return { projectMetaById, setProjectMetaById };
}
