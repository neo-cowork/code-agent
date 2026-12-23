// ============================================================================
// ProjectWorktreesSection - Isolated Copies & Changes card for ProjectSpaceView
// ============================================================================

import React, { useEffect, useMemo, useState } from 'react';
import { FolderGit2, FolderOpen, GitBranch, Plus } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { WorkspaceWorktreeRecord, WorktreeErrorCode } from '@shared/contract/worktree';
import { useI18n } from '../../../hooks/useI18n';
import { toast } from '../../../hooks/useToast';
import ipcService from '../../../services/ipcService';
import { useWorktreeStore } from '../../../stores/worktreeStore';
import { Badge } from '../../primitives/Badge';
import { Button } from '../../primitives/Button';
import { Modal, ModalFooter } from '../../primitives/Modal';
import { WorktreeReviewModal } from './WorktreeReviewModal';

interface ProjectWorktreesSectionProps {
  projectId: string;
}

const STATUS_BADGE_CLASS: Record<WorkspaceWorktreeRecord['status'], string> = {
  active: 'border-sky-500/30 bg-sky-500/10 text-badge-info',
  in_review: 'border-amber-500/30 bg-amber-500/10 text-badge-warning',
  merged: 'border-emerald-500/30 bg-emerald-500/10 text-badge-success',
  discarded: 'border-zinc-700 bg-zinc-800/70 text-zinc-400',
  conflict: 'border-red-500/40 bg-red-500/15 text-badge-danger',
};

interface WorktreeTreeItem {
  record: WorkspaceWorktreeRecord;
  depth: number;
}

function buildWorktreeTree(records: WorkspaceWorktreeRecord[]): WorktreeTreeItem[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const childrenByParent = new Map<string, WorkspaceWorktreeRecord[]>();
  const roots: WorkspaceWorktreeRecord[] = [];

  for (const record of records) {
    if (record.parentWorktreeId && byId.has(record.parentWorktreeId)) {
      const siblings = childrenByParent.get(record.parentWorktreeId) ?? [];
      siblings.push(record);
      childrenByParent.set(record.parentWorktreeId, siblings);
    } else {
      roots.push(record);
    }
  }

  const ordered: WorktreeTreeItem[] = [];
  for (const root of roots) {
    ordered.push({ record: root, depth: 0 });
    const children = childrenByParent.get(root.id) ?? [];
    for (const child of children) {
      ordered.push({ record: child, depth: 1 });
    }
  }
  return ordered;
}

function repoBaseName(repoRoot?: string): string {
  if (!repoRoot) return '';
  const trimmed = repoRoot.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || repoRoot;
}

function resolveErrorText(err: unknown, errorMap: Record<WorktreeErrorCode, string>): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code in errorMap) {
      return errorMap[code as WorktreeErrorCode];
    }
  }
  return errorMap.WORKTREE_OPERATION_FAILED;
}

const EMPTY_WORKTREES: WorkspaceWorktreeRecord[] = [];

export const ProjectWorktreesSection: React.FC<ProjectWorktreesSectionProps> = ({ projectId }) => {
  const { t } = useI18n();
  const wtCopy = t.worktree;

  const worktrees = useWorktreeStore((state) => state.worktreesByProject[projectId] ?? EMPTY_WORKTREES);
  const loadWorktrees = useWorktreeStore((state) => state.loadWorktrees);
  const attachRepoWorktree = useWorktreeStore((state) => state.attachRepoWorktree);
  const createWorktree = useWorktreeStore((state) => state.createWorktree);

  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachPath, setAttachPath] = useState('');
  const [attachName, setAttachName] = useState('');
  const [attachNote, setAttachNote] = useState('');
  const [attachBusy, setAttachBusy] = useState(false);
  const [childParent, setChildParent] = useState<WorkspaceWorktreeRecord | null>(null);
  const [childName, setChildName] = useState('');
  const [childNote, setChildNote] = useState('');
  const [childBusy, setChildBusy] = useState(false);

  useEffect(() => {
    void loadWorktrees(projectId);
  }, [projectId, loadWorktrees]);

  const treeItems = useMemo(() => buildWorktreeTree(worktrees), [worktrees]);
  const reviewingWorktree = useMemo(
    () => worktrees.find((item) => item.id === reviewingId) ?? null,
    [worktrees, reviewingId],
  );

  const handleChooseRepoFolder = async () => {
    try {
      const selected = await ipcService.invokeDomain<string | null>(
        IPC_DOMAINS.WORKSPACE,
        'selectDirectory',
      );
      if (typeof selected === 'string' && selected.trim()) {
        setAttachPath(selected.trim());
      }
    } catch {
      // User cancelled or web mode without native picker
    }
  };

  const handleAttachSubmit = async () => {
    if (!attachPath.trim() || attachBusy) return;
    setAttachBusy(true);
    try {
      await attachRepoWorktree({
        projectId,
        repoPath: attachPath.trim(),
        name: attachName.trim() || undefined,
        note: attachNote.trim() || undefined,
      });
      toast.success(wtCopy.attachSuccess);
      setAttachOpen(false);
      setAttachPath('');
      setAttachName('');
      setAttachNote('');
    } catch (err) {
      toast.error(resolveErrorText(err, wtCopy.errors));
    } finally {
      setAttachBusy(false);
    }
  };

  const handleCreateChildSubmit = async () => {
    if (!childParent || childBusy) return;
    setChildBusy(true);
    try {
      await createWorktree({
        projectId,
        repoRoot: childParent.repoRoot,
        parentWorktreeId: childParent.id,
        kind: 'session',
        name: childName.trim() || undefined,
        note: childNote.trim() || undefined,
      });
      toast.success(wtCopy.childCreatedSuccess);
      setChildParent(null);
      setChildName('');
      setChildNote('');
    } catch (err) {
      toast.error(resolveErrorText(err, wtCopy.errors));
    } finally {
      setChildBusy(false);
    }
  };

  return (
    <section
      data-testid="project-space-card-worktrees"
      className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <h3 className="truncate text-xs font-medium text-zinc-200">{wtCopy.sectionTitle}</h3>
        </div>
        <Button
          size="sm"
          variant="ghost"
          leftIcon={<Plus className="h-3 w-3" />}
          data-testid="project-worktrees-attach-open"
          onClick={() => setAttachOpen(true)}
          className="!px-2 !py-1 text-[11px]"
        >
          {wtCopy.attachButton}
        </Button>
      </div>

      {treeItems.length === 0 ? (
        <p className="mt-2 text-[11px] leading-4 text-zinc-500" data-testid="project-worktrees-empty">
          {wtCopy.sectionEmpty}
        </p>
      ) : (
        <div className="mt-2.5 space-y-2" data-testid="project-worktrees-list">
          {treeItems.map(({ record, depth }) => (
            <div
              key={record.id}
              data-testid={`project-worktree-item-${record.id}`}
              data-depth={depth}
              className={`rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2 ${
                depth > 0 ? 'ml-4 border-l-2 border-l-zinc-700' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <FolderGit2 className="h-3 w-3 shrink-0 text-zinc-500" />
                    <span className="truncate text-xs font-medium text-zinc-200">
                      {repoBaseName(record.repoRoot)}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-400">
                    {record.branchName}
                  </div>
                </div>
                <Badge
                  className={`shrink-0 text-[10px] ${STATUS_BADGE_CLASS[record.status]}`}
                  data-testid={`project-worktree-status-${record.id}`}
                >
                  {wtCopy.status[record.status]}
                </Badge>
              </div>

              {record.note && (
                <p className="mt-1.5 line-clamp-2 text-[11px] text-zinc-400" data-testid={`project-worktree-note-${record.id}`}>
                  {record.note}
                </p>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`project-worktree-review-${record.id}`}
                  onClick={() => setReviewingId(record.id)}
                  className="!px-2 !py-1 text-[11px]"
                >
                  {wtCopy.reviewButton}
                </Button>
                {record.parentWorktreeId === null && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`project-worktree-new-child-${record.id}`}
                    onClick={() => setChildParent(record)}
                    className="!px-2 !py-1 text-[11px]"
                  >
                    {wtCopy.newChildButton}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Attach Repo Copy Modal (Orca folder-to-repo attachment) */}
      <Modal
        isOpen={attachOpen}
        onClose={() => setAttachOpen(false)}
        title={wtCopy.attachModalTitle}
        size="md"
        footer={(
          <ModalFooter
            onCancel={() => setAttachOpen(false)}
            onConfirm={() => { void handleAttachSubmit(); }}
            confirmText={attachBusy ? wtCopy.attachSubmitting : wtCopy.attachSubmit}
            confirmDisabled={attachBusy || !attachPath.trim()}
          />
        )}
      >
        <div className="space-y-3" data-testid="project-worktrees-attach-modal">
          <div>
            <label className="mb-1 block text-xs text-zinc-300" htmlFor="worktree-attach-path">
              {wtCopy.attachPathLabel}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="worktree-attach-path"
                type="text"
                value={attachPath}
                onChange={(event) => setAttachPath(event.target.value)}
                placeholder={wtCopy.attachPathPlaceholder}
                data-testid="project-worktrees-attach-path"
                className="min-w-0 flex-1 truncate rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
              />
              <Button
                size="sm"
                variant="secondary"
                leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
                onClick={() => { void handleChooseRepoFolder(); }}
                data-testid="project-worktrees-attach-browse"
              >
                {wtCopy.attachChooseFolder}
              </Button>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-300" htmlFor="worktree-attach-name">
              {wtCopy.attachNameLabel}
            </label>
            <input
              id="worktree-attach-name"
              type="text"
              value={attachName}
              onChange={(event) => setAttachName(event.target.value)}
              placeholder={wtCopy.attachNamePlaceholder}
              data-testid="project-worktrees-attach-name"
              className="w-full truncate rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-300" htmlFor="worktree-attach-note">
              {wtCopy.attachNoteLabel}
            </label>
            <input
              id="worktree-attach-note"
              type="text"
              value={attachNote}
              onChange={(event) => setAttachNote(event.target.value)}
              placeholder={wtCopy.attachNotePlaceholder}
              data-testid="project-worktrees-attach-note"
              className="w-full truncate rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
            />
          </div>
        </div>
      </Modal>

      {/* New Child Copy Modal */}
      <Modal
        isOpen={Boolean(childParent)}
        onClose={() => setChildParent(null)}
        title={wtCopy.childPromptTitle}
        size="sm"
        footer={(
          <ModalFooter
            onCancel={() => setChildParent(null)}
            onConfirm={() => { void handleCreateChildSubmit(); }}
            confirmText={childBusy ? wtCopy.attachSubmitting : wtCopy.newChildButton}
            confirmDisabled={childBusy}
          />
        )}
      >
        <div className="space-y-3" data-testid="project-worktrees-child-modal">
          <p className="text-xs text-zinc-400">{wtCopy.childPromptHint}</p>
          <div>
            <label className="mb-1 block text-xs text-zinc-300" htmlFor="worktree-child-name">
              {wtCopy.attachNameLabel}
            </label>
            <input
              id="worktree-child-name"
              type="text"
              value={childName}
              onChange={(event) => setChildName(event.target.value)}
              placeholder={wtCopy.attachNamePlaceholder}
              data-testid="project-worktrees-child-name"
              className="w-full truncate rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-300" htmlFor="worktree-child-note">
              {wtCopy.attachNoteLabel}
            </label>
            <input
              id="worktree-child-note"
              type="text"
              value={childNote}
              onChange={(event) => setChildNote(event.target.value)}
              placeholder={wtCopy.attachNotePlaceholder}
              data-testid="project-worktrees-child-note"
              className="w-full truncate rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
            />
          </div>
        </div>
      </Modal>

      {/* Review Changes Modal */}
      <WorktreeReviewModal
        worktree={reviewingWorktree}
        projectId={projectId}
        isOpen={Boolean(reviewingWorktree)}
        onClose={() => setReviewingId(null)}
        onMutated={() => { void loadWorktrees(projectId); }}
      />
    </section>
  );
};
