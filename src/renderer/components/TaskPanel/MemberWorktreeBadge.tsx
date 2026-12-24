import React from 'react';
import { GitBranch } from 'lucide-react';
import { interpolate } from '../../i18n/interpolate';
import type { AgentRow, AgentRowWorktreeInfo } from '../../utils/agentRows';

interface MemberWorktreeCopy {
  worktreePendingReview: string;
  worktreeActive: string;
  worktreeReviewAction: string;
  worktreeBranchTitle: string;
}

export const MemberWorktreeBadge: React.FC<{
  rowKey: string;
  worktree: AgentRowWorktreeInfo;
  copy: MemberWorktreeCopy;
}> = ({ rowKey, worktree, copy }) => (
  <span
    data-testid={`agents-panel-worktree-${rowKey}`}
    data-worktree-status={worktree.status}
    title={worktree.branch ? interpolate(copy.worktreeBranchTitle, { branch: worktree.branch }) : undefined}
    className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 py-0.5 text-[9px] font-medium leading-none ${
      worktree.status === 'preserved'
        ? 'bg-amber-400/15 text-badge-warning'
        : 'bg-sky-500/15 text-badge-info'
    }`}
  >
    <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden />
    {worktree.status === 'preserved' ? copy.worktreePendingReview : copy.worktreeActive}
  </span>
);

export const MemberWorktreeReviewButton: React.FC<{
  row: AgentRow;
  worktree: AgentRowWorktreeInfo;
  copy: MemberWorktreeCopy;
  onReview: (row: AgentRow, worktree: AgentRowWorktreeInfo) => void;
}> = ({ row, worktree, copy, onReview }) => (
  <button /* ds-allow:button: 行级查看独立副本改动是超小文本按钮，与行级停同档 */
    type="button"
    data-testid={`agents-panel-worktree-review-${row.key}`}
    onClick={() => onReview(row, worktree)}
    className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] text-badge-warning transition-colors hover:bg-zinc-800"
  >
    {copy.worktreeReviewAction}
  </button>
);
