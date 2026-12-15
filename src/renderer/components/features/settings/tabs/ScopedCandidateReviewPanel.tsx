// ============================================================================
// ScopedCandidateReviewPanel — 设置 > 记忆页的项目层冲突候选审阅区
// ============================================================================
// 1. ScopedCandidateDetailPanel：选中 project-candidate:* 行时替换通用状态/编辑表单，
//    只允许通过显式同域 review 采纳或保留当前版本（不能经状态下拉框直接激活）。
// 2. ScopedOriginalPendingBanner：选中原 project:* 条目时，在编辑器旁并排展示待审阅建议。
// ============================================================================

import React from 'react';
import { Check, X } from 'lucide-react';
import type { MemoryEntry } from '@shared/contract/memory';
import { useI18n } from '../../../../hooks/useI18n';
import { getMemoryConfirmWords } from '../../../../i18n/memoryConfirm';
import { getScopedMemoryReviewCopy } from '../../../../i18n/scopedMemoryReview';
import { Badge, Button } from '../../../primitives';

interface ScopedCandidateDetailPanelProps {
  candidate: MemoryEntry;
  originalTitle: string;
  busy: boolean;
  onReview: (candidateId: string, decision: 'approve' | 'reject') => void;
}

export const ScopedCandidateDetailPanel: React.FC<ScopedCandidateDetailPanelProps> = ({
  candidate,
  originalTitle,
  busy,
  onReview,
}) => {
  const { t, language } = useI18n();
  const copy = getScopedMemoryReviewCopy(language);
  const { adoptManualReplacement } = getMemoryConfirmWords(language);
  const stale = Boolean(candidate.scopedCandidate?.stale);
  const isPending = candidate.status === 'candidate';

  return (
    <div
      className="space-y-3 rounded-md border border-amber-500/35 bg-amber-500/5 p-3"
      data-testid="scoped-candidate-detail-panel"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge className="border-amber-500/40 bg-amber-500/15 text-[10px] text-badge-warning">
          {t.settings.memory.entries.statusLabels[candidate.status]}
        </Badge>
        <span className="font-medium text-zinc-200">{candidate.title}</span>
      </div>
      <div className="text-xs text-zinc-400">
        {stale ? copy.staleHint : isPending ? adoptManualReplacement(originalTitle) : copy.alreadyHandledError}
      </div>
      {candidate.summary ? (
        <div className="text-xs text-zinc-400">{candidate.summary}</div>
      ) : null}
      <pre
        data-testid="scoped-candidate-detail-content"
        className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-zinc-700/60 bg-zinc-950/70 p-2.5 text-xs leading-relaxed text-zinc-300"
      >
        {candidate.content}
      </pre>
      {isPending ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy || stale}
            leftIcon={<Check className="h-3 w-3" />}
            onClick={() => onReview(candidate.id, 'approve')}
            data-testid="scoped-candidate-approve"
          >
            {copy.approve}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            leftIcon={<X className="h-3 w-3" />}
            onClick={() => onReview(candidate.id, 'reject')}
            data-testid="scoped-candidate-reject"
          >
            {copy.reject}
          </Button>
        </div>
      ) : null}
    </div>
  );
};

interface ScopedOriginalPendingBannerProps {
  originalTitle: string;
  candidates: MemoryEntry[];
  busy: boolean;
  onReview: (candidateId: string, decision: 'approve' | 'reject') => void;
}

export const ScopedOriginalPendingBanner: React.FC<ScopedOriginalPendingBannerProps> = ({
  originalTitle,
  candidates,
  busy,
  onReview,
}) => {
  const { t, language } = useI18n();
  const copy = getScopedMemoryReviewCopy(language);
  const { adoptManualReplacement } = getMemoryConfirmWords(language);

  if (candidates.length === 0) return null;

  return (
    <div className="space-y-2" data-testid="scoped-original-pending-candidates">
      {candidates.map((candidate) => {
        const stale = Boolean(candidate.scopedCandidate?.stale);
        return (
          <div
            key={candidate.id}
            data-testid="scoped-original-pending-card"
            className="rounded-md border border-amber-500/35 bg-amber-500/5 p-2.5"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge className="border-amber-500/40 bg-amber-500/15 text-[10px] text-badge-warning">
                {t.settings.memory.entries.statusLabels.candidate}
              </Badge>
              <span className="font-medium text-zinc-200">{copy.pendingTitle}</span>
            </div>
            <div className="mt-1 text-xs text-zinc-400">
              {stale ? copy.staleHint : adoptManualReplacement(originalTitle)}
            </div>
            <pre
              data-testid="scoped-original-pending-content"
              className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-zinc-700/60 bg-zinc-950/70 p-2 text-xs text-zinc-300"
            >
              {candidate.content}
            </pre>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={busy || stale}
                leftIcon={<Check className="h-3 w-3" />}
                onClick={() => onReview(candidate.id, 'approve')}
                data-testid="scoped-original-pending-approve"
              >
                {copy.approve}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                leftIcon={<X className="h-3 w-3" />}
                onClick={() => onReview(candidate.id, 'reject')}
                data-testid="scoped-original-pending-reject"
              >
                {copy.reject}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
