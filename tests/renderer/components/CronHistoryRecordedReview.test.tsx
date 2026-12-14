// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CronEventDecision, CronJobExecution, SessionAutomationRecord } from '@shared/contract';
import { CronCenterPanel } from '../../../src/renderer/components/features/cron/CronCenterPanel';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

const io = vi.hoisted(() => ({
  lookup: vi.fn(), decisions: vi.fn(), recent: vi.fn(), reviews: vi.fn(), parked: vi.fn(),
}));
vi.mock('../../../src/renderer/services/cronClient', () => {
  const cronClient = {
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    getRecentExecutions: io.recent,
    getExecutionForSession: io.lookup,
    getEventDecisions: io.decisions,
  };
  return { cronClient, default: cronClient };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: vi.fn().mockResolvedValue([]),
    invokeDomain: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockReturnValue(() => undefined),
  },
}));
vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    listPendingReview: io.reviews,
    listParkedApprovals: io.parked,
    listOutboundDrafts: vi.fn().mockResolvedValue([]),
    countPendingReview: vi.fn().mockResolvedValue(3),
    listAwaitingApprovalRuns: vi.fn().mockResolvedValue([]),
  },
}));

function execution(channel: string, status: CronJobExecution['status'] = 'completed'): CronJobExecution {
  return {
    id: `run-${channel}`, jobId: `job-${channel}`, sessionId: `session-${channel}`,
    status, scheduledAt: 1, retryAttempt: 0,
  };
}

function review(run: CronJobExecution, title: string, short: string, full: string): SessionAutomationRecord {
  return {
    id: `review-${run.id}`, sourceSessionId: null, sourceRefId: run.jobId,
    type: 'cron', title, status: 'active', createdAt: 1, updatedAt: 2,
    config: { pendingReview: { at: 2, resultSessionId: run.sessionId,
      digest: { artifactCount: 1, artifacts: [{ path: 'handoff.md', openable: false }], summaryLine: short, summaryText: full },
    } },
  };
}

function action(run: CronJobExecution, target: string, summary: string, matchedRule: string): CronEventDecision {
  return {
    id: `action-${run.id}`, jobId: run.jobId, runId: run.id, target, summary, matchedRule,
    kind: 'action', decision: 'would_act', reason: 'Intercepted outbound action', createdAt: 1,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useCronStore.setState({ jobs: [], recentExecutions: [], selectedJobId: null });
});

it('renders recorded Feishu and mail previews and expansions above Run History alongside a real pending request', async () => {
  useAppStore.setState({ language: 'en' });
  const feishu = execution('feishu');
  const mail = execution('mail');
  const auto = execution('automatic', 'running');
  const records = [
    review(feishu, 'Feishu weekly handoff', 'Authorize sending.', 'You can manually confirm sending from the observation record.'),
    review(mail, 'Mail weekly handoff', 'You need to confirm.', 'The saved reply is awaiting your confirmation.'),
    review(auto, 'Automatic weekly handoff', 'A draft is ready.', 'A draft is ready for this run.'),
  ];
  const feishuAction = action(feishu, 'Weekly test group', 'RR51-PONG received', 'channel message · chat Weekly test group');
  const mailAction = action(mail, 'receipt@example.test', 'Thanks, we received your enquiry.', 'mail message · account 163 · mailbox INBOX');
  io.reviews.mockResolvedValue(records);
  io.recent.mockResolvedValue([auto]); // Both completed reviews are outside the loaded History window.
  io.lookup.mockImplementation(async (jobId: string, sessionId: string) =>
    [feishu, mail, auto].find((run) => run.jobId === jobId && run.sessionId === sessionId) ?? null);
  io.decisions.mockImplementation(async (jobId: string) => jobId === feishu.jobId ? [feishuAction]
    : jobId === mail.jobId ? [mailAction] : [{ ...feishuAction, jobId }]);
  io.parked.mockResolvedValue([{
    id: 'pending-auto', kind: 'tool_approval', sessionId: auto.sessionId, tool: 'reply_to_event',
    status: 'pending', requestedAt: Date.now(), riskClass: 'external', startedByAutomation: true,
  }]);

  render(<CronCenterPanel onClose={() => undefined} />);
  fireEvent.click(screen.getByTestId('cron-center-tab-runs'));
  expect(await screen.findByTestId('cron-runs-workbench')).toBeTruthy();
  await screen.findByTestId('parked-approve');
  for (const [record, row] of [[records[0], feishuAction], [records[1], mailAction]] as const) {
    const card = screen.getAllByTestId('automation-review-item').find((item) => item.textContent?.includes(record.title))!;
    const preview = await within(card).findByTestId('automation-review-summary');
    expect(preview.textContent).toContain('Action recorded and left unsent.');
    const expand = within(card).getByTestId('automation-review-summary-toggle');
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(preview.textContent).not.toContain(row.target);
    fireEvent.click(expand);
    expect(expand.getAttribute('aria-expanded')).toBe('true');
    expect(preview.textContent).toContain(row.target);
    expect(preview.textContent).toContain(row.summary);
    expect(preview.textContent).toContain('Matched rule');
    expect(card.textContent).not.toMatch(/confirm|authorize/i);
    expect(within(card).queryByTestId('automation-review-digest-approval')).toBeNull();
    fireEvent.click(within(card).getByTestId('automation-review-digest-toggle'));
    expect(within(card).getByText('handoff.md')).toBeTruthy();
  }
  expect(await screen.findByTestId('automation-review-digest-approval')).toBeTruthy();
  expect(screen.getByTestId('parked-reject')).toBeTruthy();
  expect(await screen.findByText(/A draft is ready/)).toBeTruthy();
  expect(io.lookup).toHaveBeenCalledWith(mail.jobId, mail.sessionId);
  expect(io.lookup).toHaveBeenCalledWith(feishu.jobId, feishu.sessionId);
});
