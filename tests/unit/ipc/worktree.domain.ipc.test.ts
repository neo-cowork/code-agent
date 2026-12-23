import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc/domains';
import type { IpcMain } from '../../../src/host/platform';
import { registerWorktreeHandlers } from '../../../src/host/ipc/worktree.ipc';
import {
  WorktreeServiceError,
  type WorkspaceWorktreeService,
} from '../../../src/host/services/worktree/workspaceWorktreeService';
import type { WorkspaceWorktreeRecord } from '../../../src/shared/contract/worktree';

const sampleWorktree: WorkspaceWorktreeRecord = {
  id: 'wt_1',
  sessionId: 'sess_1',
  projectId: 'proj_1',
  repoRoot: '/tmp/repo',
  worktreePath: '/tmp/wt/copy-1',
  branchName: 'neo/copy-1',
  baseBranch: 'main',
  parentWorktreeId: null,
  ownerMemberId: null,
  kind: 'session',
  status: 'active',
  note: null,
  createdAt: 1000,
  updatedAt: 1000,
};

describe('domain:worktree IPC handlers', () => {
  let handlers: Map<string, (event: unknown, req: unknown) => Promise<unknown>>;
  let mockService: {
    detectProjectGitRepos: ReturnType<typeof vi.fn>;
    createWorktree: ReturnType<typeof vi.fn>;
    attachRepoWorktreeToSpace: ReturnType<typeof vi.fn>;
    listWorktrees: ReturnType<typeof vi.fn>;
    getWorktreeDiff: ReturnType<typeof vi.fn>;
    mergeWorktree: ReturnType<typeof vi.fn>;
    discardWorktree: ReturnType<typeof vi.fn>;
    updateWorktreeStatus: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    handlers = new Map();
    const fakeIpcMain = {
      handle: (channel: string, fn: (event: unknown, req: unknown) => Promise<unknown>) => {
        handlers.set(channel, fn);
      },
      removeHandler: vi.fn(),
    } as unknown as IpcMain;

    mockService = {
      detectProjectGitRepos: vi.fn().mockResolvedValue([]),
      createWorktree: vi.fn().mockResolvedValue(sampleWorktree),
      attachRepoWorktreeToSpace: vi.fn().mockResolvedValue({ ...sampleWorktree, kind: 'attached' }),
      listWorktrees: vi.fn().mockReturnValue([sampleWorktree]),
      getWorktreeDiff: vi.fn().mockResolvedValue({
        worktreeId: 'wt_1',
        repoRoot: '/tmp/repo',
        branchName: 'neo/copy-1',
        baseBranch: 'main',
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
        truncated: false,
        hasBaseConflicts: false,
        conflictPreviewPaths: [],
      }),
      mergeWorktree: vi.fn().mockResolvedValue({
        success: true,
        worktreeId: 'wt_1',
        strategy: 'merge',
        status: 'merged',
      }),
      discardWorktree: vi.fn().mockResolvedValue({ ...sampleWorktree, status: 'discarded' }),
      updateWorktreeStatus: vi.fn().mockReturnValue({ ...sampleWorktree, status: 'in_review', note: 'ok' }),
    };

    registerWorktreeHandlers(
      fakeIpcMain,
      () => ({ getWorkingDirectory: () => '/tmp/fallback' }) as never,
      () => mockService as unknown as WorkspaceWorktreeService,
    );
  });

  const invoke = (action: string, payload?: unknown) => {
    const handler = handlers.get(IPC_DOMAINS.WORKTREE);
    if (!handler) throw new Error('domain:worktree handler not registered');
    return handler(null, { action, payload }) as Promise<{
      success: boolean;
      data?: unknown;
      error?: { code: string; message: string };
    }>;
  };

  it('dispatches all worktree domain actions cleanly', async () => {
    const detectRes = await invoke('detectRepos', {});
    expect(detectRes.success).toBe(true);
    expect(mockService.detectProjectGitRepos).toHaveBeenCalledWith(undefined, '/tmp/fallback');

    const createRes = await invoke('create', { repoRoot: '/tmp/repo', kind: 'session', projectId: 'proj_1' });
    expect(createRes.success).toBe(true);
    expect(createRes.data).toEqual(sampleWorktree);

    const attachRes = await invoke('attach', { projectId: 'proj_1', repoPath: '/tmp/repo' });
    expect(attachRes.success).toBe(true);
    expect(mockService.attachRepoWorktreeToSpace).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'proj_1', repoPath: '/tmp/repo' }),
    );

    const listRes = await invoke('list', { projectId: 'proj_1', includeInactive: true });
    expect(listRes.success).toBe(true);
    expect(mockService.listWorktrees).toHaveBeenCalledWith({
      projectId: 'proj_1',
      sessionId: undefined,
      includeInactive: true,
    });

    const diffRes = await invoke('getDiff', { worktreeId: 'wt_1' });
    expect(diffRes.success).toBe(true);

    const mergeRes = await invoke('merge', { worktreeId: 'wt_1', strategy: 'merge' });
    expect(mergeRes.success).toBe(true);

    const discardRes = await invoke('discard', { worktreeId: 'wt_1' });
    expect(discardRes.success).toBe(true);

    const statusRes = await invoke('updateStatus', {
      worktreeId: 'wt_1',
      status: 'in_review',
      note: 'ok',
      updatedAt: 2222,
    });
    expect(statusRes.success).toBe(true);
    expect(mockService.updateWorktreeStatus).toHaveBeenCalledWith(
      'wt_1',
      { status: 'in_review', note: 'ok' },
      2222,
    );
  });

  it('validates payloads and preserves WorktreeServiceError codes', async () => {
    const missingRepo = await invoke('create', {});
    expect(missingRepo.success).toBe(false);
    expect(missingRepo.error?.code).toBe('INVALID_PAYLOAD');

    const missingStrategy = await invoke('merge', { worktreeId: 'wt_1', strategy: 'invalid' });
    expect(missingStrategy.success).toBe(false);
    expect(missingStrategy.error?.code).toBe('INVALID_PAYLOAD');

    mockService.createWorktree.mockRejectedValueOnce(
      new WorktreeServiceError('WORKTREE_MAX_DEPTH_EXCEEDED', 'Max depth exceeded'),
    );
    const depthErr = await invoke('create', { repoRoot: '/tmp/repo', parentWorktreeId: 'wt_child' });
    expect(depthErr.success).toBe(false);
    expect(depthErr.error?.code).toBe('WORKTREE_MAX_DEPTH_EXCEEDED');
  });
});
