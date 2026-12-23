// ============================================================================
// Worktree IPC Handlers - domain:worktree
// ============================================================================

import type { IpcMain } from '../platform';
import type { AgentApplicationService } from '../../shared/contract/appService';
import type {
  WorkspaceWorktreeKind,
  WorkspaceWorktreeStatus,
  WorktreeMergeStrategy,
} from '../../shared/contract/worktree';
import type { RawDomainRouteHandlers } from '../../shared/ipc/domainRoutes';
import { WorktreeSchemas, type WorktreeDomainRequest } from '../../shared/ipc/schemas/worktree';
import { defineDomainRoutes, installDomainRoutes } from './domainRoutes/registry';
import {
  getWorkspaceWorktreeService,
  WorktreeServiceError,
  type WorkspaceWorktreeService,
} from '../services/worktree/workspaceWorktreeService';

const VALID_KINDS = new Set<WorkspaceWorktreeKind>(['session', 'attached', 'member']);
const VALID_STATUSES = new Set<WorkspaceWorktreeStatus>([
  'active',
  'in_review',
  'merged',
  'discarded',
  'conflict',
]);
const VALID_STRATEGIES = new Set<WorktreeMergeStrategy>(['merge', 'apply_local']);

interface WorktreeRouteContext {
  getAppService: () => AgentApplicationService | null;
  getService: () => WorkspaceWorktreeService;
}

function asRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function errorResponse(code: string, message: string) {
  return {
    success: false as const,
    error: { code, message },
  };
}

function mapError(err: unknown) {
  if (err instanceof WorktreeServiceError) {
    return errorResponse(err.code, err.message);
  }
  return errorResponse('WORKTREE_OPERATION_FAILED', err instanceof Error ? err.message : String(err));
}

const worktreeHandlers: RawDomainRouteHandlers<WorktreeDomainRequest, WorktreeRouteContext> = {
  detectRepos: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const projectId = readOptionalString(p, 'projectId');
      const fallbackCwd = readOptionalString(p, 'fallbackCwd')
        ?? (projectId ? undefined : ctx.getAppService()?.getWorkingDirectory());
      const data = await ctx.getService().detectProjectGitRepos(projectId, fallbackCwd);
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  create: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const repoRoot = readOptionalString(p, 'repoRoot') ?? '';
      const rawKind = p.kind;
      const kind: WorkspaceWorktreeKind = typeof rawKind === 'string' && VALID_KINDS.has(rawKind as WorkspaceWorktreeKind)
        ? (rawKind as WorkspaceWorktreeKind)
        : 'session';
      const parentWorktreeId = readOptionalString(p, 'parentWorktreeId');
      if (!repoRoot && !parentWorktreeId) {
        return errorResponse('INVALID_PAYLOAD', 'repoRoot or parentWorktreeId is required.');
      }
      const data = await ctx.getService().createWorktree({
        sessionId: readOptionalString(p, 'sessionId'),
        projectId: readOptionalString(p, 'projectId'),
        repoRoot,
        baseBranch: readOptionalString(p, 'baseBranch'),
        parentWorktreeId,
        kind,
        ownerMemberId: readOptionalString(p, 'ownerMemberId'),
        name: readOptionalString(p, 'name'),
        note: readOptionalString(p, 'note'),
      });
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  attach: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const projectId = readOptionalString(p, 'projectId');
      const repoPath = readOptionalString(p, 'repoPath');
      if (!projectId || !repoPath) {
        return errorResponse('INVALID_PAYLOAD', 'projectId and repoPath are required.');
      }
      const data = await ctx.getService().attachRepoWorktreeToSpace({
        projectId,
        repoPath,
        sessionId: readOptionalString(p, 'sessionId'),
        name: readOptionalString(p, 'name'),
        note: readOptionalString(p, 'note'),
      });
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  list: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const data = ctx.getService().listWorktrees({
        projectId: readOptionalString(p, 'projectId'),
        sessionId: readOptionalString(p, 'sessionId'),
        includeInactive: p.includeInactive === true,
      });
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  getDiff: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const worktreeId = readOptionalString(p, 'worktreeId');
      if (!worktreeId) {
        return errorResponse('INVALID_PAYLOAD', 'worktreeId is required.');
      }
      const data = await ctx.getService().getWorktreeDiff(worktreeId);
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  merge: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const worktreeId = readOptionalString(p, 'worktreeId');
      const strategy = typeof p.strategy === 'string' && VALID_STRATEGIES.has(p.strategy as WorktreeMergeStrategy)
        ? (p.strategy as WorktreeMergeStrategy)
        : undefined;
      if (!worktreeId || !strategy) {
        return errorResponse('INVALID_PAYLOAD', 'worktreeId and strategy (merge | apply_local) are required.');
      }
      const data = await ctx.getService().mergeWorktree(worktreeId, strategy);
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  discard: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const worktreeId = readOptionalString(p, 'worktreeId');
      if (!worktreeId) {
        return errorResponse('INVALID_PAYLOAD', 'worktreeId is required.');
      }
      const data = await ctx.getService().discardWorktree(worktreeId);
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },

  updateStatus: async (ctx, rawPayload) => {
    try {
      const p = asRecord(rawPayload);
      const worktreeId = readOptionalString(p, 'worktreeId');
      if (!worktreeId) {
        return errorResponse('INVALID_PAYLOAD', 'worktreeId is required.');
      }
      const status = typeof p.status === 'string' && VALID_STATUSES.has(p.status as WorkspaceWorktreeStatus)
        ? (p.status as WorkspaceWorktreeStatus)
        : undefined;
      const note = p.note === null ? null : typeof p.note === 'string' ? p.note : undefined;
      const updatedAt = typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) ? p.updatedAt : undefined;
      const data = ctx.getService().updateWorktreeStatus(worktreeId, { status, note }, updatedAt);
      return { success: true, data };
    } catch (err) {
      return mapError(err);
    }
  },
};

const worktreeRoutes = defineDomainRoutes<WorktreeDomainRequest, WorktreeRouteContext>(
  WorktreeSchemas.REQUEST,
  worktreeHandlers,
  { rawResponse: true },
);

export function registerWorktreeHandlers(
  ipcMain: IpcMain,
  getAppService: () => AgentApplicationService | null,
  getService: () => WorkspaceWorktreeService = getWorkspaceWorktreeService,
): void {
  installDomainRoutes(ipcMain, worktreeRoutes, { getAppService, getService });
}

registerWorktreeHandlers.routes = worktreeRoutes;
