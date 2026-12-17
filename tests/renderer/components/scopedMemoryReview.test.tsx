// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockInvokeDomain = vi.hoisted(() => vi.fn());
const mockLanguage = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: mockInvokeDomain },
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({
      language: mockLanguage.current,
      t: mockLanguage.current === 'en' ? en : zh,
    }),
  };
});

import { RoleMemoryCandidates } from '../../../src/renderer/components/features/expert/RoleMemoryCandidates';
import {
  ScopedCandidateDetailPanel,
  ScopedOriginalPendingBanner,
} from '../../../src/renderer/components/features/settings/tabs/ScopedCandidateReviewPanel';
import type { RolePanelMemory } from '../../../src/shared/contract/roleAssets';
import type { MemoryEntry } from '../../../src/shared/contract/memory';

const ROLE_MEMORY: RolePanelMemory = {
  filename: 'client-meeting.md',
  name: 'Client meeting preference',
  description: 'Recurring client meeting day',
  content: 'Client preference: we meet on Wednesday every week.',
  updatedAt: '2026-12-15T00:00:00.000Z',
  pendingCandidates: [
    {
      candidateId: 'role-candidate:coord:client-meeting-pending-12345678-abcdef12.md',
      filename: 'client-meeting-pending-12345678-abcdef12.md',
      supersedes: 'client-meeting.md',
      name: 'Client meeting preference',
      description: 'Recurring client meeting day',
      content: 'Client preference: we meet on Tuesday every week.',
      updatedAt: '2026-12-15T00:01:00.000Z',
      stale: false,
      actor: 'auto_review',
    },
  ],
};

const PROJECT_CANDIDATE: MemoryEntry = {
  id: 'project-candidate:abc123:client-meeting-pending-12345678-abcdef12.md',
  schemaVersion: 2,
  status: 'candidate',
  deprecatedBy: null,
  supersedes: 'client-meeting.md',
  kind: 'project',
  scope: 'project',
  title: 'Client meeting preference',
  summary: 'Recurring client meeting day',
  content: 'Client preference: we meet on Tuesday every week.',
  source: { kind: 'light_file', sourceOfTruth: 'light_file', filePath: 'client-meeting-pending-12345678-abcdef12.md' },
  evidence: [{ filePath: 'client-meeting.md', source: 'scoped-manual-guard' }],
  projectPath: '/tmp/ws',
  sessionId: null,
  confidence: 1,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  scopedCandidate: {
    targetEntryId: 'project:abc123:client-meeting.md',
    stale: false,
    baseHash: 'abcdef1234567890',
  },
};

describe('RoleMemoryCandidates and ScopedCandidateReviewPanel', () => {
  beforeEach(() => {
    mockInvokeDomain.mockReset();
    mockLanguage.current = 'zh';
  });

  it('renders role pending candidate beside original in zh and triggers reviewMemoryCandidate on approve/reject', async () => {
    mockInvokeDomain.mockResolvedValue({ ok: true });
    const onChanged = vi.fn();
    render(<RoleMemoryCandidates roleId="coord" memory={ROLE_MEMORY} onChanged={onChanged} />);

    expect(screen.getByTestId('role-memory-candidate-content').textContent).toContain('Tuesday');
    expect(screen.getByText(/采纳后将替换你手写的记忆/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('role-memory-candidate-approve'));
    await waitFor(() => {
      expect(mockInvokeDomain).toHaveBeenCalledWith('domain:roles', 'reviewMemoryCandidate', {
        roleId: 'coord',
        candidateId: ROLE_MEMORY.pendingCandidates![0].candidateId,
        decision: 'approve',
      });
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('disables approve for stale role candidate in en', () => {
    mockLanguage.current = 'en';
    const staleMemory: RolePanelMemory = {
      ...ROLE_MEMORY,
      pendingCandidates: [{ ...ROLE_MEMORY.pendingCandidates![0], stale: true }],
    };
    render(<RoleMemoryCandidates roleId="coord" memory={staleMemory} onChanged={vi.fn()} />);
    expect((screen.getByTestId('role-memory-candidate-approve') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/no longer replace it/i)).toBeTruthy();
  });

  it('renders ScopedCandidateDetailPanel and ScopedOriginalPendingBanner with approve/reject callbacks', () => {
    mockLanguage.current = 'en';
    const onReview = vi.fn();
    const { rerender } = render(
      <ScopedCandidateDetailPanel
        candidate={PROJECT_CANDIDATE}
        originalTitle="Client meeting preference"
        busy={false}
        onReview={onReview}
      />,
    );
    expect(screen.getByTestId('scoped-candidate-detail-content').textContent).toContain('Tuesday');
    expect(screen.getByText(/Adopting this replaces your hand-written entry/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('scoped-candidate-reject'));
    expect(onReview).toHaveBeenCalledWith(PROJECT_CANDIDATE.id, 'reject');

    rerender(
      <ScopedOriginalPendingBanner
        originalTitle="Client meeting preference"
        candidates={[{ ...PROJECT_CANDIDATE, scopedCandidate: { ...PROJECT_CANDIDATE.scopedCandidate!, stale: true } }]}
        busy={false}
        onReview={onReview}
      />,
    );
    expect((screen.getByTestId('scoped-original-pending-approve') as HTMLButtonElement).disabled).toBe(true);
  });
});
