// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ContextHealthState } from '@shared/contract/contextHealth';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import type { CronJobDefinition } from '@shared/contract';
import type { ConnectorStatusSummary } from '@shared/ipc';

const connectorState = vi.hoisted(() => ({
  statuses: [] as ConnectorStatusSummary[],
}));

const mcpState = vi.hoisted(() => ({
  servers: [] as Array<{
    config: { name: string; type: 'stdio' | 'sse' | 'http'; enabled: boolean; command?: string };
    status: 'connected' | 'disconnected' | 'connecting' | 'error';
    toolCount: number;
    resourceCount: number;
  }>,
}));

const compactActions = vi.hoisted(() => ({
  handleCompact: vi.fn(),
  isCompacting: false,
}));

const cronMock = vi.hoisted(() => ({
  jobs: [] as CronJobDefinition[],
  latestExecutions: {} as Record<string, { status?: string } | null>,
  updateJob: vi.fn(async () => null),
  refresh: vi.fn(async () => undefined),
}));

const sessionMock = vi.hoisted(() => ({
  backgroundSessions: [] as BackgroundSessionInfo[],
  sessions: [] as Array<{ id: string; title: string }>,
  moveToForeground: vi.fn(),
  stopBackgroundSession: vi.fn(async () => undefined),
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
import { SessionTypeFilterBar } from '../../../src/renderer/components/features/sidebar/SessionTypeFilterBar';
import { backgroundPanelEn, backgroundPanelZh } from '../../../src/renderer/i18n/backgroundPanel';
import { useAppStore } from '../../../src/renderer/stores/appStore';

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

function resetFixtures() {
  connectorState.statuses = [];
  mcpState.servers = [];
  compactActions.handleCompact.mockReset();
  compactActions.isCompacting = false;
  cronMock.jobs = [];
  cronMock.updateJob.mockReset();
  cronMock.refresh.mockReset();
  sessionMock.backgroundSessions = [];
  sessionMock.sessions = [];
  sessionMock.moveToForeground.mockReset();
  sessionMock.stopBackgroundSession.mockReset();
  sessionMock.dismissBackgroundSession.mockReset();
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
    cronMock.jobs = [SAMPLE_CRON_JOB];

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
    cronMock.jobs = [SAMPLE_CRON_JOB];

    render(<SidePanelFourQuestions />);

    fireEvent.click(screen.getByTestId('sidepanel-bg-session-stop'));
    expect(sessionMock.stopBackgroundSession).toHaveBeenCalledWith('bg-run-1', backgroundedAt);

    fireEvent.click(screen.getByTestId('sidepanel-bg-session-clear'));
    expect(sessionMock.dismissBackgroundSession).toHaveBeenCalledWith('bg-done-2');

    fireEvent.click(screen.getByTestId('sidepanel-scheduled-job-stop'));
    expect(cronMock.updateJob).toHaveBeenCalledWith('job-weekly-summary', { enabled: false });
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
});
