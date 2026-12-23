// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceWorktreeRecord, WorktreeDiffSummary } from '../../../src/shared/contract/worktree';
import { IPC_DOMAINS } from '../../../src/shared/ipc/domains';

const invokeDomainMock = vi.fn<(domain: string, action: string, payload?: unknown) => Promise<unknown>>();
const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (domain: string, action: string, payload?: unknown) =>
      invokeDomainMock(domain, action, payload),
  },
  invokeDomain: (domain: string, action: string, payload?: unknown) =>
    invokeDomainMock(domain, action, payload),
}));

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock('../../../src/renderer/components/DiffView', () => ({
  DiffView: ({ fileName, oldText, newText }: { fileName?: string; oldText: string; newText: string }) => (
    <div data-testid="mock-diff-view" data-file={fileName}>
      <span>{oldText}</span>
      <span>{newText}</span>
    </div>
  ),
}));

import { useWorktreeStore } from '../../../src/renderer/stores/worktreeStore';
import { WorktreeReviewModal } from '../../../src/renderer/components/features/worktree/WorktreeReviewModal';
import { ProjectWorktreesSection } from '../../../src/renderer/components/features/worktree/ProjectWorktreesSection';

const rootWt: WorkspaceWorktreeRecord = {
  id: 'wt_root',
  sessionId: 'sess_1',
  projectId: 'proj_1',
  repoRoot: '/tmp/my-repo',
  worktreePath: '/tmp/wt/root',
  branchName: 'neo/homepage-abc123',
  baseBranch: 'main',
  parentWorktreeId: null,
  ownerMemberId: null,
  kind: 'session',
  status: 'active',
  note: 'Homepage updates',
  createdAt: 1000,
  updatedAt: 1000,
};

const childWt: WorkspaceWorktreeRecord = {
  id: 'wt_child',
  sessionId: null,
  projectId: 'proj_1',
  repoRoot: '/tmp/my-repo',
  worktreePath: '/tmp/wt/child',
  branchName: 'neo/sub-def456',
  baseBranch: 'neo/homepage-abc123',
  parentWorktreeId: 'wt_root',
  ownerMemberId: null,
  kind: 'attached',
  status: 'in_review',
  note: null,
  createdAt: 2000,
  updatedAt: 2000,
};

const sampleDiff: WorktreeDiffSummary = {
  worktreeId: 'wt_root',
  repoRoot: '/tmp/my-repo',
  branchName: 'neo/homepage-abc123',
  baseBranch: 'main',
  files: [
    {
      path: 'src/hero.ts',
      status: 'modified',
      additions: 4,
      deletions: 1,
      oldText: 'old hero',
      newText: 'new hero',
      unifiedDiff: '@@ -1 +1 @@\n-old hero\n+new hero',
    },
  ],
  totalAdditions: 4,
  totalDeletions: 1,
  truncated: false,
  hasBaseConflicts: true,
  conflictPreviewPaths: ['src/hero.ts'],
};

beforeEach(() => {
  invokeDomainMock.mockReset();
  toastSuccessMock.mockReset();
  toastErrorMock.mockReset();
  act(() => {
    useWorktreeStore.setState({
      reposByProject: {},
      worktreesByProject: {},
      executionModeByProject: {},
      loadingByProject: {},
      diffByWorktreeId: {},
      diffLoadingId: null,
      busyWorktreeId: null,
      errorCode: null,
      error: null,
    });
  });
});

afterEach(cleanup);

describe('worktreeStore', () => {
  it('loads repos, manages execution mode, attaches repo copies, and discards cleanly', async () => {
    invokeDomainMock.mockImplementation(async (_domain, action) => {
      if (action === 'detectRepos') {
        return [{
          sourcePath: '/tmp/my-repo',
          repoRoot: '/tmp/my-repo',
          isGitRepo: true,
          hasCommits: true,
          currentBranch: 'main',
          isDirty: false,
          name: 'my-repo',
        }];
      }
      if (action === 'attach') return childWt;
      if (action === 'discard') return { ...childWt, status: 'discarded' };
      return [];
    });

    const repos = await useWorktreeStore.getState().detectRepos('proj_1', '/tmp/my-repo');
    expect(repos).toHaveLength(1);
    expect(useWorktreeStore.getState().reposByProject.proj_1[0].isGitRepo).toBe(true);

    useWorktreeStore.getState().setProjectExecutionMode('proj_1', 'worktree');
    expect(useWorktreeStore.getState().executionModeByProject.proj_1).toBe('worktree');

    const attached = await useWorktreeStore.getState().attachRepoWorktree({
      projectId: 'proj_1',
      repoPath: '/tmp/my-repo',
    });
    expect(attached?.id).toBe('wt_child');
    expect(useWorktreeStore.getState().worktreesByProject.proj_1).toHaveLength(1);

    await useWorktreeStore.getState().discardWorktree('wt_child', 'proj_1');
    expect(useWorktreeStore.getState().worktreesByProject.proj_1).toHaveLength(0);
  });
});

describe('ProjectWorktreesSection & WorktreeReviewModal', () => {
  it('renders parent/child indentation, status badges, and hides child creation on depth-2 items', async () => {
    invokeDomainMock.mockImplementation(async (_domain, action) => {
      if (action === 'list') return [rootWt, childWt];
      if (action === 'getDiff') return sampleDiff;
      return null;
    });

    render(<ProjectWorktreesSection projectId="proj_1" />);

    const rootItem = await screen.findByTestId('project-worktree-item-wt_root');
    const childItem = await screen.findByTestId('project-worktree-item-wt_child');
    expect(rootItem.getAttribute('data-depth')).toBe('0');
    expect(childItem.getAttribute('data-depth')).toBe('1');
    expect(screen.getByTestId('project-worktree-note-wt_root').textContent).toBe('Homepage updates');

    // Root allows creating a child copy; child (depth 2) does not
    expect(screen.getByTestId('project-worktree-new-child-wt_root')).toBeTruthy();
    expect(screen.queryByTestId('project-worktree-new-child-wt_child')).toBeNull();

    // Open review modal from card
    fireEvent.click(screen.getByTestId('project-worktree-review-wt_root'));
    expect(await screen.findByTestId('worktree-review-modal')).toBeTruthy();
    expect(await screen.findByTestId('mock-diff-view')).toBeTruthy();
  });

  it('displays conflict preview, handles merge conflict notice, and executes discard confirmation', async () => {
    invokeDomainMock.mockImplementation(async (_domain, action) => {
      if (action === 'getDiff') return sampleDiff;
      if (action === 'merge') {
        return {
          success: false,
          worktreeId: 'wt_root',
          strategy: 'merge',
          status: 'conflict',
          conflictPaths: ['src/hero.ts'],
          errorCode: 'WORKTREE_MERGE_CONFLICT',
        };
      }
      if (action === 'list') return [{ ...rootWt, status: 'conflict' }];
      if (action === 'discard') return { ...rootWt, status: 'discarded' };
      return null;
    });

    const onClose = vi.fn();
    render(
      <WorktreeReviewModal
        worktree={rootWt}
        projectId="proj_1"
        isOpen
        onClose={onClose}
      />,
    );

    expect(await screen.findByTestId('worktree-review-conflict-preview')).toBeTruthy();
    expect(screen.getByTestId('mock-diff-view').getAttribute('data-file')).toBe('src/hero.ts');

    // Attempt merge -> renders conflict banner instead of closing
    fireEvent.click(screen.getByTestId('worktree-review-merge'));
    expect(await screen.findByTestId('worktree-review-merge-conflict')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    // Discard requires confirmation click
    fireEvent.click(screen.getByTestId('worktree-review-discard'));
    expect(screen.getByTestId('worktree-review-discard-confirm')).toBeTruthy();
    fireEvent.click(screen.getByTestId('worktree-review-discard'));

    await waitFor(() => {
      expect(invokeDomainMock).toHaveBeenCalledWith(
        IPC_DOMAINS.WORKTREE,
        'discard',
        { worktreeId: 'wt_root' },
      );
      expect(onClose).toHaveBeenCalled();
    });
  });
});
