// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { PermissionRequest } from '../../../src/shared/contract/permission';
import { TaskDashboardSummary } from '../../../src/renderer/components/TaskPanel/RunWorkbenchCards';
import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import {
  DelegationHeader,
  DelegationReceipt,
} from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { useRunWorkbenchModel } from '../../../src/renderer/hooks/useRunWorkbenchModel';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const sessionId = 'summary-session';
const task: Task = {
  id: 'weekly-summary', sessionId, source: 'delegate_task', title: 'Weekly summary',
  runId: 'delegation-run', metadata: { childRunId: 'writing-run' },
  toolCallId: 'delegate-call', status: 'running', createdAt: 1, updatedAt: 2,
  events: [], outputRefs: [],
};
const delegation: ToolCall = {
  id: 'delegate-call', name: 'delegate_task', arguments: {},
  result: { toolCallId: 'delegate-call', success: true, output: '' },
};
const approval: PermissionRequest = {
  id: 'approval-1', type: 'file_write', tool: 'Write', details: {}, timestamp: 1,
  turnOrigin: [{ senderKind: 'user', runId: 'writing-run' }],
};

function ApprovalSurfaces() {
  const model = useRunWorkbenchModel();
  const tasks = useBackgroundTaskStore((state) => state.tasks);
  const presentation = deriveDelegationPresentation(delegation, tasks, []);
  return (
    <>
      {presentation && (
        <>
          <DelegationHeader presentation={presentation} />
          <DelegationReceipt presentation={presentation} />
        </>
      )}
      <TaskDashboardSummary tasks={model.tasks} run={model.run} />
      <SessionAgentsPanel />
    </>
  );
}

let originalApp: ReturnType<typeof useAppStore.getState>;
let originalTasks: Task[];
let originalSession: string | null;

beforeEach(() => {
  originalApp = useAppStore.getState();
  originalTasks = useBackgroundTaskStore.getState().tasks;
  originalSession = useSessionStore.getState().currentSessionId;
  useSessionStore.setState({ currentSessionId: sessionId });
  useBackgroundTaskStore.setState({ tasks: [task] });
  useAppStore.setState({
    pendingPermissionRequest: null, pendingPermissionSessionId: null,
    queuedPermissionRequests: {}, resolvedPermissionRequests: {},
  });
});

afterEach(() => {
  cleanup();
  useAppStore.setState(originalApp);
  useBackgroundTaskStore.setState({ tasks: originalTasks });
  useSessionStore.setState({ currentSessionId: originalSession });
});

function taskBadge() {
  const row = screen.getAllByTestId('task-record-row').find((element) => element.dataset.taskStatus === 'in_progress');
  expect(row).toBeDefined();
  return within(row!).getByTestId('task-record-status');
}

const cases = [
  { lang: 'zh', waiting: '等你确认', chat: '正在处理', task: '进行中', member: '工作中' },
  { lang: 'en', waiting: 'Needs your approval', chat: 'is working', task: 'Running', member: 'Working' },
] as const;

describe('background task approval status', () => {
  it.each(cases)('shows matching current and queued approvals across all three surfaces in $lang', (copy) => {
    useAppStore.setState({ language: copy.lang });
    render(<ApprovalSurfaces />);
    const headline = screen.getByTestId('delegation-headline');
    const member = screen.getByTestId('agents-panel-status-weekly-summary');
    const expectWorking = () => {
      expect(headline.textContent).toContain(` · ${copy.chat}`);
      expect(taskBadge().textContent).toBe(copy.task);
      expect(member.textContent).toBe(copy.member);
    };
    const expectWaiting = () => {
      // Read all three labels before asserting so mutation failures report each surface.
      expect({
        headline: headline.textContent?.split(' · ').at(-1),
        task: taskBadge().textContent,
        member: member.textContent,
      }).toEqual({ headline: copy.waiting, task: copy.waiting, member: copy.waiting });
      expect(taskBadge().classList.contains('text-badge-warning')).toBe(true);
      expect(taskBadge().dataset.taskStatus).toBe('in_progress');
    };
    const app = useAppStore.getState();
    expectWorking();

    const other = { ...approval, id: 'other-approval', turnOrigin: [{ senderKind: 'user' as const, runId: 'another-task' }] };
    act(() => app.setPendingPermissionRequest(other, sessionId));
    expectWorking();
    act(() => app.enqueuePermissionRequest('other-session', approval));
    expectWorking();

    act(() => app.enqueuePermissionRequest(sessionId, approval));
    expectWaiting();
    act(() => app.dismissPermissionRequest(approval.id));
    expectWorking();

    act(() => app.setPendingPermissionRequest(approval, sessionId));
    expectWaiting();
    act(() => app.recordPermissionDecision(approval, 'allow', sessionId));
    expectWorking();

    const next = { ...approval, id: 'approval-2' };
    act(() => app.setPendingPermissionRequest(next, sessionId));
    expectWaiting();
    act(() => app.recordPermissionDecision(next, 'deny', sessionId));
    expectWorking();

    act(() => app.setPendingPermissionRequest({ ...next, resolved: true }, sessionId));
    expectWorking();
  });
});
