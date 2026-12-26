// ============================================================================
// RoleMemoryCandidates — 专家记忆行旁展示待确认的冲突更新建议
// ============================================================================

import React, { useState } from 'react';
import { Check, X } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { RolePanelMemory, RolePanelMemoryCandidate } from '@shared/contract/roleAssets';
import ipcService from '../../../services/ipcService';
import { useI18n } from '../../../hooks/useI18n';
import { getMemoryConfirmWords } from '../../../i18n/memoryConfirm';
import { getScopedMemoryReviewCopy } from '../../../i18n/scopedMemoryReview';
import { Badge, Button } from '../../primitives';

interface RoleMemoryCandidatesProps {
  roleId: string;
  memory: RolePanelMemory;
  onChanged: () => void;
}

export const RoleMemoryCandidates: React.FC<RoleMemoryCandidatesProps> = ({
  roleId,
  memory,
  onChanged,
}) => {
  const { t, language } = useI18n();
  const copy = getScopedMemoryReviewCopy(language);
  const { adoptManualReplacement } = getMemoryConfirmWords(language);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const candidates = memory.pendingCandidates;
  if (!candidates || candidates.length === 0) return null;

  const handleReview = async (candidate: RolePanelMemoryCandidate, decision: 'approve' | 'reject') => {
    setBusyId(candidate.candidateId);
    setError(null);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.ROLES, 'reviewMemoryCandidate', {
        roleId,
        candidateId: candidate.candidateId,
        decision,
      });
      onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('stale-base') || msg.includes('STALE_BASE')) {
        setError(copy.staleError);
      } else if (msg.includes('not-candidate') || msg.includes('NOT_CANDIDATE')) {
        setError(copy.alreadyHandledError);
      } else {
        setError(copy.reviewFailed);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-2.5 space-y-2" data-testid="role-memory-candidates">
      {candidates.map((candidate) => {
        const isBusy = busyId !== null;
        return (
          <div
            key={candidate.candidateId}
            data-testid="role-memory-candidate-card"
            className="rounded-md border border-amber-500/35 bg-amber-500/5 p-2.5"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge className="border-amber-500/40 bg-amber-500/15 text-[10px] text-badge-warning">
                {t.settings.memory.entries.statusLabels.candidate}
              </Badge>
              <span className="font-medium text-zinc-200">{copy.pendingTitle}</span>
            </div>
            <div className="mt-1 text-xs text-zinc-400">
              {candidate.stale ? copy.staleHint : adoptManualReplacement(memory.name)}
            </div>
            <pre
              data-testid="role-memory-candidate-content"
              className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-zinc-700/60 bg-zinc-950/70 p-2 text-xs text-zinc-300"
            >
              {candidate.content}
            </pre>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={isBusy || candidate.stale}
                loading={busyId === candidate.candidateId}
                leftIcon={<Check className="h-3 w-3" />}
                onClick={() => { void handleReview(candidate, 'approve'); }}
                data-testid="role-memory-candidate-approve"
              >
                {copy.approve}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isBusy}
                leftIcon={<X className="h-3 w-3" />}
                onClick={() => { void handleReview(candidate, 'reject'); }}
                data-testid="role-memory-candidate-reject"
              >
                {copy.reject}
              </Button>
            </div>
          </div>
        );
      })}
      {error ? (
        <div className="text-xs text-badge-danger" data-testid="role-memory-candidate-error">
          {error}
        </div>
      ) : null}
    </div>
  );
};
