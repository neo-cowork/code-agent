// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ContextHealthState } from '@shared/contract/contextHealth';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import type { CronJobDefinition, CronJobExecution } from '@shared/contract';
import { CRON_HISTORY_TIMEOUTS } from '@shared/constants';
import { IPC_CHANNELS, IPC_DOMAINS, type ConnectorStatusSummary } from '@shared/ipc';
import { createSwarmTraceStorageId } from '@shared/contract/swarm';
import type { SwarmRunDetail } from '@shared/contract/swarmTrace';
import type { Task } from '@shared/contract/backgroundTask';
import type { MCPServerStateSummary } from '../../../src/renderer/hooks/useMcpStatus';

const connectorState = vi.hoisted(() => ({
  statuses: [] as ConnectorStatusSummary[],
}));

const mcpState = vi.hoisted(() => ({
  /** The real shape, plus the launch command the panel must never print. */
  servers: [] as Array<MCPServerStateSummary & { config: { command?: string } }>,
}));

const compactActions = vi.hoisted(() => ({
  handleCompact: vi.fn(),
  isCompacting: false,
}));

const cronMock = vi.hoisted(() => ({
  /** What the Automation page shows; its filter must never decide what the side panel lists. */
  jobs: [] as CronJobDefinition[],
  allJobs: [] as CronJobDefinition[],
  isEditorOpen: false,
  latestExecutions: {} as Record<string, CronJobExecution | null>,
  updateJob: vi.fn(async () => null),
  refresh: vi.fn(async () => undefined),
  syncRunningExecutions: vi.fn(async () => undefined),
}));

const sessionMock = vi.hoisted(() => ({
  currentSessionId: 'session-report' as string | null,
  backgroundSessions: [] as BackgroundSessionInfo[],
  sessions: [] as Array<{ id: string; title: string }>,
  moveToForeground: vi.fn(),
  stopBackgroundSession: vi.fn(async (_sessionId: string, _backgroundStopAt: number) => true),
  dismissBackgroundSession: vi.fn(async () => undefined),
}));

vi.mock('../../../src/renderer/hooks/useConnectorStatuses', () => ({
  useConnectorStatuses: () => connectorState.statuses,
}));

vi.mock('../../../src/renderer/hooks/useMcpServerStates', () => ({
  useMcpServerStates: () => mcpState.servers,
}));

vi.mock('../../../src/renderer/hooks/useContextHealthActions', () => ({
  useContextHealthActions: () => compactActions,
}));

vi.mock('../../../src/renderer/stores/cronStore', () => ({
  useCronStore: (selector?: (state: typeof cronMock) => unknown) => (
    selector ? selector(cronMock) : cronMock
  ),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector?: (state: typeof sessionMock) => unknown) => (
    selector ? selector(sessionMock) : sessionMock
  ),
}));

import { SidePanelFourQuestions } from '../../../src/renderer/components/TaskPanel/SidePanelFourQuestions';
import { TaskPanel } from '../../../src/renderer/components/TaskPanel';
import { SessionTypeFilterBar } from '../../../src/renderer/components/features/sidebar/SessionTypeFilterBar';
import { backgroundPanelEn, backgroundPanelZh } from '../../../src/renderer/i18n/backgroundPanel';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import ipcService from '../../../src/renderer/services/ipcService';

const INITIAL_WORKBENCH_COLLAPSED = useAppStore.getState().workbenchCollapsed;
const INITIAL_WORKBENCH_TABS = useAppStore.getState().workbenchTabs;

const SAMPLE_CONTEXT_HEALTH: ContextHealthState = {
  currentTokens: 84_000,
  maxTokens: 200_000,
  usagePercent: 42,
  warningLevel: 'normal',
  estimatedTurnsRemaining: 10,
  lastUpdated: 1_700_000_000_000,
  breakdown: {
    systemPrompt: 12_000,
    toolDefinitions: 18_000,
    messages: 54_000,
    toolResults: 0,
    bySource: {
      rules: 4_000,
      skills: { writer: 6_000 },
      mcp: { github: 8_000 },
      subagents: {},
      fileReads: 16_000,
      summary: 0,
      conversation: 20_000,
    },
  },
};

const SAMPLE_CRON_JOB: CronJobDefinition = {
  id: 'job-weekly-summary',
  name: '每周项目周报汇总',
  enabled: true,
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 9 * * 1' },
  action: { type: 'agent', agentType: 'default', prompt: 'Summarize weekly report' },
  runsOn: 'local',
  nextRunAt: Date.now() + 3_600_000,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

function weeklyRun(status: CronJobExecution['status']): CronJobExecution {
  return { id: 'exec-1', jobId: SAMPLE_CRON_JOB.id, status, scheduledAt: 1_700_000_000_000, startedAt: 1_700_000_000_000, retryAttempt: 0 };
}

/** What `delegate_task` leaves in the ledger when the user says "do this in the background". */
function delegatedTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'run_delegated_report',
    kind: 'agent',
    sessionId: 'session-report',
    source: 'session_command_center',
    title: '整理三个网页为周报并保存',
    status: 'running',
    createdAt: Date.now() - 12_000,
    startedAt: Date.now() - 12_000,
    updatedAt: Date.now(),
    metadata: { shortName: '网页周报' },
    progress: { toolSteps: 2, lastToolStep: { tool: 'web_fetch', at: Date.now() } },
    events: [],
    outputRefs: [],
    ...overrides,
  };
}

function resetFixtures() {
  connectorState.statuses = [];
  mcpState.servers = [];
  compactActions.handleCompact.mockReset();
  compactActions.isCompacting = false;
  cronMock.jobs = [];
  cronMock.allJobs = [];
  cronMock.latestExecutions = {};
  cronMock.isEditorOpen = false;
  cronMock.updateJob.mockReset();
  cronMock.refresh.mockReset();
  cronMock.syncRunningExecutions.mockReset();
  sessionMock.currentSessionId = 'session-report';
  sessionMock.backgroundSessions = [];
  sessionMock.sessions = [];
  sessionMock.moveToForeground.mockReset();
  sessionMock.stopBackgroundSession.mockReset().mockResolvedValue(true);
  sessionMock.dismissBackgroundSession.mockReset();
  useBackgroundTaskStore.setState({ tasks: [], settledByTaskId: {}, readFailure: null });
  useMemberViewStore.setState({ viewingMemberId: null });
  useSwarmStore.setState({ activeSessionId: undefined, activeRunId: undefined, activeTreeId: undefined, agents: [] });
  useAppStore.setState({
    language: 'zh',
    workingDirectory: '/workspace/reports',
    contextHealth: null,
    showLocalOpsPanel: false,
    showCapabilityHub: false,
    showCronCenter: false,
    workbenchCollapsed: true,
    workbenchTabs: [],
  });
}

beforeEach(resetFixtures);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetFixtures();
});

describe('SidePanelFourQuestions', () => {
  it('keeps the secondary panel closed by default (#2837)', () => {
    expect(INITIAL_WORKBENCH_COLLAPSED).toBe(true);
    expect(INITIAL_WORKBENCH_TABS).toEqual([]);
  });

  it('answers all four user questions with plain localized copy in zh and en', () => {
    useAppStore.setState({
      language: 'zh',
      workingDirectory: '/workspace/weekly-reports',
      contextHealth: SAMPLE_CONTEXT_HEALTH,
    });
    connectorState.statuses = [
      { id: 'mail', label: 'Mail', connected: true, capabilities: [] },
    ];
    mcpState.servers = [
      {
        config: { name: 'github', type: 'stdio', enabled: true, command: 'npx -y @modelcontextprotocol/server-github' },
        status: 'connected',
        toolCount: 12,
        resourceCount: 0,
      },
      {
        config: { name: 'cua-driver', type: 'stdio', enabled: true, command: 'node /internal/cua-driver.js' },
        status: 'connected',
        toolCount: 6,
        resourceCount: 0,
      },
    ];
    sessionMock.backgroundSessions = [
      {
        sessionId: 'bg-session-1',
        title: '三页周报汇总',
        status: 'running',
        startedAt: Date.now() - 15_000,
        backgroundedAt: Date.now() - 10_000,
        progress: 60,
      },
    ];
    cronMock.allJobs = [SAMPLE_CRON_JOB];

    const { container } = render(<SidePanelFourQuestions />);

    // 1. Environment
    expect(screen.getByTestId('sidepanel-section-environment')).toBeTruthy();
    expect(screen.getByTestId('sidepanel-env-folder').textContent).toContain('weekly-reports');

    // 2. Context
    expect(screen.getByTestId('sidepanel-section-context')).toBeTruthy();
    expect(screen.getByTestId('sidepanel-context-summary').textContent).toContain('42%');
    expect(screen.getByTestId('sidepanel-context-bar')).toBeTruthy();
    expect(screen.getByTestId('sidepanel-context-breakdown')).toBeTruthy();

    // 3. Connectors: plain names only, zero internal IDs / transport / raw commands
    const connectorsSection = screen.getByTestId('sidepanel-section-connectors');
    expect(connectorsSection.textContent).toContain('GitHub');
    expect(connectorsSection.textContent).toContain('本机操作');
    expect(connectorsSection.textContent).not.toMatch(/stdio|sse|npx|cua-driver|mcp__|server-github/i);

    // 4. Background tasks + scheduled task
    const bgSection = screen.getByTestId('sidepanel-section-background');
    expect(bgSection.textContent).toContain('三页周报汇总');
    expect(bgSection.textContent).toContain('每周项目周报汇总');
    expect(screen.getByTestId('sidepanel-bg-session-stop')).toBeTruthy();
    expect(screen.getByTestId('sidepanel-scheduled-job-stop')).toBeTruthy();

    // Zero raw command or internal ID leaks across the whole panel
    expect(container.textContent).not.toMatch(/stdio|npx|cua-driver|mcp__|bg-session-1|job-weekly-summary/i);

    // Switch to English and verify plain localized headings
    cleanup();
    useAppStore.setState({ language: 'en' });
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-section-environment').textContent).toContain('Environment');
    expect(screen.getByTestId('sidepanel-section-context').textContent).toContain('Context');
    expect(screen.getByTestId('sidepanel-section-connectors').textContent).toContain('Local Operations');
    expect(screen.getByTestId('sidepanel-section-background').textContent).toContain('Background tasks');
  });

  it('puts the four answers above whatever else the opened panel shows', () => {
    render(<TaskPanel overviewContent={<p data-testid="rest-of-panel" />} />);

    const rest = screen.getByTestId('rest-of-panel');
    for (const section of ['environment', 'context', 'connectors', 'background']) {
      const node = screen.getByTestId(`sidepanel-section-${section}`);
      expect(node.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('wires persistent Local Operations entry (FB-2342) even when no connectors are connected', () => {
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-connectors-empty')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidepanel-local-ops-entry'));
    expect(useAppStore.getState()).toMatchObject({
      showLocalOpsPanel: true,
      localOpsTab: 'desktop',
    });
  });

  it('wires inline Stop for running background sessions and inline Pause for scheduled tasks', () => {
    const backgroundedAt = 1_700_000_010_000;
    sessionMock.backgroundSessions = [
      {
        sessionId: 'bg-run-1',
        title: '整理季度复盘',
        status: 'running',
        startedAt: 1_700_000_000_000,
        backgroundedAt,
      },
      {
        sessionId: 'bg-done-2',
        title: '导出图表',
        status: 'completed',
        startedAt: 1_700_000_000_000,
        backgroundedAt: 1_700_000_005_000,
      },
    ];
    cronMock.allJobs = [SAMPLE_CRON_JOB];

    render(<SidePanelFourQuestions />);

    fireEvent.click(screen.getByTestId('sidepanel-bg-session-stop'));
    expect(sessionMock.stopBackgroundSession).toHaveBeenCalledWith('bg-run-1', backgroundedAt);

    fireEvent.click(screen.getByTestId('sidepanel-bg-session-clear'));
    expect(sessionMock.dismissBackgroundSession).toHaveBeenCalledWith('bg-done-2');

    fireEvent.click(screen.getByTestId('sidepanel-scheduled-job-stop'));
    expect(cronMock.updateJob).toHaveBeenCalledWith('job-weekly-summary', { enabled: false });
  });

  it('says so when a pause or a stop did not go through, and lets the user try again', async () => {
    sessionMock.backgroundSessions = [
      { sessionId: 'bg-run-1', title: '整理季度复盘', status: 'running', startedAt: 1_700_000_000_000, backgroundedAt: 1_700_000_010_000 },
    ];
    cronMock.allJobs = [SAMPLE_CRON_JOB];
    cronMock.updateJob.mockRejectedValueOnce(new Error('connection lost'));
    sessionMock.stopBackgroundSession.mockResolvedValueOnce(false);
    render(<SidePanelFourQuestions />);

    fireEvent.click(screen.getByTestId('sidepanel-scheduled-job-stop'));
    expect((await screen.findByTestId('sidepanel-scheduled-job-stop-failed')).textContent)
      .toBe('没能暂停，任务可能仍会按时运行，请再试一次');
    fireEvent.click(screen.getByTestId('sidepanel-bg-session-stop'));
    expect((await screen.findByTestId('sidepanel-bg-session-stop-failed')).textContent)
      .toBe('没能停止，任务可能还在跑，请再试一次');

    fireEvent.click(screen.getByTestId('sidepanel-scheduled-job-stop'));
    await waitFor(() => expect(screen.queryByTestId('sidepanel-scheduled-job-stop-failed')).toBeNull());
    expect(cronMock.updateJob).toHaveBeenCalledTimes(2);
  });

  it('renders Compact button when context usage is >= 70% and invokes handleCompact', () => {
    useAppStore.setState({
      contextHealth: {
        ...SAMPLE_CONTEXT_HEALTH,
        currentTokens: 150_000,
        usagePercent: 75,
        warningLevel: 'warning',
      },
    });
    render(<SidePanelFourQuestions />);
    fireEvent.click(screen.getByTestId('sidepanel-context-compact'));
    expect(compactActions.handleCompact).toHaveBeenCalledTimes(1);
  });

  it('keeps wake-failure copy free of stale background task panel wording (FB-4145) and localizes SessionTypeFilterBar', () => {
    expect(backgroundPanelZh.backgroundPanel.wakeFailedGeneric).not.toContain('后台任务面板');
    expect(backgroundPanelZh.backgroundPanel.wakeFailedRateLimited).not.toContain('后台任务面板');
    expect(backgroundPanelZh.backgroundPanel.wakeFailedMaxIterations).not.toContain('后台任务面板');
    expect(backgroundPanelEn.backgroundPanel.wakeFailedGeneric).not.toMatch(/background task panel/i);
    expect(backgroundPanelEn.backgroundPanel.wakeFailedRateLimited).not.toMatch(/background task panel/i);
    expect(backgroundPanelEn.backgroundPanel.wakeFailedMaxIterations).not.toMatch(/background task panel/i);

    useAppStore.setState({ language: 'zh' });
    const { container } = render(<SessionTypeFilterBar value="all" onChange={vi.fn()} />);
    expect(container.textContent).toContain('对话');
    expect(container.textContent).not.toContain('Chat');
  });

  it('uses plain Chinese units in Context summary and breakdown while preserving English (G1)', () => {
    // Idle 0 / 128k state in zh
    useAppStore.setState({
      language: 'zh',
      contextHealth: {
        currentTokens: 0,
        maxTokens: 128_000,
        usagePercent: 0,
        warningLevel: 'normal',
        estimatedTurnsRemaining: 0,
        lastUpdated: 1_700_000_000_000,
        breakdown: {
          systemPrompt: 0,
          toolDefinitions: 0,
          messages: 0,
          toolResults: 0,
        },
      },
    });
    render(<SidePanelFourQuestions />);
    const idleCapacityZh = screen.getByTestId('sidepanel-context-capacity').textContent ?? '';
    expect(idleCapacityZh).toContain('词元');
    expect(idleCapacityZh).toContain('12.8万');
    expect(idleCapacityZh).not.toMatch(/\bToken\b|\d+(?:\.\d+)?[kM]\b/i);

    // Populated breakdown in zh
    cleanup();
    useAppStore.setState({
      language: 'zh',
      contextHealth: SAMPLE_CONTEXT_HEALTH,
    });
    render(<SidePanelFourQuestions />);
    const activeContextZh = screen.getByTestId('sidepanel-section-context').textContent ?? '';
    const breakdownZh = screen.getByTestId('sidepanel-context-breakdown').textContent ?? '';
    expect(screen.getByTestId('sidepanel-context-capacity').textContent).toBe('8.4万 / 20万 词元');
    expect(breakdownZh).toContain('词元');
    expect(activeContextZh).not.toMatch(/\bToken\b|\d+(?:\.\d+)?[kM]\b/i);

    // English preserves Token & k/M formatting
    cleanup();
    useAppStore.setState({
      language: 'en',
      contextHealth: SAMPLE_CONTEXT_HEALTH,
    });
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-context-capacity').textContent).toBe('84.0k / 200.0k Token');
    expect(screen.getByTestId('sidepanel-context-breakdown').textContent).toContain('12.0k Token');
  });

  it('renders stopped state (not completed) when a background session settles as USER_CANCELLED', () => {
    sessionMock.backgroundSessions = [
      {
        sessionId: 'bg-stopped-1',
        title: '三页周报汇总',
        status: 'completed',
        completionMessage: 'USER_CANCELLED',
        startedAt: 1_700_000_000_000,
        backgroundedAt: 1_700_000_002_000,
      },
    ];
    useAppStore.setState({ language: 'zh' });
    render(<SidePanelFourQuestions />);
    const row = screen.getByTestId('sidepanel-bg-session-item');
    expect(row.getAttribute('data-status')).toBe('stopped');
    expect(screen.getByTestId('sidepanel-bg-session-status').textContent).toBe('已停止');
    expect(screen.queryByTestId('sidepanel-bg-session-stop')).toBeNull();
    expect(screen.getByTestId('sidepanel-bg-session-clear')).toBeTruthy();

    cleanup();
    useAppStore.setState({ language: 'en' });
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-bg-session-status').textContent).toBe('Stopped');
  });

  it('lists work Neo handed to the background with live progress, and stops it in place while the schedule stays', async () => {
    const invokeDomain = vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async (domain, action) => (
      domain === IPC_DOMAINS.TASK && action === 'cancelBackgroundTask' ? { cancelled: true } : null
    ) as never);
    vi.spyOn(ipcService, 'invoke').mockResolvedValue([] as never);
    useBackgroundTaskStore.setState({
      tasks: [
        delegatedTask(),
        delegatedTask({ id: 'run_other_session', sessionId: 'session-other', metadata: { shortName: '别处任务' } }),
      ],
    });
    cronMock.allJobs = [SAMPLE_CRON_JOB];

    render(<SidePanelFourQuestions />);

    const row = screen.getByTestId('sidepanel-bg-task-item');
    expect(row.getAttribute('data-status')).toBe('running');
    expect(row.textContent).toContain('网页周报');
    const status = screen.getByTestId('sidepanel-bg-task-status').textContent ?? '';
    expect(status).toMatch(/^12秒 · .*网页/);
    expect(row.textContent).not.toMatch(/web_fetch|run_delegated|running|session_command_center/i);
    expect(screen.getByTestId('sidepanel-section-background').textContent).not.toContain('别处任务');

    fireEvent.click(screen.getByTestId('sidepanel-bg-task-stop'));
    await waitFor(() => expect(invokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.TASK, 'cancelBackgroundTask', { taskId: 'run_delegated_report' },
    ));
    expect(cronMock.updateJob).not.toHaveBeenCalled();

    act(() => useBackgroundTaskStore.setState({
      tasks: [delegatedTask({ status: 'cancelled', completedAt: Date.now() })],
    }));
    expect(screen.getByTestId('sidepanel-bg-task-item').getAttribute('data-status')).toBe('stopped');
    expect(screen.getByTestId('sidepanel-bg-task-status').textContent).toBe('已停止');
    expect(screen.queryByTestId('sidepanel-bg-task-stop')).toBeNull();
    expect(screen.getByTestId('sidepanel-scheduled-job-item').textContent).toContain('下次运行');
    expect(screen.getByTestId('sidepanel-scheduled-job-stop')).toBeTruthy();
  });

  it('keeps counting from when the work was handed over, even as each new step moves the recorded start', () => {
    vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue(null as never);
    vi.spyOn(ipcService, 'invoke').mockResolvedValue([] as never);
    useBackgroundTaskStore.setState({
      tasks: [delegatedTask({ createdAt: Date.now() - 125_000, startedAt: Date.now() })],
    });
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-bg-task-status').textContent).toMatch(/^2分钟 · /);
  });

  it('says so when a background task could not be stopped, and opens its details from the name', async () => {
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async (domain) => (
      domain === IPC_DOMAINS.TASK ? { cancelled: false } : null
    ) as never);
    vi.spyOn(ipcService, 'invoke').mockResolvedValue([] as never);
    useBackgroundTaskStore.setState({ tasks: [delegatedTask()] });

    render(<SidePanelFourQuestions />);
    fireEvent.click(screen.getByTestId('sidepanel-bg-task-stop'));
    expect((await screen.findByTestId('sidepanel-bg-task-stop-hint')).textContent).toBe('这个任务已经结束或无法停止');
    expect(screen.getByTestId('sidepanel-bg-task-item').getAttribute('data-status')).toBe('running');

    fireEvent.click(screen.getByTestId('sidepanel-bg-task-open'));
    expect(useMemberViewStore.getState().viewingMemberId).toBe('run_delegated_report');
  });

  it('shows queued, waiting and finished background tasks in plain words and clears only the finished ones', () => {
    vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue(null as never);
    vi.spyOn(ipcService, 'invoke').mockResolvedValue([] as never);
    const dismissEndedTasks = vi.fn(async () => undefined);
    const original = useBackgroundTaskStore.getState().dismissEndedTasks;
    useBackgroundTaskStore.setState({
      dismissEndedTasks,
      tasks: [
        delegatedTask({ id: 'run_queued', status: 'queued', metadata: { shortName: '排队任务' } }),
        delegatedTask({ id: 'run_waiting', status: 'waiting_input', metadata: { shortName: '等待任务' } }),
        delegatedTask({ id: 'run_done', status: 'completed', metadata: { shortName: '完成任务' } }),
      ],
    });
    try {
      render(<SidePanelFourQuestions />);
      const rows = screen.getAllByTestId('sidepanel-bg-task-item');
      expect(rows.map((row) => row.getAttribute('data-status'))).toEqual(['queued', 'waiting', 'completed']);
      expect(rows[0].textContent).toContain('排队中');
      expect(rows[1].textContent).toContain('等你回应');
      expect(rows[2].textContent).toContain('已完成');
      // Queued work can still be called off; finished work has nothing left to stop.
      expect(rows[0].querySelector('[data-testid="sidepanel-bg-task-stop"]')).toBeTruthy();
      expect(rows[2].querySelector('[data-testid="sidepanel-bg-task-stop"]')).toBeNull();
      fireEvent.click(screen.getByTestId('sidepanel-bg-task-clear-finished'));
      expect(dismissEndedTasks).toHaveBeenCalledWith('session-report');
    } finally {
      useBackgroundTaskStore.setState({ dismissEndedTasks: original });
    }
  });

  it('refreshes the schedule list when a run starts or ends, and never under an open schedule editor', () => {
    const listeners = new Map<string, () => void>();
    const stopListening = vi.fn();
    vi.spyOn(ipcService, 'on').mockImplementation(((channel: string, listener: () => void) => {
      listeners.set(channel, listener);
      return stopListening;
    }) as never);
    cronMock.allJobs = [SAMPLE_CRON_JOB];

    const { unmount } = render(<SidePanelFourQuestions />);
    for (const channel of [IPC_CHANNELS.CRON_EXECUTION_STARTED, IPC_CHANNELS.CRON_EXECUTION_SETTLED]) {
      cronMock.refresh.mockClear();
      act(() => listeners.get(channel)?.());
      expect(cronMock.refresh, channel).toHaveBeenCalledTimes(1);
    }
    unmount();
    expect(stopListening).toHaveBeenCalled();

    listeners.clear();
    cronMock.refresh.mockClear();
    cronMock.isEditorOpen = true;
    render(<SidePanelFourQuestions />);
    expect(listeners.has(IPC_CHANNELS.CRON_EXECUTION_STARTED)).toBe(false);
    expect(cronMock.refresh).not.toHaveBeenCalled();
  });

  it('keeps checking a running schedule until it ends, then goes back to the next run', () => {
    vi.useFakeTimers();
    try {
      cronMock.allJobs = [SAMPLE_CRON_JOB];
      cronMock.latestExecutions = { [SAMPLE_CRON_JOB.id]: weeklyRun('running') };
      const { rerender } = render(<SidePanelFourQuestions />);
      expect(screen.getByTestId('sidepanel-scheduled-job-next').textContent).toBe('正在运行');

      act(() => { vi.advanceTimersByTime(CRON_HISTORY_TIMEOUTS.ACTIVE); });
      expect(cronMock.syncRunningExecutions).toHaveBeenCalledTimes(1);

      cronMock.refresh.mockClear();
      cronMock.latestExecutions = { [SAMPLE_CRON_JOB.id]: weeklyRun('completed') };
      rerender(<SidePanelFourQuestions key="settled" />);
      expect(screen.getByTestId('sidepanel-scheduled-job-next').textContent).toContain('下次运行');
      expect(cronMock.refresh).toHaveBeenCalledTimes(1);
      act(() => { vi.advanceTimersByTime(CRON_HISTORY_TIMEOUTS.ACTIVE * 3); });
      expect(cronMock.syncRunningExecutions).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists external services only, never the helpers Neo runs inside itself', () => {
    mcpState.servers = [
      { config: { name: 'memory-kv', type: 'in-process', enabled: true }, status: 'connected', toolCount: 4, resourceCount: 0 },
      { config: { name: 'code-index', type: 'in-process', enabled: true }, status: 'connected', toolCount: 3, resourceCount: 0 },
    ];
    const { unmount } = render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-connectors-empty')).toBeTruthy();
    unmount();

    mcpState.servers = [
      ...mcpState.servers,
      { config: { name: 'firecrawl', type: 'stdio', enabled: true }, status: 'connected', toolCount: 5, resourceCount: 0 },
    ];
    render(<SidePanelFourQuestions />);
    expect(screen.getAllByTestId('sidepanel-connector-chip').map((chip) => chip.textContent)).toEqual(['Firecrawl']);
  });

  it('passes resolved runId when stopping a running background team member (R1)', async () => {
    const storageRunId = createSwarmTraceStorageId({
      sessionId: 'session-report',
      runId: 'team-run-42',
      treeId: 'tree-1',
    });
    const detail: SwarmRunDetail = {
      run: {
        id: storageRunId,
        sessionId: 'session-report',
        coordinator: 'parallel',
        status: 'running',
        startedAt: 1_700_000_000_000,
        endedAt: null,
        totalAgents: 1,
        completedCount: 0,
        failedCount: 0,
        parallelPeak: 1,
        totalTokensIn: 0,
        totalTokensOut: 0,
        totalToolCalls: 0,
        totalCostUsd: 0,
        trigger: 'auto',
        errorSummary: null,
        aggregation: null,
        tags: [],
      },
      agents: [
        {
          runId: storageRunId,
          agentId: 'researcher',
          name: '资料调研员',
          role: 'researcher',
          status: 'running',
          startTime: 1_700_000_000_000,
          endTime: null,
          durationMs: null,
          tokensIn: 0,
          tokensOut: 0,
          toolCalls: 1,
          costUsd: 0,
          error: null,
          failureCategory: null,
          filesChanged: [],
          dispatchedTask: '核对三份周报',
        },
      ],
      events: [],
    };
    const invokeMock = vi.spyOn(ipcService, 'invoke').mockImplementation(((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([detail.run]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
      if (channel === IPC_CHANNELS.SWARM_CANCEL_AGENT) return Promise.resolve(true);
      return Promise.resolve(null);
    }) as typeof ipcService.invoke);
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') {
        return Promise.resolve({
          sessionId: 'session-report',
          generatedAt: Date.now(),
          nodes: [
            {
              id: 'researcher',
              role: 'researcher',
              name: '资料调研员',
              status: 'running',
              background: true,
              sources: ['swarm'],
              budgetSummary: {},
              createdAt: Date.now() - 8_000,
              updatedAt: Date.now(),
            },
          ],
          summary: { total: 1, running: 1, completed: 0, failed: 0, ownershipConflicts: [] },
        }) as never;
      }
      return Promise.resolve(null) as never;
    });

    render(<SidePanelFourQuestions />);
    const stopBtn = await screen.findByTestId('sidepanel-bg-task-stop');
    fireEvent.click(stopBtn);

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_CANCEL_AGENT, {
      sessionId: 'session-report',
      runId: 'team-run-42',
      agentId: 'researcher',
    }));
    expect(screen.queryByTestId('sidepanel-bg-task-stop-hint')).toBeNull();
  });

  it('shows incomplete cron runs with warning icon and incomplete copy instead of green completed (R2)', () => {
    vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue(null as never);
    vi.spyOn(ipcService, 'invoke').mockResolvedValue([] as never);
    const incompleteCronTask = delegatedTask({
      id: 'cron:exec-incomplete-1',
      kind: 'cron',
      source: 'cron',
      title: '每日舆情巡检',
      status: 'completed',
      completedAt: Date.now() - 5_000,
      metadata: {
        jobId: 'job-monitor',
        executionId: 'exec-incomplete-1',
        cronStatus: 'incomplete',
      },
    });
    useBackgroundTaskStore.setState({ tasks: [incompleteCronTask] });

    useAppStore.setState({ language: 'zh' });
    render(<SidePanelFourQuestions />);
    const zhRow = screen.getByTestId('sidepanel-bg-task-item');
    expect(zhRow.getAttribute('data-status')).toBe('incomplete');
    expect(screen.getByTestId('sidepanel-bg-task-status').textContent).toBe('未完成');
    expect(screen.getByTestId('sidepanel-bg-task-status').textContent).not.toBe('已完成');
    expect(zhRow.querySelector('.text-badge-warning')).toBeTruthy();
    expect(zhRow.querySelector('.text-badge-success')).toBeNull();
    expect(screen.getByTestId('sidepanel-bg-task-clear-finished')).toBeTruthy();

    cleanup();
    useAppStore.setState({ language: 'en' });
    render(<SidePanelFourQuestions />);
    const enRow = screen.getByTestId('sidepanel-bg-task-item');
    expect(enRow.getAttribute('data-status')).toBe('incomplete');
    expect(screen.getByTestId('sidepanel-bg-task-status').textContent).toBe('Incomplete');
    expect(screen.getByTestId('sidepanel-bg-task-status').textContent).not.toBe('Completed');
    expect(enRow.querySelector('.text-badge-warning')).toBeTruthy();
    expect(enRow.querySelector('.text-badge-success')).toBeNull();
  });

  it('refreshes the schedule list immediately on CRON_JOBS_CHANGED while the panel stays open, except when editor is open (R3)', () => {
    const listeners = new Map<string, () => void>();
    vi.spyOn(ipcService, 'on').mockImplementation(((channel: string, listener: () => void) => {
      listeners.set(channel, listener);
      return () => { listeners.delete(channel); };
    }) as never);

    // Panel opens while no scheduled jobs exist yet.
    const { rerender, unmount } = render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-background-empty')).toBeTruthy();
    expect(listeners.has(IPC_CHANNELS.CRON_JOBS_CHANGED)).toBe(true);

    // User creates a schedule via /schedule while panel stays open: host broadcasts CRON_JOBS_CHANGED.
    cronMock.refresh.mockClear();
    cronMock.allJobs = [SAMPLE_CRON_JOB];
    act(() => listeners.get(IPC_CHANNELS.CRON_JOBS_CHANGED)?.());
    expect(cronMock.refresh).toHaveBeenCalledTimes(1);

    rerender(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-scheduled-job-item').textContent).toContain('每周项目周报汇总');
    unmount();

    // Never subscribe or refresh under an open schedule editor.
    listeners.clear();
    cronMock.refresh.mockClear();
    cronMock.isEditorOpen = true;
    render(<SidePanelFourQuestions />);
    expect(listeners.has(IPC_CHANNELS.CRON_JOBS_CHANGED)).toBe(false);
    expect(cronMock.refresh).not.toHaveBeenCalled();
  });

  it('keeps the final folder name separate from truncatable parents for long and short paths while preserving sanitized tooltip', () => {
    // Long home-directory path in Chinese
    const longZhPath = '/Users/demo/Documents/Company-2026/Q4-Deliverables/Weekly-Summary-Archive/周报资料';
    useAppStore.setState({ language: 'zh', workingDirectory: longZhPath });
    render(<SidePanelFourQuestions />);
    const longZhRow = screen.getByTestId('sidepanel-env-folder');
    expect(longZhRow.getAttribute('title')).toBe('~/Documents/Company-2026/Q4-Deliverables/Weekly-Summary-Archive/周报资料');
    expect(longZhRow.getAttribute('title')).not.toContain('/Users/demo');
    const longZhParent = screen.getByTestId('sidepanel-env-folder-parent');
    const longZhName = screen.getByTestId('sidepanel-env-folder-name');
    expect(longZhParent.textContent).toBe('~/Documents/Company-2026/Q4-Deliverables/Weekly-Summary-Archive');
    expect(longZhParent.className).toContain('truncate');
    expect(longZhParent.className).toContain('min-w-0');
    expect(longZhName.textContent).toBe('周报资料');
    expect(longZhName.className).toContain('shrink-0');

    // Long non-home path in English
    cleanup();
    const longEnPath = '/tmp/neo-sidepanel-long-parent-workspace-archive-2026-q4-deliverables/Reports';
    useAppStore.setState({ language: 'en', workingDirectory: longEnPath });
    render(<SidePanelFourQuestions />);
    const longEnRow = screen.getByTestId('sidepanel-env-folder');
    expect(longEnRow.getAttribute('title')).toBe('neo-sidepanel-long-parent-workspace-archive-2026-q4-deliverables/Reports');
    expect(screen.getByTestId('sidepanel-env-folder-parent').textContent)
      .toBe('neo-sidepanel-long-parent-workspace-archive-2026-q4-deliverables');
    expect(screen.getByTestId('sidepanel-env-folder-name').textContent).toBe('Reports');
    expect(screen.getByTestId('sidepanel-env-folder-name').className).toContain('shrink-0');

    // Short two-segment path
    cleanup();
    useAppStore.setState({ language: 'zh', workingDirectory: '/workspace/周报资料' });
    render(<SidePanelFourQuestions />);
    const shortRow = screen.getByTestId('sidepanel-env-folder');
    expect(shortRow.getAttribute('title')).toBe('/workspace/周报资料');
    expect(screen.getByTestId('sidepanel-env-folder-parent').textContent).toBe('/workspace');
    expect(screen.getByTestId('sidepanel-env-folder-name').textContent).toBe('周报资料');

    // Single-segment root/home path (~) has no parent prefix
    cleanup();
    useAppStore.setState({ language: 'en', workingDirectory: '/Users/demo' });
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-env-folder').getAttribute('title')).toBe('~');
    expect(screen.queryByTestId('sidepanel-env-folder-parent')).toBeNull();
    expect(screen.getByTestId('sidepanel-env-folder-name').textContent).toBe('~');

    // Unbound folder shows localized placeholder with no split segments
    cleanup();
    useAppStore.setState({ language: 'zh', workingDirectory: null });
    render(<SidePanelFourQuestions />);
    expect(screen.getByTestId('sidepanel-env-folder').textContent).toBe('暂未绑定文件夹');
    expect(screen.queryByTestId('sidepanel-env-folder-parent')).toBeNull();
    expect(screen.queryByTestId('sidepanel-env-folder-name')).toBeNull();
  });
});
