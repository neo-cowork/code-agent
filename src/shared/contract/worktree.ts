// ============================================================================
// Workspace Worktree Contract Types
// ============================================================================

export type SessionExecutionMode = 'local' | 'worktree';

export type WorkspaceWorktreeKind = 'session' | 'attached' | 'member';

export type WorkspaceWorktreeStatus =
  | 'active'
  | 'in_review'
  | 'merged'
  | 'discarded'
  | 'conflict';

export type WorktreeMergeStrategy = 'merge' | 'apply_local';

export type WorktreeErrorCode =
  | 'WORKTREE_NOT_GIT_REPO'
  | 'WORKTREE_UNBORN_REPO'
  | 'WORKTREE_MAX_DEPTH_EXCEEDED'
  | 'WORKTREE_NOT_FOUND'
  | 'WORKTREE_PARENT_NOT_FOUND'
  | 'WORKTREE_INVALID_PATH'
  | 'WORKTREE_MERGE_CONFLICT'
  | 'WORKTREE_DIRTY_TARGET'
  | 'WORKTREE_ALREADY_FINALIZED'
  | 'WORKTREE_SETUP_HOOK_FAILED'
  | 'WORKTREE_OPERATION_FAILED';

export interface WorkspaceWorktreeRecord {
  id: string;
  sessionId: string | null;
  projectId: string | null;
  repoRoot: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  parentWorktreeId: string | null;
  ownerMemberId: string | null;
  kind: WorkspaceWorktreeKind;
  status: WorkspaceWorktreeStatus;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectGitRepoInfo {
  sourcePath: string;
  repoRoot: string | null;
  isGitRepo: boolean;
  hasCommits: boolean;
  currentBranch: string | null;
  isDirty: boolean;
  name: string;
}

export type WorktreeDiffFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked';

export interface WorktreeDiffFile {
  path: string;
  oldPath?: string;
  status: WorktreeDiffFileStatus;
  additions: number;
  deletions: number;
  oldText: string;
  newText: string;
  unifiedDiff: string;
  isBinary?: boolean;
}

export interface WorktreeDiffSummary {
  worktreeId: string;
  repoRoot: string;
  branchName: string;
  baseBranch: string;
  files: WorktreeDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
  truncated: boolean;
  hasBaseConflicts: boolean;
  conflictPreviewPaths: string[];
}

export interface WorktreeMergeResult {
  success: boolean;
  worktreeId: string;
  strategy: WorktreeMergeStrategy;
  status: WorkspaceWorktreeStatus;
  mergedCommit?: string;
  conflictPaths?: string[];
  errorCode?: WorktreeErrorCode;
  message?: string;
}
