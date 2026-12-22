// @vitest-environment jsdom
// 停车写入审批行的四种互斥状态：待批 / 超时 / 用户拒绝 / 真中断，行内只出现一个状态词。
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { AgentFailureCode, HostReasonCode, type PermissionRequest } from '../../../src/shared/contract';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { APPROVAL_ANSWER_RESULT_GRACE_MS } from '../../../src/shared/constants';
import { en } from '../../../src/renderer/i18n/en';

const state = vi.hoisted(() => ({
  pending: null as PermissionRequest | null,
  live: false,
  resolved: [] as PermissionRequest[],
  parked: {} as Record<string, ReadonlySet<string>>,
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: en, language: 'en' }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (value: Record<string, unknown>) => unknown) => selector({
    resolvedPermissionRequests: { 'session-1': state.resolved },
    pendingPermissionRequest: state.pending,
    pendingPermissionSessionId: state.pending ? 'session-1' : null,
    queuedPermissionRequests: {},
    processingSessionIds: state.live ? new Set(['session-1']) : new Set<string>(),
    openPreview: vi.fn(),
    openSettingsTab: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/stores/parkedApprovalStore', () => ({
  useParkedToolCallIds: () => state.parked,
  useParkedApprovals: () => [],
}));
vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: (selector: (value: { sendPrompt: () => void }) => unknown) => selector({ sendPrompt: vi.fn() }),
}));

import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';

const WORDS = {
  pending: en.toolStepHumanize.pendingApprovalStatus,
  denied: en.outcomeWords['failed-approval-denied'].timeline.reason,
  timeout: en.outcomeWords['failed-timeout'].timeline.reason,
  interrupted: 'Interrupted',
};

function writeNode(extra: Partial<NonNullable<TraceNode['toolCall']>>): TraceNode {
  return {
    id: 'node-w', type: 'tool_call', content: '', timestamp: 1,
    toolCall: { id: 'call-w', name: 'Write', args: { file_path: '/outside/summary-en.md', content: 'x' }, ...extra },
  } as TraceNode;
}

function failed(code: HostReasonCode): TraceNode {
  return writeNode({
    success: false,
    result: 'denied',
    metadata: {
      failureCode: AgentFailureCode.PermissionDenied,
      hostReason: { code, modelText: 'x' },
    },
  });
}

function rowText(node: TraceNode, sessionId?: string) {
  const { container } = render(<ToolStepGroup nodes={[node]} sessionId={sessionId} />);
  return container.textContent ?? '';
}

afterEach(() => { cleanup(); state.pending = null; state.live = false; state.resolved = []; state.parked = {}; });

describe('parked Write row states', () => {
  it('approval timed out: not-written title + timeout reason, no "denied"', () => {
    const text = rowText(failed(HostReasonCode.PermissionDeniedTimeout));
    expect(text).toContain(en.deliveryExperience.notWritten);
    expect(text).toContain('summary-en.md');
    expect(text).toContain(WORDS.timeout);
    expect(text).not.toContain(WORDS.denied);
    expect(text).not.toContain(WORDS.pending);
  });

  it('user denied: keeps the approval-denied reason', () => {
    const text = rowText(failed(HostReasonCode.PermissionDeniedByUser));
    expect(text).toContain(en.deliveryExperience.notWritten);
    expect(text).toContain(WORDS.denied);
    expect(text).not.toContain(WORDS.timeout);
    expect(text).not.toContain(WORDS.pending);
  });

  it('pending approval: only "Approval needed", never interrupted/denied', () => {
    state.pending = {
      id: 'p1', sessionId: 'session-1', parentToolUseId: 'call-w', tool: 'Write', type: 'file_write',
      details: { path: '/outside/summary-en.md' } as PermissionRequest['details'], timestamp: 1,
    } as PermissionRequest;
    const text = rowText(writeNode({}));
    expect(text).toContain(WORDS.pending);
    expect(text).not.toContain(WORDS.interrupted);
    expect(text).not.toContain(WORDS.denied);
  });

  it('truly interrupted (no result, not live, nothing pending): "Interrupted", not approval wording', () => {
    const text = rowText(writeNode({}));
    expect(text).toContain(WORDS.interrupted);
    expect(text).not.toContain(WORDS.pending);
    expect(text).not.toContain(WORDS.denied);
  });

  it('parked (persisted) approval id: only "Approval needed", never interrupted', () => {
    state.parked = { 'session-1': new Set(['call-w']) };
    const text = rowText(writeNode({}), 'session-1');
    expect(text).toContain(WORDS.pending);
    expect(text).not.toContain(WORDS.interrupted);
    expect(text).not.toContain(WORDS.denied);
  });

  it('answered approval, result not here yet, session no longer live: not "Interrupted"', () => {
    state.resolved = [{
      id: 'p1', sessionId: 'session-1', parentToolUseId: 'call-w', tool: 'Write', type: 'file_write',
      details: { path: '/outside/summary-en.md' } as PermissionRequest['details'], timestamp: 1,
      resolved: true, decision: 'deny', answeredAt: Date.now(),
    } as PermissionRequest];
    const text = rowText(writeNode({}), 'session-1');
    expect(text).not.toContain(WORDS.interrupted);
    expect(text).not.toContain(WORDS.pending);
  });

  it('answered long ago and still no result: grace is over, reads "Interrupted" (no endless running)', () => {
    state.resolved = [{
      id: 'p1', sessionId: 'session-1', parentToolUseId: 'call-w', tool: 'Write', type: 'file_write',
      details: { path: '/outside/summary-en.md' } as PermissionRequest['details'], timestamp: 1,
      resolved: true, decision: 'allow' as PermissionRequest['decision'], answeredAt: Date.now() - APPROVAL_ANSWER_RESULT_GRACE_MS - 1000,
    } as PermissionRequest];
    const text = rowText(writeNode({}), 'session-1');
    expect(text).toContain(WORDS.interrupted);
    expect(text).not.toContain(WORDS.pending);
  });
});

function answer(decision: PermissionRequest['decision'] | 'allow', age = 0, parentToolUseId = 'call-w'): PermissionRequest {
  return {
    id: parentToolUseId + age, sessionId: 'session-1', parentToolUseId, tool: 'Write', type: 'file_write',
    details: { path: '/outside/summary-en.md' }, timestamp: 1, resolved: true, decision, answeredAt: Date.now() - age,
  } as PermissionRequest;
}

function group(node = writeNode({}), multi = false) {
  const read = { ...writeNode({ id: 'read', name: 'Read', success: true, result: 'ok' }), id: 'read' };
  return <ToolStepGroup nodes={multi ? [read, node] : [node]} sessionId="session-1" defaultExpanded />;
}

describe('delivered approval without a result', () => {
  for (const decision of ['deny', 'never', 'timeout'] as const) {
    for (const age of [0, 20000]) {
      it.each([false, true])(`${decision} at ${age}ms, multi=%s matches a delivered refusal`, multi => {
        state.resolved = [answer(decision, age)];
        const view = render(group(writeNode({}), multi));
        const text = view.container.textContent;
        const delivered = failed(decision === 'timeout' ? HostReasonCode.PermissionDeniedTimeout : HostReasonCode.PermissionDeniedByUser);
        // Host permission refusals carry executionStarted=false (distinct from generic failures in counts).
        delivered.toolCall!.metadata!.executionStarted = false;
        const status = multi ? en.toolGroup.statusPartial : en.toolGroup.statusFailed;
        const dot = view.queryByLabelText(status)?.className;
        view.rerender(group(delivered, multi));
        expect(text).toEqual(view.container.textContent);
        expect(dot).toEqual(view.getByLabelText(status).className);
        view.rerender(group(writeNode({}), multi));
        expect(view.getByTestId('tool-group-head-label').textContent).not.toMatch(/In progress|Interrupted/);
        expect(text).toContain(decision === 'timeout' ? WORDS.timeout : WORDS.denied);
        if (decision === 'timeout') expect(view.getByRole('button', { name: /Retry/ })).toBeTruthy();
      });
    }
  }

  it('a late success replaces the refusal', () => {
    state.resolved = [answer('deny')];
    const view = render(group());
    expect(view.getByTestId('tool-group-head-label').textContent).toContain(en.deliveryExperience.notWritten);
    view.rerender(group(writeNode({ success: true, result: 'ok' })));
    expect(view.getByTestId('tool-group-head-label').textContent).not.toContain(en.deliveryExperience.notWritten);
    expect(view.getByTestId('tool-group-head-label').textContent).not.toMatch(/Interrupted|In progress/);
  });

  it.each(['pending', 'parked'])('%s approval takes precedence', kind => {
    state.resolved = [answer('deny')];
    if (kind === 'pending') state.pending = { ...answer(undefined), resolved: false };
    else state.parked = { 'session-1': new Set(['call-w']) };
    expect(render(group()).getByTestId('tool-group-head-label').textContent).toContain(WORDS.pending);
  });

  it.each(['allow', 'once'] as const)('newer %s wins even when stored first', decision => {
    state.resolved = [answer(decision), answer('deny', 20000)];
    expect(render(group()).getByTestId('tool-group-head-label').textContent).toContain('In progress');
  });

  it.each(['reason', 'placeholder'])('interruption %s cannot hide the refusal', kind => {
    state.resolved = [answer('deny', 20000)];
    const node = kind === 'reason' ? { ...writeNode({}), metadata: { streamInterruptionReason: 'app-restart' as const } }
      : writeNode({ success: false, result: 'Tool call was cancelled before a result was recorded' });
    expect(render(group(node)).getByTestId('tool-group-head-label').textContent).toContain(en.deliveryExperience.notWritten);
  });

  it('a live session keeps waiting', () => {
    state.live = true;
    state.resolved = [answer('deny', 20000)];
    expect(render(group()).getByTestId('tool-group-head-label').textContent).toContain('In progress');
  });

  it('child denial leaves the delegation row alone', () => {
    const node = writeNode({ name: 'delegate_task' });
    const view = render(group(node));
    const original = view.container.textContent;
    expect(original).toBeTruthy();
    state.resolved = [answer('deny', 20000)];
    view.rerender(group(node));
    expect(view.container.textContent).toEqual(original);
  });

  it.each(['Task', 'workflow_orchestrate', 'Bash', 'Write'])('does not turn a nested %s denial into a refused parent', name => {
    const node = writeNode({ name, success: false, result: 'Tool call was cancelled before a result was recorded' });
    state.resolved = [{
      ...answer('deny', 20000),
      tool: name === 'Bash' ? 'Read' : name,
      ...(name === 'Write' ? { sourceMessageId: 'in-tool-ask' } : {}),
    }];
    expect(render(group(node)).getByTestId('interrupt-timeline-step').textContent).toContain(WORDS.interrupted);
  });

  it('a task row owns its outcome', () => {
    state.resolved = [answer('deny', 20000)];
    useBackgroundTaskStore.setState({ tasks: [{
      id: 'task', sessionId: 'session-1', toolCallId: 'call-w', status: 'running',
      source: 'shell', title: 'task', createdAt: 1, updatedAt: 1, events: [], outputRefs: [],
    }] });
    try {
      expect(render(group()).getByTestId('tool-group-head-label').textContent).toContain('In progress');
    } finally {
      useBackgroundTaskStore.setState({ tasks: [] });
    }
  });

  it('handoff without a task stays neutral', () => {
    state.resolved = [answer('deny', 20000)];
    const node = writeNode({ success: false, result: 'handoff', metadata: { code: 'HANDED_OFF_TO_BACKGROUND' } });
    expect(render(group(node)).getByTestId('tool-group-head-label').textContent).not.toContain(en.deliveryExperience.notWritten);
  });

  it('standalone trace row shows the delivered refusal', () => {
    state.resolved = [answer('deny', 20000)];
    const row = (node: TraceNode) => <TraceNodeRenderer node={node} sessionId="session-1" />;
    const view = render(row(writeNode({})));
    const text = view.container.textContent;
    view.rerender(row(failed(HostReasonCode.PermissionDeniedByUser)));
    expect(text).toEqual(view.container.textContent);
    expect(text).toContain(en.deliveryExperience.notWritten);
  });
});

describe('approval grace deadlines', () => {
  afterEach(() => { vi.useRealTimers(); });
  function mount() {
    vi.useFakeTimers();
    state.resolved = [answer('allow', 10000), answer('allow', 0, 'second')];
    return render(<ToolStepGroup sessionId="session-1" nodes={[writeNode({}),
      { ...writeNode({ id: 'second' }), id: 'second' }]} defaultExpanded />);
  }
  it('expires each allowed step on its own schedule', () => {
    const view = mount();
    const interrupted = () => view.queryAllByTestId('interrupt-timeline-step').length;
    expect(interrupted()).toBe(0);
    act(() => vi.advanceTimersByTime(4900));
    expect(interrupted()).toBe(0);
    act(() => vi.advanceTimersByTime(600));
    expect(interrupted()).toBe(1);
    act(() => vi.advanceTimersByTime(9400));
    expect(interrupted()).toBe(1);
    act(() => vi.advanceTimersByTime(600));
    expect(interrupted()).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('clears outstanding timers on unmount', () => {
    const view = mount();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
