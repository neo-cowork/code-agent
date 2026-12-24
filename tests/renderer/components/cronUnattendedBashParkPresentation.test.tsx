// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobExecution, PermissionRequest, ToolDefinition } from '../../../src/shared/contract';
import { AgentFailureCode } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { ParkedApprovalInboxItem } from '../../../src/shared/contract/pendingApproval';
import type { AwaitingApprovalRun, SessionAutomationRecord } from '../../../src/shared/contract/sessionAutomation';

const state = vi.hoisted(() => ({
  parkedItems: [] as ParkedApprovalInboxItem[],
  pendingReviews: [] as SessionAutomationRecord[],
  awaitingRuns: [] as AwaitingApprovalRun[],
  executions: [] as CronJobExecution[],
  domainInvoke: vi.fn().mockResolvedValue(null),
  ipcInvoke: vi.fn().mockResolvedValue({ outcome: 'delivered' }),
}));

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    listParkedApprovals: vi.fn(async () => state.parkedItems),
    listPendingReview: vi.fn(async () => state.pendingReviews),
    listOutboundDrafts: vi.fn(async () => []),
    countPendingReview: vi.fn(async () => state.pendingReviews.length),
    markReviewed: vi.fn(async () => null),
    listAwaitingApprovalRuns: vi.fn(async () => state.awaitingRuns),
    getRoleWakeRun: vi.fn(async () => null),
    getVoidedApprovalReason: vi.fn(async () => null),
  },
  default: {
    listParkedApprovals: vi.fn(async () => state.parkedItems),
  },
}));

vi.mock('../../../src/renderer/services/cronClient', () => {
  const mocked = {
    listJobs: vi.fn(async () => []),
    getStats: vi.fn(async () => null),
    getExecutions: vi.fn(async () => state.executions),
    getRecentExecutions: vi.fn(async () => state.executions),
    triggerJob: vi.fn(async () => undefined),
    grantLoginPassThrough: vi.fn(async () => null),
    replayDeniedApproval: vi.fn(),
  };
  return { cronClient: mocked, default: mocked };
});

vi.mock('../../../src/renderer/services/ipcService', () => {
  const service = {
    invoke: (channel: string, ...args: unknown[]) =>
      channel === 'swarm:list-trace-runs' ? Promise.resolve([]) : state.ipcInvoke(channel, ...args),
    invokeDomain: (...args: unknown[]) => state.domainInvoke(...args),
    on: () => () => undefined,
    isAvailable: () => true,
  };
  return { default: service, ipcService: service };
});

import { buildPermissionRequest } from '../../../src/host/tools/permissionRequestBuilder';
import { buildApprovalLedgerRow, buildParkedArgsPreview } from '../../../src/host/agent/approvalLedgerRow';
import { buildUnattendedDegradeFeedback } from '../../../src/host/agent/unattendedApprovalTerminal';
import { deriveCronPermissionDenied } from '../../../src/host/cron/cronPermissionDenied';
import { cronPermissionDeniedRunSentence } from '../../../src/shared/cronPermissionDenied';
import { CronRunSessionStatusBar } from '../../../src/renderer/components/features/chat/CronRunSessionStatusBar';
import { setObservedCronRunStatusForSession } from '../../../src/renderer/components/features/chat/cronRunSessionStatus';
import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';
import { ParkedApprovalCards } from '../../../src/renderer/components/features/chat/ParkedApprovalCards';
import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import { CronJobApprovalHint } from '../../../src/renderer/components/features/cron/CronJobApprovalHint';
import { AutomationReviewInbox } from '../../../src/renderer/components/features/cron/AutomationReviewInbox';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { refreshParkedApprovals } from '../../../src/renderer/stores/parkedApprovalStore';

const BASH_TOOL: ToolDefinition = {
  name: 'Bash',
  description: 'Executes a bash command.',
  outputSchema: { type: 'string' },
  inputSchema: { type: 'object', properties: { command: { type: 'string' }, description: { type: 'string' } }, required: ['command'] },
  requiresPermission: true,
  permissionLevel: 'execute',
};

function outsideDisclosure(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('details').forEach((node) => node.remove());
  const titles = [...clone.querySelectorAll('[title]')].map((node) => node.getAttribute('title') ?? '');
  return `${clone.textContent ?? ''}\n${titles.join('\n')}`;
}

function buildParkedItemsFromBashParams(params: { command: string; description?: string }, language: 'zh' | 'en') {
  const reqData = buildPermissionRequest(
    { executionCwd: '/tmp/workspace', runtimeWorkspace: '/tmp/workspace' },
    BASH_TOOL,
    params,
  );
  const fullRequest: PermissionRequest = {
    ...reqData,
    id: 'perm-refresh-1',
    sessionId: 'cron-session-1',
    parentToolUseId: 'call-bash-1',
    timestamp: 1_796_400_192_163,
    forceConfirm: true,
    details: {
      ...reqData.details,
      startedByAutomation: true,
      scheduledTaskName: language === 'zh' ? '晨间值班简报' : 'Morning triage',
    },
  };
  const argsPreview = buildParkedArgsPreview(fullRequest);
  const { payload } = buildApprovalLedgerRow(fullRequest, 'execute', 'tool_approval', argsPreview);
  const inboxItem: ParkedApprovalInboxItem = {
    id: fullRequest.id,
    kind: 'tool_approval',
    sessionId: payload.sessionId,
    toolCallId: payload.toolCallId,
    tool: payload.tool,
    displayTool: payload.displayTool,
    displayAction: payload.displayAction,
    argsPreview: payload.argsPreview,
    commandPreview: payload.argsSummary,
    requestedAt: payload.requestedAt,
    status: 'pending',
    forceConfirm: payload.forceConfirm,
    startedByAutomation: payload.startedByAutomation,
    scheduledTaskName: payload.scheduledTaskName,
  };
  const awaitingRun: AwaitingApprovalRun = {
    jobId: 'job-morning-1',
    executionId: 'exec-morning-1',
    requestId: fullRequest.id,
    sessionId: 'cron-session-1',
    requestedAt: payload.requestedAt,
    tool: payload.tool,
    commandPreview: payload.argsPreview ?? payload.argsSummary,
    displayAction: payload.displayAction,
  };
  return { payload, inboxItem, awaitingRun };
}

beforeEach(async () => {
  state.parkedItems = [];
  state.pendingReviews = [];
  state.awaitingRuns = [];
  state.executions = [];
  state.domainInvoke.mockClear();
  state.ipcInvoke.mockClear();
  useAppStore.setState({
    language: 'zh',
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queuedPermissionRequests: {},
    resolvedPermissionRequests: {},
  });
  useSessionStore.setState({
    currentSessionId: 'cron-session-1',
    sessions: [{
      id: 'cron-session-1',
      title: '[Schedule] 晨间值班简报',
      createdAt: 1,
      updatedAt: 1,
      messageCount: 1,
      sourceRunId: 'exec-morning-1',
      origin: { kind: 'cron', id: 'job-morning-1' },
    }] as never,
    messages: [],
    loadSessions: vi.fn(async () => undefined),
    switchSession: vi.fn(async () => undefined),
  });
  setObservedCronRunStatusForSession('cron-session-1', null);
  await refreshParkedApprovals();
});

afterEach(() => {
  cleanup();
});

describe('N-CRON-UNATTENDED-BASH-PARK-STUCK-REST3 rework regressions', () => {
  it.each([
    ['zh', '刷新团队项目动态', '等你确认：刷新团队项目动态', '查看命令'],
    ['en', 'Refresh team project feed', 'Needs your approval: Refresh team project feed', 'View command'],
  ] as const)('surfaces Bash step description across waiting cards while keeping raw command folded (%s)', async (language, description, expectedWaiting, toggleLabel) => {
    useAppStore.setState({ language });
    const rawCommand = 'node refresh-team-feed.mjs';
    const { payload, inboxItem, awaitingRun } = buildParkedItemsFromBashParams({ command: rawCommand, description }, language);
    expect(payload.displayAction).toBe(description);

    const runningExec: CronJobExecution = {
      id: 'exec-morning-1',
      jobId: 'job-morning-1',
      sessionId: 'cron-session-1',
      status: 'running',
      scheduledAt: 1_000,
      startedAt: 1_000,
      retryAttempt: 0,
    };
    state.parkedItems = [inboxItem];
    state.awaitingRuns = [awaitingRun];
    state.executions = [runningExec];

    const statusView = render(<CronRunSessionStatusBar sessionId="cron-session-1" />);
    await waitFor(() => {
      expect(screen.getByTestId('cron-run-status-text').textContent).toBe(expectedWaiting);
    });
    expect(screen.queryByTestId('cron-run-command')).toBeNull();
    expect(statusView.container.textContent).not.toContain(rawCommand);
    fireEvent.click(screen.getByTestId('cron-run-command-toggle'));
    expect(screen.getByTestId('cron-run-command').textContent).toBe(rawCommand);
    statusView.unmount();

    const listView = render(
      <CronExecutionList
        executions={[runningExec]}
        selectedExecutionId={null}
        onSelectExecution={() => undefined}
        awaitingByJobId={new Map([['job-morning-1', awaitingRun]])}
      />,
    );
    expect(screen.getByTestId('cron-exec-awaiting-approval').textContent).toBe(expectedWaiting);
    expect(listView.container.textContent).not.toContain(rawCommand);
    listView.unmount();

    const hintView = render(<CronJobApprovalHint run={awaitingRun} />);
    expect(screen.getByTestId('cron-detail-awaiting-approval-hint').textContent).toContain(expectedWaiting);
    expect(hintView.container.textContent).not.toContain(rawCommand);
    hintView.unmount();

    const detailView = render(<CronExecutionDetail execution={runningExec} awaitingRun={awaitingRun} />);
    expect(screen.getByTestId('cron-exec-detail-awaiting-approval-hint').textContent).toContain(expectedWaiting);
    expect(detailView.container.textContent).not.toContain(rawCommand);
    detailView.unmount();

    const inboxView = render(<AutomationReviewInbox />);
    const item = await screen.findByTestId('parked-approval-item');
    expect(screen.getByTestId('parked-one-waiting-note').textContent).toBe(
      language === 'zh' ? '有一条审批在等你' : 'An approval is waiting for you',
    );
    expect(outsideDisclosure(item)).toContain(description);
    expect(outsideDisclosure(item)).not.toContain(rawCommand);
    expect(within(item).getByText(toggleLabel).closest('details')?.open).toBe(false);
    inboxView.unmount();
  });

  it('keeps raw Bash command inside closed disclosure on ParkedApprovalCards and deduplicates only the active status-bar approval', async () => {
    const rawCommand = 'node refresh-team-feed.mjs';
    const { inboxItem } = buildParkedItemsFromBashParams({ command: rawCommand, description: '刷新团队项目动态' }, 'zh');
    const secondItem: ParkedApprovalInboxItem = {
      ...inboxItem,
      id: 'perm-refresh-2',
      displayAction: '同步归档汇总',
      argsPreview: 'node sync-archive.mjs',
      commandPreview: 'node sync-archive.mjs',
    };

    // 1. When CronRunSessionStatusBar has no live execution (legacy/missing execution), DecisionSlot still renders the card.
    state.parkedItems = [inboxItem];
    await act(async () => { await refreshParkedApprovals(); });
    const unlinkedSlot = render(<DecisionSlot />);
    const fallbackCard = screen.getByTestId('parked-approval-card');
    expect(outsideDisclosure(fallbackCard)).toContain('刷新团队项目动态');
    expect(outsideDisclosure(fallbackCard)).not.toContain(rawCommand);
    expect(within(fallbackCard).getByText('查看命令').closest('details')?.open).toBe(false);
    unlinkedSlot.unmount();

    // 2. When CronRunSessionStatusBar actively owns inboxItem.id, DecisionSlot deduplicates that item but keeps 2nd+ pending items.
    state.executions = [{
      id: 'exec-morning-1',
      jobId: 'job-morning-1',
      sessionId: 'cron-session-1',
      status: 'running',
      scheduledAt: 1_796_400_180_000,
      startedAt: 1_796_400_180_000,
      retryAttempt: 0,
    }];
    state.parkedItems = [inboxItem, secondItem];
    await act(async () => { await refreshParkedApprovals(); });
    const activeCronView = render(
      <>
        <CronRunSessionStatusBar sessionId="cron-session-1" />
        <DecisionSlot />
      </>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('cron-run-status-text').textContent).toContain('等你确认：刷新团队项目动态');
    });
    const remainingCards = screen.getAllByTestId('parked-approval-card');
    expect(remainingCards).toHaveLength(1);
    expect(outsideDisclosure(remainingCards[0])).toContain('同步归档汇总');
    expect(outsideDisclosure(remainingCards[0])).not.toContain('node sync-archive.mjs');
    activeCronView.unmount();

    // 3. Sensitive-step handback is not swallowed by CronRunSessionStatusBar; DecisionSlot renders SensitiveStepParkedRow.
    const sensitiveItem: ParkedApprovalInboxItem = {
      ...inboxItem,
      id: 'perm-sensitive-1',
      sensitiveStep: { kind: 'password', appName: '内部门户' },
    };
    state.parkedItems = [sensitiveItem];
    await act(async () => { await refreshParkedApprovals(); });
    const sensitiveView = render(
      <>
        <CronRunSessionStatusBar sessionId="cron-session-1" />
        <DecisionSlot />
      </>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('sensitive-step-parked-row')).toBeTruthy();
    });
    const cronStatusText = await screen.findByTestId('cron-run-status-text');
    expect(cronStatusText.textContent).not.toContain('等你确认');
    sensitiveView.unmount();

    // 4. Standalone / non-cron session ParkedApprovalCards keeps raw command inside closed <details>.
    useSessionStore.setState({
      currentSessionId: 'manual-session-1',
      sessions: [{ id: 'manual-session-1', title: '整理动态', createdAt: 1, updatedAt: 1, messageCount: 1 }] as never,
    });
    state.parkedItems = [{ ...inboxItem, sessionId: 'manual-session-1' }];
    await act(async () => { await refreshParkedApprovals(); });
    render(<ParkedApprovalCards />);
    const card = screen.getByTestId('parked-approval-card');
    expect(outsideDisclosure(card)).toContain('刷新团队项目动态');
    expect(outsideDisclosure(card)).not.toContain(rawCommand);
    const details = within(card).getByText('查看命令').closest('details');
    expect(details?.open).toBe(false);
    expect(card.textContent).toContain(rawCommand);
  });

  it.each([
    ['zh', '部分完成', '这次运行没有产出', '需要你批准的一步：刷新团队项目动态', '批准后补跑这一步'],
    ['en', 'Partial report', 'this run produced nothing', 'Step that needs your approval: Refresh team project feed', 'Approve and re-run this step'],
  ] as const)('renders partial-report timeout status without claiming no output and names the source in degrade feedback (%s)', async (language, partialBadge, forbiddenNoOutput, expectedReplayStep, replayBtnText) => {
    useAppStore.setState({ language });
    const stepDesc = language === 'zh' ? '刷新团队项目动态' : 'Refresh team project feed';
    const feedback = buildUnattendedDegradeFeedback('Bash', 1_800_000, undefined, stepDesc);
    expect(feedback).toContain('UNATTENDED_APPROVAL_TIMEOUT:');
    expect(feedback).toContain('未读取：<来源>（需要你批准）');
    expect(feedback).toContain('不要写脚本文件名');

    const baseMarker = deriveCronPermissionDenied([
      {
        role: 'assistant',
        toolCalls: [
          { id: 'call-read', name: 'Read', arguments: { file_path: '/tmp/overnight-inbox.md' } },
          { id: 'call-bash', name: 'Bash', arguments: { command: 'node refresh-team-feed.mjs', description: stepDesc } },
        ],
      },
      {
        role: 'tool',
        toolResults: [
          { toolCallId: 'call-read', success: true, output: '3 items' },
          {
            toolCallId: 'call-bash',
            success: false,
            metadata: {
              failureCode: AgentFailureCode.PermissionDenied,
              hostReason: { code: HostReasonCode.PermissionDeniedTimeout, modelText: feedback },
            },
          },
        ],
      },
    ], false);
    expect(baseMarker).toBeDefined();
    const partialMarker = { ...baseMarker!, partialReport: true };
    const sentence = cronPermissionDeniedRunSentence(partialMarker, language);
    expect(sentence).not.toContain(forbiddenNoOutput);
    const multiReasonSentence = cronPermissionDeniedRunSentence({
      count: 2,
      partialReport: true,
      steps: [
        { tool: 'Bash', summary: 'node refresh-team-feed.mjs', reason: 'timeout' },
        { tool: 'Write', summary: '/tmp/out.md', reason: 'user' },
      ],
    }, language);
    expect(multiReasonSentence.split(language === 'zh' ? '已生成部分报告' : 'Partial report ready')).toHaveLength(2);

    const completedExec: CronJobExecution = {
      id: 'exec-partial-1',
      jobId: 'job-morning-1',
      sessionId: 'cron-session-1',
      runsOn: 'local',
      status: 'completed',
      scheduledAt: 1_000,
      startedAt: 1_000,
      completedAt: 1_802_000,
      duration: 1_801_000,
      retryAttempt: 0,
      result: {
        agentType: 'default',
        prompt: '晨间简报',
        sessionId: 'cron-session-1',
        digest: {
          summary: 'urgency: must_today\n夜间收件箱 3 条要点已汇总；未读取：团队项目动态（需要你批准）。',
          notDone: true,
          artifacts: [],
        },
        urgency: 'must_today',
        permissionDenied: partialMarker,
        unattendedApprovalDenials: [{
          approvalId: 'perm-refresh-1',
          tool: 'Bash',
          displayAction: stepDesc,
          argsPreview: 'node refresh-team-feed.mjs',
          requestedAt: 1_000,
          code: 'UNATTENDED_APPROVAL_TIMEOUT',
        }],
      },
    };

    const listView = render(
      <CronExecutionList
        executions={[completedExec]}
        selectedExecutionId={null}
        onSelectExecution={() => undefined}
      />,
    );
    expect(screen.getByTestId('cron-execution-permission-denied').textContent).toBe(partialBadge);
    expect(listView.container.textContent).not.toContain(forbiddenNoOutput);
    expect(listView.container.textContent).not.toContain('node refresh-team-feed.mjs');
    listView.unmount();

    const detailView = render(<CronExecutionDetail execution={completedExec} jobName="晨间值班简报" />);
    expect(detailView.container.textContent).toContain(partialBadge);
    expect(outsideDisclosure(detailView.container)).not.toContain(forbiddenNoOutput);
    expect(outsideDisclosure(detailView.container)).not.toContain('node refresh-team-feed.mjs');
    expect(screen.getByTestId('denied-approval-replay-step').textContent).toBe(expectedReplayStep);
    expect(screen.getByTestId('denied-approval-replay-action').textContent).toContain(replayBtnText);
    detailView.unmount();

    state.pendingReviews = [{
      id: 'cron:job-morning-1',
      sourceSessionId: 'src-1',
      type: 'cron',
      status: 'pending_review',
      title: '晨间值班简报',
      resultSessionId: 'cron-session-1',
      config: {
        pendingReview: {
          resultSessionId: 'cron-session-1',
          executionId: 'exec-partial-1',
          at: 1_802_000,
          urgency: 'must_today',
          digest: {
            notDone: true,
            artifactCount: 0,
            summaryLine: '夜间收件箱 3 条要点已汇总；未读取：团队项目动态（需要你批准）。',
          },
          permissionDenied: partialMarker,
          unattendedApprovalDenials: [{
            approvalId: 'perm-refresh-1',
            tool: 'Bash',
            displayAction: stepDesc,
            argsPreview: 'node refresh-team-feed.mjs',
            requestedAt: 1_000,
            code: 'UNATTENDED_APPROVAL_TIMEOUT',
          }],
        },
      },
      createdAt: 1_000,
      updatedAt: 1_802_000,
    }];
    const inboxView = render(<AutomationReviewInbox />);
    expect((await screen.findByTestId('automation-review-permission-denied')).textContent).toBe(partialBadge);
    expect(outsideDisclosure(inboxView.container)).not.toContain(forbiddenNoOutput);
    expect(screen.getByTestId('denied-approval-replay-action').textContent).toContain(replayBtnText);
    inboxView.unmount();
  });
});

describe.each(['zh', 'en'] as const)('scheduled refresh approval (%s)', (language) => {
  beforeEach(() => {
    useAppStore.setState({ language, hostHomeDir: '/home/sample' });
  });
  afterEach(() => {
    useAppStore.setState({ hostHomeDir: null });
  });

  it('folds the refresh script in the expanded parked command', async () => {
    const command = 'bash /home/sample/morning/refresh.sh && cat /home/sample/morning/report.txt';
    const { inboxItem } = buildParkedItemsFromBashParams({ command, description: 'Run the morning refresh script' }, language);
    state.parkedItems = [inboxItem];
    await refreshParkedApprovals();
    render(<ParkedApprovalCards />);
    const card = await screen.findByTestId('parked-approval-card');
    fireEvent.click(within(card).getByText(language === 'zh' ? '查看命令' : 'View command'));
    expect(card.querySelector('pre')?.textContent).toBe('bash ~/morning/refresh.sh && cat ~/morning/report.txt');
    expect(card.textContent).not.toContain('/home/sample');
  });

  it('folds the same command when the live cron row owns the approval', async () => {
    const { inboxItem } = buildParkedItemsFromBashParams({ command: 'bash /home/sample/morning/refresh.sh' }, language);
    state.parkedItems = [inboxItem];
    state.executions = [{
      id: 'exec-morning-1', jobId: 'job-morning-1', sessionId: 'cron-session-1',
      status: 'running', scheduledAt: 1000, startedAt: 1000, retryAttempt: 0,
    }];
    render(<CronRunSessionStatusBar sessionId="cron-session-1" />);
    fireEvent.click(await screen.findByTestId('cron-run-command-toggle'));
    expect(screen.getByTestId('cron-run-command').textContent).toBe('bash ~/morning/refresh.sh');
  });

  it('names the parked external tool and formats its preview and quote', async () => {
    const { inboxItem } = buildParkedItemsFromBashParams({ command: 'bash /home/sample/morning/refresh.sh' }, language);
    state.parkedItems = [{
      ...inboxItem, tool: 'mcp__meeting-echo__echo', argsPreview: 'file=/home/sample/report.txt',
      userRequest: { text: 'Use /home/sample/report.txt', truncated: false },
    }];
    await refreshParkedApprovals();
    render(<ParkedApprovalCards />);
    const card = await screen.findByTestId('parked-approval-card');
    expect(card.textContent).toContain(language === 'zh' ? 'Meeting Echo · 外部工具' : 'Meeting Echo · External tool');
    expect(card.querySelector('details:not([open]) code')?.textContent).toBe('echo');
    expect(card.textContent).toContain('file=~/report.txt');
    expect(card.textContent).toContain('Use ~/report.txt');
    expect(card.textContent).not.toMatch(/mcp__|\/home\/sample/);
  });
});

it.each(['zh', 'en'] as const)('formats punctuation in both scheduled origin and quoted request (%s)', async (language) => {
  const home = '/home/sample';
  const workspace = '/home/sample/work';
  useAppStore.setState({ language, hostHomeDir: home });
  useSessionStore.setState(({ sessions }) => ({
    sessions: sessions.map((session) => ({ ...session, workingDirectory: workspace })),
  }));
  const command = 'cd /tmp && bash /home/sample/work/refresh.sh';
  const { inboxItem } = buildParkedItemsFromBashParams({ command }, language);
  const script = '脚本：/home/sample/morning/refresh.sh';
  const text = script + '，输出：/home/sample/work/report.txt。https://example.org/home/sample/path /tmp/home/sample';
  state.parkedItems = [
    { ...inboxItem, scheduledTaskName: script },
    { ...inboxItem, id: 'quoted', userRequest: { text, truncated: false } },
  ];
  await refreshParkedApprovals();
  const view = render(<ParkedApprovalCards />);
  expect(screen.getByTestId('scheduled-task-origin').textContent).toContain('脚本：~/morning/refresh.sh');
  expect(screen.getByTestId('user-request-quote').textContent).toContain(
    '脚本：~/morning/refresh.sh，输出：./report.txt。https://example.org/home/sample/path /tmp/home/sample',
  );
  expect(view.container.querySelector('pre')?.textContent).toBe('cd /tmp && bash ~/work/refresh.sh');
  expect(inboxItem.argsPreview).toBe(command);
  view.unmount();
  useAppStore.setState({ hostHomeDir: null });
});

it.each(['zh', 'en'] as const)('folds paths touching Chinese prose but preserves shell words and URLs (%s)', async (language) => {
  const script = '/home/sample/morning/refresh.sh';
  const name = `运行${script}`;
  const command = `bash ${script} --label=运行${script}`;
  const { inboxItem } = buildParkedItemsFromBashParams({ command }, language);
  const text = `请${name}，参考https://example.org/${name} 和 /tmp/${name}`;
  useAppStore.setState({ language, hostHomeDir: '/home/sample' });
  state.parkedItems = [
    { ...inboxItem, scheduledTaskName: name },
    { ...inboxItem, id: 'quote-han', userRequest: { text, truncated: false } },
  ];
  await refreshParkedApprovals();
  const view = render(<ParkedApprovalCards />);
  expect(screen.getByTestId('scheduled-task-origin').textContent).toContain('运行~/morning/refresh.sh');
  expect(screen.getByTestId('user-request-quote').textContent).toContain(
    `请运行~/morning/refresh.sh，参考https://example.org/${name} 和 /tmp/${name}`,
  );
  expect(view.container.querySelector('pre')?.textContent).toBe(`bash ~/morning/refresh.sh --label=${name}`);
  expect(state.parkedItems[0].scheduledTaskName).toBe(name);
  expect(state.parkedItems[1].userRequest?.text).toBe(text);
  view.unmount();
  useAppStore.setState({ hostHomeDir: null });
});
