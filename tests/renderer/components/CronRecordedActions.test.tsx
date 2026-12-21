// @vitest-environment jsdom
import { malformedCronReply } from '../../unit/cron/malformedCronReply';
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CronEventDecision, CronJobExecution, Message } from '@shared/contract';
import { CronRunMessageFrame } from '../../../src/renderer/components/features/chat/MessageBubble/CronRunMessageFrame';
import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import { CronRunSessionStatusBar } from '../../../src/renderer/components/features/chat/CronRunSessionStatusBar';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { en } from '../../../src/renderer/i18n/en';

const io = vi.hoisted(() => ({ decisions: vi.fn(), executions: vi.fn(), parked: vi.fn() }));
vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: { getEventDecisions: io.decisions, getExecutions: io.executions },
}));
vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: { listParkedApprovals: io.parked },
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: en, language: 'en' }) }));

const source = [
  'Your confirmation is needed before sending.',
  '<cron_summary>Authorize sending to finish.\nartifact: findings.md</cron_summary>',
  '<cron_alert>Approval required to send this reply.</cron_alert>',
].join('\n');
const misleading = /confirmation is needed|authorize sending|approval required/i;
const execution: CronJobExecution = {
  id: 'observe-run', jobId: 'job', sessionId: 'observe-session', status: 'completed',
  scheduledAt: 1, completedAt: 2, retryAttempt: 0,
  trigger: { kind: 'event', source: 'channel', accountId: 'feishu-test', eventIds: ['ping'], eventCount: 1, droppedCount: 0 },
  result: {
    agentType: 'default', prompt: 'Weekly status handoff',
    sessionId: 'observe-session',
    digest: { fullSummary: source, artifacts: ['findings.md'], notDone: true },
    alertReason: 'Approval required to send this reply.',
  },
};
const action: CronEventDecision = {
  id: 'action', jobId: 'job', runId: execution.id, kind: 'action',
  decision: 'would_act', createdAt: 1,
  reason: 'outbound action reply_to_event intercepted in observe mode',
  tool: 'reply_to_event', target: 'Weekly status group', summary: 'RR51-PONG received',
  matchedRule: 'channel message · chat Weekly status group',
};

function showSession(run = execution, tool?: string) {
  useSessionStore.setState({
    currentSessionId: run.sessionId,
    sessions: [{
      id: run.sessionId, title: 'Weekly status handoff', workingDirectory: '/workspace',
      origin: { kind: 'cron', id: run.jobId }, sourceRunId: run.id,
    } as SessionWithMeta],
    messages: tool ? [{
      id: 'tool-message', role: 'tool', content: '', timestamp: 1,
      toolResults: [{
        toolCallId: 'call_1', success: true,
        output: `${tool}: recorded, not executed (observe mode). This automation is in observe mode: nothing was sent. The intended action was logged for the user to review.`,
        metadata: { code: 'OBSERVE_MODE_RECORDED', observeMode: true, executionStarted: false, fromCache: false },
      }],
    } as Message] : [],
  });
  useCronStore.setState({ executionsByJobId: { [run.jobId]: [run] } });
}

function RunRecord({ run = execution }: { run?: CronJobExecution }) {
  return (
    <>
      <CronRunMessageFrame source={source} sessionId={run.sessionId} renderSlice={(text) => text} />
      <CronExecutionDetail execution={run} />
      <CronExecutionList executions={[run]} selectedExecutionId={run.id} onSelectExecution={() => {}} />
      <CronRunSessionStatusBar key={run.sessionId} sessionId={run.sessionId!} />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  useSessionStore.setState({ currentSessionId: null, sessions: [], messages: [] });
  useCronStore.setState({ executionsByJobId: {} });
});

it('shows the saved question and delivery notice when reopening a cron session', async () => {
  const run = { ...execution, trigger: undefined, result: undefined };
  showSession(run);
  useSessionStore.setState({
    messages: [{ id: 'reply', role: 'assistant', content: malformedCronReply, timestamp: 2 }],
  });
  io.decisions.mockResolvedValue([]);
  io.executions.mockResolvedValue([run]);
  const { container } = render(
    <CronRunMessageFrame source={useSessionStore.getState().messages[0].content}
      sessionId={run.sessionId} renderSlice={(text) => text} />,
  );
  await act(async () => {});
  expect(container.textContent).toContain('需要你拍板的一件事');
  expect(container.textContent).toContain('交付物核对说明');
  expect(screen.getByTestId('cron-alert-body').textContent).toContain('明确启示');
  expect(container.textContent).not.toMatch(/cron_|urgency|can_wait/);
});

it.each([
  ['group reply', action, undefined],
  ['mail reply', { ...action, tool: 'mail_send', target: 'inbox@example.test', matchedRule: 'mail message · account Test · mailbox INBOX' }, undefined],
  ['configured delivery', { ...action, tool: 'channel_reply' }, 'observe-mode'],
] as const)('renders a recorded, unsent %s in body, summaries and notices', async (_kind, row, pushNote) => {
  const run = { ...execution, pushNote };
  showSession(run, pushNote ? undefined : row.tool);
  io.executions.mockResolvedValue([run]);
  io.decisions.mockResolvedValue([row, { ...row, id: 'other', runId: 'old', target: 'Other destination' }]);
  const { container } = render(<RunRecord run={run} />);
  // Let the read finish before checking copy, so the loading state cannot satisfy the assertion.
  await act(async () => {});
  expect(container.textContent).not.toMatch(misleading);
  const body = screen.getByTestId('cron-run-observed-body');
  const summary = screen.getByTestId('cron-run-summary');
  const digest = await within(screen.getByTestId('cron-result-summary')).findByTestId('cron-recorded-actions');
  for (const surface of [body, summary, digest, screen.getByTestId('cron-alert-body'), screen.getByTestId('cron-result-alert-reason'), screen.getByTestId('cron-execution-incomplete-reason')]) {
    expect(surface.textContent).toContain('Action recorded and left unsent.');
    expect(surface.textContent).not.toMatch(misleading);
  }
  for (const surface of [body, digest]) {
    expect(surface.textContent).toContain(row.target);
    expect(surface.textContent).toContain(row.summary);
    expect(surface.textContent).toContain('Matched rule');
  }
  expect(summary.textContent).toContain('findings.md');
  expect(screen.getByTestId('cron-result-artifacts').textContent).toContain('findings.md');
  expect(container.textContent).not.toMatch(/Other destination|OBSERVE_MODE_RECORDED|mail_send|reply_to_event|channel_reply/);
  expect(screen.queryByTestId('cron-run-status-approve')).toBeNull();
  if (pushNote) expect(screen.getByTestId('cron-push-note-sentence').textContent).toContain('Action recorded and left unsent.');
});

it('keeps real pending approval controls and rejects stale evidence after switching runs', async () => {
  const manual = { ...execution, id: 'auto-run', sessionId: 'auto-session', status: 'running' as const };
  let settleObserve!: (rows: CronEventDecision[]) => void;
  io.decisions.mockImplementationOnce(() => new Promise((resolve) => { settleObserve = resolve; }))
    .mockResolvedValue([action, { ...action, runId: manual.id, kind: 'event' }]);
  io.executions.mockResolvedValue([execution, manual]);
  io.parked.mockResolvedValue([{
    id: 'approval', kind: 'tool_approval', sessionId: manual.sessionId, tool: 'reply_to_event',
    status: 'pending', requestedAt: 1, startedByAutomation: true,
  }]);
  showSession();
  const view = render(<RunRecord />);
  await act(async () => {});
  act(() => showSession(manual));
  view.rerender(<RunRecord run={manual} />);
  await act(async () => settleObserve([action, { ...action, runId: manual.id, kind: 'event' }]));
  expect(await screen.findByTestId('cron-run-status-approve')).toBeTruthy();
  expect(screen.getByTestId('cron-run-status-reject')).toBeTruthy();
  expect(screen.queryByTestId('cron-run-observed-body')).toBeNull();
  expect(screen.getByTestId('cron-result-summary').textContent).toMatch(misleading);
});

it('retains ordinary results when the ledger is unavailable, and uses the blocked result for the missing-record notice', async () => {
  io.decisions.mockRejectedValue(new Error('unavailable'));
  showSession();
  const { container } = render(<CronRunMessageFrame source="Weekly summary is ready." renderSlice={(text) => text} />);
  expect(await screen.findByText('Weekly summary is ready.')).toBeTruthy();
  act(() => showSession(execution, 'reply_to_event'));
  expect(await screen.findByTestId('cron-run-observed-body')).toBeTruthy();
  expect(container.textContent).toContain('Record details unavailable.');
  expect(container.textContent).not.toContain('Action recorded');
});

it('keeps verified action facts when the terminal refresh cannot read the ledger', async () => {
  const running = { ...execution, status: 'running' as const };
  io.decisions.mockResolvedValue([action]);
  showSession(running);
  const view = render(<CronExecutionDetail execution={running} />);
  const summary = screen.getByTestId('cron-result-summary');
  await within(summary).findByText(action.summary!);
  io.decisions.mockRejectedValue(new Error('refresh unavailable'));
  view.rerender(<CronExecutionDetail execution={execution} />);
  await act(async () => {});
  expect(io.decisions).toHaveBeenCalledTimes(2);
  expect(summary.textContent).toContain(action.summary);
  expect(summary.textContent).not.toMatch(misleading);
});
