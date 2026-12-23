// ============================================================================
// WorktreeReviewModal - Inspect isolated copy diffs, resolve notes/status,
// and merge back / apply to original folder / discard cleanly.
// ============================================================================

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, FileCode2, FolderGit2, GitMerge, Trash2 } from 'lucide-react';
import type {
  WorkspaceWorktreeRecord,
  WorktreeDiffFile,
  WorktreeErrorCode,
  WorktreeMergeResult,
  WorktreeMergeStrategy,
} from '@shared/contract/worktree';
import { useI18n } from '../../../hooks/useI18n';
import { interpolatePlural } from '../../../i18n/interpolate';
import { toast } from '../../../hooks/useToast';
import { formatPathForDisplay } from '../../../utils/formatPathForDisplay';
import { useWorktreeStore } from '../../../stores/worktreeStore';
import { DiffView } from '../../DiffView';
import { Badge } from '../../primitives/Badge';
import { Button } from '../../primitives/Button';
import { Modal } from '../../primitives/Modal';

interface WorktreeReviewModalProps {
  worktree: WorkspaceWorktreeRecord | null;
  projectId?: string;
  isOpen: boolean;
  onClose: () => void;
  onMutated?: () => void;
}

const STATUS_BADGE_CLASS: Record<WorkspaceWorktreeRecord['status'], string> = {
  active: 'border-sky-500/30 bg-sky-500/10 text-badge-info',
  in_review: 'border-amber-500/30 bg-amber-500/10 text-badge-warning',
  merged: 'border-emerald-500/30 bg-emerald-500/10 text-badge-success',
  discarded: 'border-zinc-700 bg-zinc-800/70 text-zinc-400',
  conflict: 'border-red-500/40 bg-red-500/15 text-badge-danger',
};

const FILE_STATUS_CLASS: Record<WorktreeDiffFile['status'], string> = {
  added: 'text-badge-success',
  untracked: 'text-badge-success',
  modified: 'text-badge-warning',
  deleted: 'text-badge-danger',
  renamed: 'text-badge-info',
};

function repoDisplayName(repoRoot: string): string {
  const normalized = repoRoot.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || repoRoot;
}

function resolveWorktreeErrorMessage(
  err: unknown,
  errorMap: Record<WorktreeErrorCode, string>,
): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code in errorMap) {
      return errorMap[code as WorktreeErrorCode];
    }
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg in errorMap) {
      return errorMap[msg as WorktreeErrorCode];
    }
  }
  return errorMap.WORKTREE_OPERATION_FAILED;
}

export const WorktreeReviewModal: React.FC<WorktreeReviewModalProps> = ({
  worktree,
  projectId,
  isOpen,
  onClose,
  onMutated,
}) => {
  const { t } = useI18n();
  const wt = t.worktree;
  const rm = wt.reviewModal;

  const diffByWorktreeId = useWorktreeStore((state) => state.diffByWorktreeId);
  const diffLoadingId = useWorktreeStore((state) => state.diffLoadingId);
  const busyWorktreeId = useWorktreeStore((state) => state.busyWorktreeId);
  const loadWorktreeDiff = useWorktreeStore((state) => state.loadWorktreeDiff);
  const mergeWorktree = useWorktreeStore((state) => state.mergeWorktree);
  const discardWorktree = useWorktreeStore((state) => state.discardWorktree);
  const updateWorktreeStatus = useWorktreeStore((state) => state.updateWorktreeStatus);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [mergeConflictResult, setMergeConflictResult] = useState<WorktreeMergeResult | null>(null);
  const [activeAction, setActiveAction] = useState<'merge' | 'apply_local' | 'discard' | null>(null);

  const worktreeId = worktree?.id ?? null;
  const diff = worktreeId ? diffByWorktreeId[worktreeId] ?? null : null;
  const isLoadingDiff = Boolean(worktreeId && diffLoadingId === worktreeId);
  const isBusy = Boolean(worktreeId && busyWorktreeId === worktreeId);

  useEffect(() => {
    if (!isOpen || !worktree) return;
    setNoteDraft(worktree.note ?? '');
    setConfirmDiscard(false);
    setMergeConflictResult(null);
    setActiveAction(null);
    void loadWorktreeDiff(worktree.id);
  }, [isOpen, worktree?.id, worktree?.note, loadWorktreeDiff]);

  useEffect(() => {
    if (!diff || diff.files.length === 0) {
      setSelectedPath(null);
      return;
    }
    setSelectedPath((current) => (
      current && diff.files.some((f) => f.path === current)
        ? current
        : diff.files[0].path
    ));
  }, [diff]);

  const groupedByRepo = useMemo(() => {
    if (!diff) return [];
    return [{
      repoRoot: diff.repoRoot,
      repoName: repoDisplayName(diff.repoRoot),
      files: diff.files,
    }];
  }, [diff]);

  const selectedFile = useMemo(
    () => diff?.files.find((f) => f.path === selectedPath) ?? diff?.files[0] ?? null,
    [diff, selectedPath],
  );

  if (!worktree) return null;

  const isFinalized = worktree.status === 'merged' || worktree.status === 'discarded';

  const handleSaveNote = async () => {
    try {
      await updateWorktreeStatus(worktree.id, { note: noteDraft.trim() || null }, projectId);
      toast.success(rm.statusUpdated);
      onMutated?.();
    } catch (err) {
      toast.error(resolveWorktreeErrorMessage(err, wt.errors));
    }
  };

  const handleToggleReviewStatus = async () => {
    const nextStatus = worktree.status === 'in_review' ? 'active' : 'in_review';
    try {
      await updateWorktreeStatus(worktree.id, { status: nextStatus }, projectId);
      toast.success(rm.statusUpdated);
      onMutated?.();
    } catch (err) {
      toast.error(resolveWorktreeErrorMessage(err, wt.errors));
    }
  };

  const handleMergeStrategy = async (strategy: WorktreeMergeStrategy) => {
    setActiveAction(strategy);
    setMergeConflictResult(null);
    try {
      const result = await mergeWorktree(worktree.id, strategy, projectId);
      if (!result) return;
      if (result.success) {
        toast.success(strategy === 'merge' ? rm.mergeSuccess : rm.applySuccess);
        onMutated?.();
        onClose();
        return;
      }
      if (result.status === 'conflict' || result.errorCode === 'WORKTREE_MERGE_CONFLICT') {
        setMergeConflictResult(result);
        onMutated?.();
        return;
      }
      const errMsg = result.errorCode && result.errorCode in wt.errors
        ? wt.errors[result.errorCode]
        : wt.errors.WORKTREE_OPERATION_FAILED;
      toast.error(errMsg);
    } catch (err) {
      toast.error(resolveWorktreeErrorMessage(err, wt.errors));
    } finally {
      setActiveAction(null);
    }
  };

  const handleDiscard = async () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setActiveAction('discard');
    try {
      await discardWorktree(worktree.id, projectId);
      toast.success(rm.discardSuccess);
      onMutated?.();
      onClose();
    } catch (err) {
      toast.error(resolveWorktreeErrorMessage(err, wt.errors));
    } finally {
      setActiveAction(null);
      setConfirmDiscard(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${rm.title} · ${worktree.branchName}`}
      size="full"
      footer={(
        <div className="flex w-full flex-wrap items-center justify-between gap-2" data-testid="worktree-review-footer">
          <div className="flex items-center gap-2">
            {!isFinalized && (
              <Button
                size="sm"
                variant="danger"
                leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                disabled={isBusy}
                loading={activeAction === 'discard'}
                data-testid="worktree-review-discard"
                onClick={() => { void handleDiscard(); }}
              >
                {activeAction === 'discard' ? rm.discarding : rm.discardAction}
              </Button>
            )}
            {confirmDiscard && (
              <span className="text-xs text-badge-danger" data-testid="worktree-review-discard-confirm">
                {rm.discardConfirm}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!isFinalized && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  data-testid="worktree-review-toggle-status"
                  onClick={() => { void handleToggleReviewStatus(); }}
                >
                  {worktree.status === 'in_review' ? rm.markActive : rm.markInReview}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isBusy}
                  loading={activeAction === 'apply_local'}
                  data-testid="worktree-review-apply-local"
                  onClick={() => { void handleMergeStrategy('apply_local'); }}
                >
                  {activeAction === 'apply_local' ? rm.applying : rm.applyToLocal}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  leftIcon={<GitMerge className="h-3.5 w-3.5" />}
                  disabled={isBusy}
                  loading={activeAction === 'merge'}
                  data-testid="worktree-review-merge"
                  onClick={() => { void handleMergeStrategy('merge'); }}
                >
                  {activeAction === 'merge' ? rm.merging : rm.mergeBackBranch}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    >
      <div className="flex flex-col gap-3" data-testid="worktree-review-modal">
        {/* Header summary bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
              <FolderGit2 className="h-3.5 w-3.5 text-zinc-400" />
              {repoDisplayName(worktree.repoRoot)}
            </span>
            <Badge className={`text-[11px] ${STATUS_BADGE_CLASS[worktree.status]}`} data-testid="worktree-review-status">
              {wt.status[worktree.status]}
            </Badge>
            <Badge className="border-zinc-700 bg-zinc-800/80 text-[11px] text-zinc-300">
              {wt.kind[worktree.kind]}
            </Badge>
          </div>
          {diff && (
            <div className="flex items-center gap-2 text-zinc-400" data-testid="worktree-review-stats">
              <span>{interpolatePlural(rm.filesChanged, diff.files.length)}</span>
              <span className="text-badge-success">+{diff.totalAdditions}</span>
              <span className="text-badge-danger">-{diff.totalDeletions}</span>
            </div>
          )}
        </div>

        {/* Editable note bar */}
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="worktree-review-note-input">{rm.noteLabel}</label>
          <input
            id="worktree-review-note-input"
            type="text"
            value={noteDraft}
            onChange={(event) => setNoteDraft(event.target.value)}
            placeholder={rm.notePlaceholder}
            disabled={isFinalized || isBusy}
            data-testid="worktree-review-note-input"
            className="min-w-0 flex-1 truncate rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
          />
          {!isFinalized && (
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<Check className="h-3.5 w-3.5" />}
              disabled={isBusy}
              data-testid="worktree-review-save-note"
              onClick={() => { void handleSaveNote(); }}
            >
              {rm.saveNote}
            </Button>
          )}
        </div>

        {/* Post-merge conflict notice */}
        {mergeConflictResult && (
          <div
            data-testid="worktree-review-merge-conflict"
            className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-badge-danger"
          >
            <div className="flex items-center gap-1.5 font-medium text-badge-danger">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{rm.mergeConflictTitle}</span>
            </div>
            <p className="mt-1 opacity-90">{rm.mergeConflictHint}</p>
            {(mergeConflictResult.conflictPaths?.length ?? 0) > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-[11px]">
                {mergeConflictResult.conflictPaths?.map((conflictPath) => (
                  <li key={conflictPath}>{formatPathForDisplay(conflictPath)}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Base-branch conflict preview notice */}
        {!mergeConflictResult && diff?.hasBaseConflicts && (
          <div
            data-testid="worktree-review-conflict-preview"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-badge-warning"
          >
            <div className="flex items-center gap-1.5 font-medium text-badge-warning">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{rm.conflictBannerTitle}</span>
            </div>
            <p className="mt-1 opacity-90">{rm.conflictBannerHint}</p>
            <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-[11px]">
              {diff.conflictPreviewPaths.map((conflictPath) => (
                <li key={conflictPath}>{formatPathForDisplay(conflictPath)}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Main diff explorer */}
        {isLoadingDiff ? (
          <div className="py-10 text-center text-xs text-zinc-400" data-testid="worktree-review-loading">
            {rm.loading}
          </div>
        ) : !diff || diff.files.length === 0 ? (
          <div className="rounded-lg border border-zinc-800/80 py-10 text-center text-xs text-zinc-400" data-testid="worktree-review-empty">
            {rm.emptyDiff}
          </div>
        ) : (
          <div className="grid min-h-[340px] max-h-[55vh] grid-cols-1 gap-3 md:grid-cols-[220px_1fr]">
            {/* File list grouped by repo */}
            <div className="overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900/40 p-2">
              {groupedByRepo.map((group) => (
                <div key={group.repoRoot} className="space-y-1">
                  <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium text-zinc-400">
                    <FolderGit2 className="h-3 w-3 shrink-0" />
                    <span className="truncate">{group.repoName}</span>
                  </div>
                  {group.files.map((file) => {
                    const isSelected = selectedFile?.path === file.path;
                    return (
                      <button /* ds-allow:button: 文件列表选择项，无等价 Button primitive 变体 */
                        key={file.path}
                        type="button"
                        data-testid={`worktree-review-file-${file.path}`}
                        onClick={() => setSelectedPath(file.path)}
                        className={`flex w-full shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-zinc-800 text-zinc-100'
                            : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                          <span className="truncate">{formatPathForDisplay(file.path)}</span>
                        </span>
                        <span className={`shrink-0 text-[10px] ${FILE_STATUS_CLASS[file.status]}`}>
                          {rm.fileStatus[file.status]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* Diff viewer */}
            <div className="min-w-0 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950/60 p-2">
              {selectedFile ? (
                selectedFile.isBinary ? (
                  <div className="py-10 text-center text-xs text-zinc-400">
                    {rm.binaryFileNotice}
                  </div>
                ) : (
                  <DiffView
                    oldText={selectedFile.oldText}
                    newText={selectedFile.newText}
                    fileName={selectedFile.path}
                    stats={{ added: selectedFile.additions, removed: selectedFile.deletions }}
                  />
                )
              ) : null}
            </div>
          </div>
        )}

        {diff?.truncated && (
          <p className="text-[11px] text-zinc-500">{rm.truncatedNotice}</p>
        )}
      </div>
    </Modal>
  );
};
