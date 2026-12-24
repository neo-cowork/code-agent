// @vitest-environment jsdom
// ============================================================================
// P2.2 Targeted Renderer Tests:
//   - DiscussionStream structured badges (question, merge_ready, handoff)
//   - MemberInputBar resumable done member vs non-resumable member & rejections
//   - SessionAgentsPanel preserved isolated-copy badge & review hook
//   - LaunchRequestCard isolated-copy badge & inspect hook
// ============================================================================

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import { createScopedSwarmAgentId, createSwarmTraceStorageId, type SwarmEvent, type SwarmLaunchRequest } from '../../../src/shared/contract/swarm';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

let language: 'zh' | 'en' = 'zh';
const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: language === 'zh' ? zh : en, language }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { DiscussionStream } from '../../../src/renderer/components/features/swarm/DiscussionStream';
import { MemberInputBar } from '../../../src/renderer/components/features/expert/MemberInputBar';
import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { SessionTeamRecordView } from '../../../src/renderer/components/TaskPanel/SessionTeamRecordView';
import { LaunchRequestCard } from '../../../src/renderer/components/features/swarm/LaunchRequestCard';
import { teamProgress } from '../../../src/renderer/utils/teamProgress';
import type { AgentRow } from '../../../src/renderer/utils/agentRows';

function makeAgentMessageEvent(
  id: string,
  messageType: 'question' | 'merge_ready' | 'handoff',
  content: string,
  timestamp: number,
): SwarmEvent {
  return {
    type: 'swarm:agent:message',
    sessionId: 'session-1',
    runId: 'run-1',
    treeId: 'tree-1',
    timestamp,
    data: {
      agentId: 'coder-1',
      message: {
        id,
        from: 'coder-1',
        to: 'reviewer-1',
        content,
        messageType,
      },
    },
  };
}

describe('P2.2 Renderer UI', () => {
  beforeEach(() => {
    language = 'zh';
    invokeMock.mockReset().mockResolvedValue([]);
    invokeDomainMock.mockReset().mockResolvedValue(null);
    useSwarmStore.getState().reset();
    useSwarmStore.getState().activateScope('session-1', 'run-1');
    useSessionStore.setState({ sessions: [], currentSessionId: 'session-1', messages: [] });
    useAppStore.setState({ language: 'zh', pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {} });
  });

  afterEach(() => cleanup());

  describe('DiscussionStream structured inter-agent message badges', () => {
    it.each([
      ['zh', zh.expert.memberBar.discussion.messageBadges],
      ['en', en.expert.memberBar.discussion.messageBadges],
    ] as const)('renders localized badges for question, merge_ready, and handoff (%s)', (lang, badges) => {
      language = lang;
      const store = useSwarmStore.getState();
      store.handleEvent(makeAgentMessageEvent('m-q', 'question', 'Need schema clarification', 1000));
      store.handleEvent(makeAgentMessageEvent('m-m', 'merge_ready', 'Ready to review branch', 2000));
      store.handleEvent(makeAgentMessageEvent('m-h', 'handoff', 'Passing to verifier', 3000));

      render(<DiscussionStream previewCount={5} />);

      const renderedBadges = screen.getAllByTestId('discussion-message-badge');
      expect(renderedBadges).toHaveLength(3);
      expect(renderedBadges.map((el) => el.getAttribute('data-message-type'))).toEqual([
        'question',
        'merge_ready',
        'handoff',
      ]);
      expect(renderedBadges.map((el) => el.textContent)).toEqual([
        badges.question,
        badges.merge_ready,
        badges.handoff,
      ]);
    });
  });

  describe('MemberInputBar resumable done member support', () => {
    it('shows active input with resume placeholder for finished resumable member and displays resumed receipt', async () => {
      invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'resumed', persisted: true });

      render(
        <MemberInputBar
          sessionId="session-1"
          runId="run-1"
          member={{ key: 'coder-1', kind: 'expert', name: 'coder', displayName: '研发', live: false, resumable: true }}
        />,
      );

      const input = screen.getByTestId('member-input') as HTMLTextAreaElement;
      expect(input.placeholder).toBe(zh.expert.memberBar.resumePlaceholder.replace('{name}', '研发'));
      fireEvent.change(input, { target: { value: '请补充边界测试' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('resumed'));
      expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.receiptResumed);
      expect(input.value).toBe('');
    });

    it('surfaces cancelled rejection clearly and keeps draft intact', async () => {
      invokeDomainMock.mockResolvedValue({ outcome: 'rejected', reason: 'cancelled' });

      render(
        <MemberInputBar
          sessionId="session-1"
          runId="run-1"
          member={{ key: 'coder-1', kind: 'expert', name: 'coder', displayName: '研发', live: false, resumable: true }}
        />,
      );

      const input = screen.getByTestId('member-input') as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: '再改一下' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('rejected'));
      expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.rejectCancelled);
      expect(input.value).toBe('再改一下');
    });

    it('keeps the receipt and the next draft while the same run is loading its record', async () => {
      invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'next_step', persisted: true });
      const scope = { sessionId: 'session-1', runId: 'team_1', treeId: 'team_1' };
      const bar = (runId: string, local: string) => (
        <MemberInputBar sessionId="session-1" runId={runId}
          member={{ key: createScopedSwarmAgentId(scope, local), kind: 'expert', name: 'explore', live: true }} />
      );
      const { rerender } = render(bar('team_1', 'agent_explore_0'));
      const box = () => screen.getByTestId<HTMLTextAreaElement>('member-input');
      fireEvent.change(box(), { target: { value: '只看中位数' } });
      fireEvent.keyDown(box(), { key: 'Enter' });
      await screen.findByText(zh.expert.memberBar.receiptDelivered);
      fireEvent.change(box(), { target: { value: '再看均值' } });

      // The stored record names the same run by its storage id.
      rerender(bar(createSwarmTraceStorageId(scope), 'agent_explore_0'));
      expect(screen.getByTestId('member-input-receipt').textContent).toContain('只看中位数');
      expect(box().value).toBe('再看均值');

      rerender(bar(createSwarmTraceStorageId(scope), 'agent_explore_1'));
      expect(screen.queryByTestId('member-input-receipt')).toBeNull();
      expect(box().value).toBe('');
    });

    it('keeps finishedHint when member is neither live nor resumable', () => {
      render(
        <MemberInputBar
          sessionId="session-1"
          runId="run-1"
          member={{ key: 'coder-1', kind: 'expert', name: 'coder', displayName: '研发', live: false, resumable: false }}
        />,
      );

      expect(screen.getByTestId('member-input-finished').textContent)
        .toBe(zh.expert.memberBar.finishedHint.replace('{name}', '研发'));
      expect(screen.queryByTestId('member-input')).toBeNull();
    });
  });

  describe('SessionAgentsPanel & LaunchRequestCard isolated-copy badges and hooks', () => {
    it('shows preserved isolated-copy badge and invokes onReviewMemberWorktree callback', async () => {
      const node: AgentTreeNode = {
        id: 'coder-wt',
        role: 'coder',
        status: 'completed',
        statusLabel: '已完成',
        children: [],
        worktreeState: {
          status: 'preserved',
          path: '/tmp/code-agent-worktrees/coder-wt',
          branch: 'agent/coder-wt',
          changedFiles: [{ path: 'src/app.ts', status: 'modified' }],
        },
        budgetSummary: {},
        evidenceRefs: [],
        sources: ['spawnGuard', 'parallelCoordinator', 'agentWorktree'],
      };
      const snapshot: AgentTreeSnapshot = {
        generatedAt: 1,
        roots: [node],
        nodes: [node],
        summary: { total: 1, running: 0, completed: 1, failed: 0, cancelled: 0, blocked: 0, withWorktree: 1, ownershipConflicts: [] },
      };
      invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => (
        domain === IPC_DOMAINS.AGENT && action === 'getTree' ? Promise.resolve(snapshot) : Promise.resolve(null)
      ));

      const onReview = vi.fn();
      render(<SessionAgentsPanel onReviewMemberWorktree={onReview} />);

      const badge = await screen.findByTestId('agents-panel-worktree-coder-wt');
      expect(badge.getAttribute('data-worktree-status')).toBe('preserved');
      expect(badge.textContent).toContain(zh.expert.memberBar.panel.worktreePendingReview);

      const reviewBtn = screen.getByTestId('agents-panel-worktree-review-coder-wt');
      fireEvent.click(reviewBtn);
      expect(onReview).toHaveBeenCalledTimes(1);
      expect(onReview.mock.calls[0][1]).toMatchObject({
        status: 'preserved',
        path: '/tmp/code-agent-worktrees/coder-wt',
        branch: 'agent/coder-wt',
        changedFileCount: 1,
      });
    });

    it('renders isolated-copy badge on writable tasks in LaunchRequestCard history and triggers hook', () => {
      const request: SwarmLaunchRequest = {
        id: 'req-1',
        sessionId: 'session-1',
        runId: 'run-1',
        treeId: 'tree-1',
        status: 'approved',
        requestedAt: 1000,
        resolvedAt: 2000,
        summary: 'Parallel implementation',
        agentCount: 2,
        dependencyCount: 0,
        writeAgentCount: 1,
        tasks: [
          { id: 't-write', role: 'coder', task: 'Edit module', tools: ['Read', 'Write'], writeAccess: true, worktreeBranch: 'agent/coder-0' },
          { id: 't-read', role: 'explore', task: 'Scan repo', tools: ['Read'], writeAccess: false },
        ],
      };
      const onInspect = vi.fn();
      render(<LaunchRequestCard request={request} onInspectIsolatedCopy={onInspect} />);

      const writeBadge = screen.getByTestId('swarm-launch-task-isolated-t-write');
      expect(writeBadge.textContent).toBe(zh.decisionCard.swarm.taskIsolatedCopy);
      expect(screen.queryByTestId('swarm-launch-task-isolated-t-read')).toBeNull();

      fireEvent.click(writeBadge);
      expect(onInspect).toHaveBeenCalledWith('t-write', 'agent/coder-0');
    });

    it('renders isolated-copy badge and review action inside SessionTeamRecordView team member cards', () => {
      const storageId = 'session-1::team_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa::shared';
      const row: AgentRow = {
        key: 'coder-team',
        kind: 'expert',
        name: '林晓',
        displayName: '林晓',
        roleId: 'coder',
        isLead: false,
        status: 'done',
        stoppable: false,
        member: {
          key: 'coder-team',
          roleId: 'coder',
          name: '林晓',
          isLead: false,
          status: 'completed',
          record: {
            runId: storageId,
            status: 'completed',
            error: null,
            failureCategory: null,
          },
        },
        worktreeInfo: {
          status: 'preserved',
          path: '/tmp/code-agent-worktrees/coder-team',
          branch: 'agent/coder-team',
          changedFileCount: 1,
        },
      };
      const progress = teamProgress(
        [row],
        storageId,
        [{
          seq: 1,
          postId: 'post-1',
          kind: 'submit',
          memberId: 'coder-team',
          taskId: 'task-1',
          workstreamId: 'team_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          goalId: 'goal-1',
          audience: [],
          originalPostIds: [],
          recordedAt: 2000,
        }],
        zh,
        [{ memberId: 'coder-team', role: 'coder', explicitName: '林晓', status: 'completed', received: 1, applied: 1, revision: 1 }],
      );
      const onReview = vi.fn();
      render(
        <SessionTeamRecordView
          sessionId="session-1"
          rows={[row]}
          team={{ record: null, progress }}
          launch={undefined}
          durableDetail={null}
          voiceCallLive={false}
          voiceActiveAgentId={null}
          stallLevels={new Map()}
          stoppingKey={null}
          stopHintKey={null}
          onStopRow={vi.fn()}
          onReviewMemberWorktree={onReview}
          renderOrdinaryRow={() => null}
        />,
      );

      const badge = screen.getByTestId('agents-panel-worktree-coder-team');
      expect(badge.getAttribute('data-worktree-status')).toBe('preserved');
      const reviewBtn = screen.getByTestId('agents-panel-worktree-review-coder-team');
      fireEvent.click(reviewBtn);
      expect(onReview).toHaveBeenCalledTimes(1);
      expect(onReview.mock.calls[0][1]).toMatchObject({
        status: 'preserved',
        path: '/tmp/code-agent-worktrees/coder-team',
        branch: 'agent/coder-team',
      });
    });
  });
});
