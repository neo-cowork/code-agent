import * as fs from 'fs';
import type { Session } from '../../../../shared/contract/session';
import type { WorkspaceRoot, WorkspaceScope } from '../../../../shared/contract/project';
import type { WorktreeRepository } from '../../core/repositories/WorktreeRepository';
import {
  canonicalizeWorkspacePath,
  createWorkspaceScope,
  isPathWithinRoot,
  workspacePathIdentity,
} from '../../../runtime/workspaceScope';

export interface SessionForkWorkspaceScopeReader {
  getSessionForkWorkspaceScope?(
    sessionId: string,
    ownerUserId?: string | null,
  ): WorkspaceScope | null;
  getWorktreeRepo?(): WorktreeRepository;
}

export interface ProjectWorkspaceScopeReader {
  getWorkspaceScope(projectId: string): WorkspaceScope | undefined;
}

function buildWorktreeWorkspaceScope(
  session: Pick<Session, 'id' | 'projectId' | 'workingDirectory'>,
  worktreePath: string,
  repoRoot: string,
  sourceProjectScope: WorkspaceScope | undefined,
): WorkspaceScope {
  const canonicalWt = canonicalizeWorkspacePath(worktreePath);
  const canonicalRepo = fs.existsSync(repoRoot) ? canonicalizeWorkspacePath(repoRoot) : repoRoot;
  const wtIdentity = workspacePathIdentity(canonicalWt);
  const roots: WorkspaceRoot[] = [
    {
      sourceId: `worktree:${session.id}`,
      path: canonicalWt,
      role: 'primary',
      access: 'read_write',
      identityDev: wtIdentity.dev,
      identityIno: wtIdentity.ino,
      identityBirthtimeNs: wtIdentity.birthtimeNs,
    },
  ];

  // Keep non-overlapping auxiliary reference roots from the source space as read-only,
  // while never exposing the original git repo root as writable or overlapping.
  if (sourceProjectScope) {
    for (const root of sourceProjectScope.roots) {
      if (
        root.path === canonicalWt
        || root.path === canonicalRepo
        || isPathWithinRoot(root.path, canonicalWt)
        || isPathWithinRoot(canonicalWt, root.path)
        || isPathWithinRoot(root.path, canonicalRepo)
      ) {
        continue;
      }
      roots.push({
        ...root,
        role: 'additional',
        access: 'read_only',
      });
    }
  }

  const base = createWorkspaceScope(session.projectId ?? `worktree:${session.id}`, roots);
  return Object.freeze({
    ...base,
    version: `isolated-v1:${base.version}`,
  });
}

/**
 * One workspace-boundary resolver for Native and every external engine.
 *
 * An isolated Fork or worktree-mode session must use its verified durable
 * worktree as the only writable runtime root. The source Project scope remains
 * provenance and must never be used as an execution fallback for that session.
 */
export function resolveSessionWorkspaceScope(
  session: Pick<Session, 'id' | 'projectId' | 'metadata' | 'executionMode' | 'workingDirectory'> | null | undefined,
  ownerUserId: string | null,
  database: SessionForkWorkspaceScopeReader,
  projects: ProjectWorkspaceScopeReader,
): WorkspaceScope | undefined {
  if (!session) return undefined;
  const metadata = session.metadata as Record<string, unknown> | undefined;
  const lineage = metadata?.forkLineage;
  const lineageWorkspaceMode = lineage && typeof lineage === 'object' && !Array.isArray(lineage)
    ? (lineage as Record<string, unknown>).workspaceMode
    : undefined;
  const expectsIsolated = metadata?.forkWorkspaceScopeV1 !== undefined
    || lineageWorkspaceMode === 'isolated_at_anchor';

  if (session.executionMode === 'worktree') {
    const worktreeRepo = database.getWorktreeRepo?.();
    const activeWorktrees = worktreeRepo
      ? worktreeRepo.list({ sessionId: session.id, includeInactive: false })
      : [];
    const matched = activeWorktrees.find((wt) => wt.kind === 'session')
      ?? (session.workingDirectory ? worktreeRepo?.getByPath(session.workingDirectory) : null);
    if (!matched || !fs.existsSync(matched.worktreePath)) {
      throw new Error('Worktree-mode session has no active isolated worktree on disk');
    }
    const sourceProjectScope = session.projectId
      ? projects.getWorkspaceScope(session.projectId)
      : undefined;
    return buildWorktreeWorkspaceScope(
      session,
      matched.worktreePath,
      matched.repoRoot,
      sourceProjectScope,
    );
  }

  if (!database.getSessionForkWorkspaceScope) {
    if (expectsIsolated) {
      throw new Error('Verified isolated WorkspaceScope resolver is unavailable');
    }
    return session.projectId
      ? projects.getWorkspaceScope(session.projectId)
      : undefined;
  }

  let isolatedScope: WorkspaceScope | null = null;
  try {
    isolatedScope = database.getSessionForkWorkspaceScope(
      session.id,
      ownerUserId,
    );
  } catch (error) {
    if (expectsIsolated) throw error;
    // Keep existing non-Fork sessions functional when the optional Fork
    // repository is unavailable during early startup or in legacy hosts.
  }
  if (isolatedScope) return isolatedScope;
  if (expectsIsolated) {
    throw new Error('Isolated Fork has no verified durable WorkspaceScope');
  }
  return session.projectId
    ? projects.getWorkspaceScope(session.projectId)
    : undefined;
}
