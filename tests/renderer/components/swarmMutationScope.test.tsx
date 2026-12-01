// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { SwarmLaunchRequest } from '../../../src/shared/contract/swarm';

const { invokeMock, invokeDomainMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  invokeDomainMock: vi.fn(),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: invokeMock,
    invokeDomain: invokeDomainMock,
  },
}));

import { LaunchRequestCard } from '../../../src/renderer/components/features/swarm/LaunchRequestCard';
import { ApprovalCard } from '../../../src/renderer/components/TaskPanel/orchestration/components';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionLaunchApprovals } from '../../../src/renderer/hooks/useSessionLaunchApprovals';

const scope = { sessionId: 'session-scope', runId: 'run-scope' };

describe('scoped swarm mutations', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(true);
    invokeDomainMock.mockReset();
    useSwarmStore.getState().reset();
    useSwarmStore.getState().activateScope('session-scope', 'run-old');
    useSessionStore.setState({ currentSessionId: 'session-scope' });
  });

  afterEach(() => cleanup());

  it('rehydrates pending launches, preserves live decisions and accepts newer attempts of the same id', async () => {
    const request: SwarmLaunchRequest = {
      ...scope,
      id: 'request-replay',
      treeId: 'tree-scope',
      status: 'pending',
      requestedAt: 10,
      summary: 'Weekly report',
      agentCount: 2,
      dependencyCount: 0,
      writeAgentCount: 2,
      tasks: [],
    };
    invokeDomainMock.mockResolvedValue([request]);
    const { rerender } = renderHook(({ sessionId }) => useSessionLaunchApprovals(sessionId), {
      initialProps: { sessionId: scope.sessionId as string | null },
    });
    await waitFor(() => expect(useSwarmStore.getState().launchRequests).toEqual([request]));

    const approved: SwarmLaunchRequest = { ...request, status: 'approved', resolvedAt: 20 };
    useSwarmStore.getState().handleEvent({
      ...scope, treeId: request.treeId, type: 'swarm:launch:approved', timestamp: 20,
      data: { launchRequest: approved },
    });
    rerender({ sessionId: null });
    rerender({ sessionId: scope.sessionId });
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledTimes(2));
    expect(useSwarmStore.getState().launchRequests).toEqual([approved]);
    expect(useSwarmStore.getState().eventLog.map((event) => event.type)).toEqual([
      'swarm:launch:requested', 'swarm:launch:approved',
    ]);

    const nextAttempt = { ...request, requestedAt: 30 };
    invokeDomainMock.mockResolvedValue([nextAttempt]);
    rerender({ sessionId: null });
    rerender({ sessionId: scope.sessionId });
    await waitFor(() => expect(useSwarmStore.getState().launchRequests).toEqual([nextAttempt]));
  });

  it.each([
    ['zh', 'run_ended', undefined, '已作废', '应用重启时，这次运行已结束，因此没有派出任何团队成员。'],
    ['en', 'run_ended', undefined, 'Expired', 'This run ended when the app restarted, so no team members were sent.'],
    ['zh', 'timeout', 30, '已作废', '30 分钟内无人确认，因此没有派出任何团队成员。'],
    ['en', 'timeout', 30, 'Expired', 'Nobody confirmed within 30 minutes, so no team members were sent.'],
  ] as const)('renders the %s %s launch badge and reason without internal feedback', (language, voidReason, waitedMinutes, badge, reason) => {
    const previousLanguage = useAppStore.getState().language;
    useAppStore.setState({ language });
    try {
      const view = render(<LaunchRequestCard request={{
        ...scope,
        id: 'request-voided',
        treeId: 'tree-scope',
        status: 'rejected',
        requestedAt: 1,
        summary: 'Weekly report',
        agentCount: 2,
        dependencyCount: 0,
        writeAgentCount: 2,
        tasks: [{ id: 'writer', role: 'coder', task: 'Draft `report.md` with heading: # **Weekly report**.', tools: [], writeAccess: true }],
        voidReason,
        waitedMinutes,
        feedback: 'Auto-rejected after restart: run_ended_after_restart',
      }} />);
      expect(view.getByText(badge)).toBeTruthy();
      expect(view.getByText(reason)).toBeTruthy();
      expect(view.getByText('Draft report.md with heading: Weekly report.')).toBeTruthy();
      expect(view.getByTestId('swarm-launch-history').textContent).not.toMatch(/run_ended_after_restart|Auto-rejected/);
      expect(view.queryAllByRole('button')).toHaveLength(0);
    } finally {
      cleanup();
      useAppStore.setState({ language: previousLanguage });
    }
  });

  it('sends launch approval with the request session and run', async () => {
    const request: SwarmLaunchRequest = {
      id: 'request-1',
      ...scope,
      treeId: 'tree-scope',
      status: 'pending',
      requestedAt: 1,
      summary: 'scope launch',
      agentCount: 1,
      dependencyCount: 0,
      writeAgentCount: 0,
      tasks: [{
        id: 'task-1',
        role: 'reviewer',
        task: 'review',
        tools: [],
        writeAccess: false,
      }],
    };
    const view = render(<LaunchRequestCard request={request} />);

    // 轻量 DecisionCard：先选「批准」选项，再点 primary 确认
    fireEvent.click(view.getByRole('button', { name: /^启动/ }));
    fireEvent.click(view.getByRole('button', { name: '允许' }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_APPROVE_LAUNCH, {
        ...scope,
        requestId: 'request-1',
        feedback: undefined,
      });
    });
    expect(useSwarmStore.getState().activeSessionId).toBe('session-scope');
    expect(useSwarmStore.getState().activeRunId).toBe('run-scope');
  });

  it('does not reactivate an approved run after the user switched scope', async () => {
    let resolveApproval: ((approved: boolean) => void) | undefined;
    invokeMock.mockImplementation(() => new Promise<boolean>((resolve) => {
      resolveApproval = resolve;
    }));
    const request: SwarmLaunchRequest = {
      id: 'request-late',
      ...scope,
      treeId: 'tree-scope',
      status: 'pending',
      requestedAt: 1,
      summary: 'scope launch',
      agentCount: 1,
      dependencyCount: 0,
      writeAgentCount: 0,
      tasks: [],
    };
    const view = render(<LaunchRequestCard request={request} />);

    fireEvent.click(view.getByRole('button', { name: /^启动/ }));
    fireEvent.click(view.getByRole('button', { name: '允许' }));
    useSessionStore.setState({ currentSessionId: 'session-next' });
    useSwarmStore.getState().activateScope('session-next', 'run-next');
    resolveApproval?.(true);

    await waitFor(() => {
      expect(useSwarmStore.getState().activeSessionId).toBe('session-next');
      expect(useSwarmStore.getState().activeRunId).toBe('run-next');
    });
  });

  it('ignores duplicate approve/reject while a launch decision is in flight', async () => {
    let resolveApproval: ((approved: boolean) => void) | undefined;
    invokeMock.mockImplementation(() => new Promise<boolean>((resolve) => {
      resolveApproval = resolve;
    }));
    const request: SwarmLaunchRequest = {
      id: 'request-double',
      ...scope,
      treeId: 'tree-scope',
      status: 'pending',
      requestedAt: 1,
      summary: 'scope launch',
      agentCount: 1,
      dependencyCount: 0,
      writeAgentCount: 0,
      tasks: [],
    };
    const view = render(<LaunchRequestCard request={request} />);

    // 轻量卡无反馈框；选中批准后确认在途时 Esc/重复确认必须被吞
    fireEvent.click(view.getByRole('button', { name: /^启动/ }));
    fireEvent.click(view.getByRole('button', { name: '允许' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(view.getByRole('button', { name: '允许' }));

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_APPROVE_LAUNCH, expect.anything());

    resolveApproval?.(true);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
  });

  it('Esc 只收起 swarm 启动卡，不发 reject IPC', () => {
    const request: SwarmLaunchRequest = {
      id: 'request-collapse',
      ...scope,
      treeId: 'tree-scope',
      status: 'pending',
      requestedAt: 1,
      summary: 'scope launch',
      agentCount: 1,
      dependencyCount: 0,
      writeAgentCount: 0,
      tasks: [],
    };
    const view = render(<LaunchRequestCard request={request} />);

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(view.getByTestId('swarm-launch-collapsed')).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('sends plan rejection with run scope and agent identity', async () => {
    const view = render(
      <ApprovalCard
        scope={scope}
        review={{
          id: 'plan-1',
          agentId: 'agent-reviewer',
          content: 'plan',
          status: 'pending',
          requestedAt: 1,
        }}
      />,
    );
    fireEvent.change(view.getByPlaceholderText('可选反馈；驳回时填写原因'), {
      target: { value: '需要补测试' },
    });
    fireEvent.click(view.getByRole('button', { name: '驳回' }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_REJECT_PLAN, {
        ...scope,
        agentId: 'agent-reviewer',
        planId: 'plan-1',
        feedback: '需要补测试',
      });
    });
  });
});
