// @vitest-environment jsdom
// 定时运行每一行的终态只认它自己那一次执行（PR#4613 返修 r3）：
// 重启后 cronStore 是冷的，侧栏正常加载只带回每个任务最近一次执行；同一任务的旧运行
// 在内存里查不到。旧运行的会话落库是 completed，但它自己的执行失败了 / 权限被拒且没产出，
// 侧栏（展开运行历史后）和项目抽屉都不能把它画成绿色「完成」，最新那次成功的运行照常绿色。
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../src/shared/contract';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';

const boundary = vi.hoisted(() => ({
  invoke: vi.fn(),
  language: 'zh' as 'zh' | 'en',
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: vi.fn(async () => undefined),
    invokeDomain: vi.fn(async () => []),
    on: () => () => undefined,
  },
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[boundary.language], language: boundary.language }) };
});

import { Sidebar } from '../../../src/renderer/components/Sidebar';
import { languages } from '../../../src/renderer/i18n';
import { interpolatePlural } from '../../../src/renderer/i18n/interpolate';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { resetSessionListLoadState } from '../../../src/renderer/stores/sessionListPagination';
import { useSessionUIStore } from '../../../src/renderer/stores/sessionUIStore';

const JOB_ID = 'job-weekly-notes';
const FOLDER = 'weekly-notes';
const TITLE = '[Schedule] 周会行动项';

const job: CronJobDefinition = {
  id: JOB_ID,
  name: '周会行动项',
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 9 * * 1' },
  action: { type: 'agent', agentType: 'default', prompt: '读会议纪要，写一份短的行动项报告' },
  runsOn: 'local',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

function runSession(id: string, executionId: string, updatedAt: number, messageCount: number) {
  return {
    id,
    title: TITLE,
    type: 'schedule',
    status: 'completed',
    workingDirectory: `/repo/${FOLDER}`,
    createdAt: updatedAt - 60_000,
    updatedAt,
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    origin: { kind: 'cron', id: JOB_ID, name: '周会行动项' },
    sourceRunId: executionId,
    readOnly: true,
    messageCount,
    turnCount: 1,
  } satisfies Session & { messageCount: number; turnCount: number };
}

// 两次运行的会话都落成 completed；只有执行记录分得出谁成功、谁没交付。
const earlierRun = runSession('run-earlier', 'exec-earlier', 1_796_000_000_000, 3);
const latestRun = runSession('run-latest', 'exec-latest', 1_796_600_000_000, 5);

const latestExecution: CronJobExecution = {
  id: 'exec-latest',
  jobId: JOB_ID,
  runsOn: 'local',
  sessionId: latestRun.id,
  status: 'completed',
  scheduledAt: latestRun.updatedAt - 60_000,
  startedAt: latestRun.updatedAt - 60_000,
  completedAt: latestRun.updatedAt,
  retryAttempt: 0,
  result: { sessionId: latestRun.id, digest: { artifacts: ['行动项.md'] } },
};

const earlierBase = {
  id: 'exec-earlier',
  jobId: JOB_ID,
  runsOn: 'local' as const,
  sessionId: earlierRun.id,
  scheduledAt: earlierRun.updatedAt - 60_000,
  startedAt: earlierRun.updatedAt - 60_000,
  completedAt: earlierRun.updatedAt,
  retryAttempt: 0,
};

const EARLIER_EXECUTIONS: Record<'denied' | 'failed', CronJobExecution> = {
  // 写报告那一步被拒，什么也没产出：回合正常结束，会话照样是 completed。
  denied: {
    ...earlierBase,
    status: 'completed',
    result: {
      sessionId: earlierRun.id,
      permissionDenied: { count: 1, steps: [{ tool: 'Write', summary: 'Write 行动项.md', reason: 'user' }] },
    },
  },
  // 回合结束后收尾失败：执行记录 failed，会话终态早已落成 completed。
  failed: {
    ...earlierBase,
    status: 'failed',
    error: 'Result delivery failed',
  },
};

// 排在前面的另一个任务：cronStore 会自动选中第一个任务并读它的 20 条历史，
// 这里让被测任务不是那一个——它在内存里只有「最近一次」。
const morningJob: CronJobDefinition = { ...job, id: 'job-morning-brief', name: '晨报' };
const morningExecution: CronJobExecution = {
  id: 'exec-morning',
  jobId: morningJob.id,
  runsOn: 'local',
  sessionId: 'run-morning-not-loaded',
  status: 'completed',
  scheduledAt: 1_796_500_000_000,
  retryAttempt: 0,
};

let earlierExecution: CronJobExecution;
const originalDomainAPI = window.domainAPI;

/** 与 host 的 getExecutions 同口径：按时间正序返回最近 limit 条。 */
function executionsForJob(jobId: string, limit: number): CronJobExecution[] {
  const history = jobId === JOB_ID ? [earlierExecution, latestExecution] : jobId === morningJob.id ? [morningExecution] : [];
  return history.slice(-limit);
}

beforeEach(() => {
  vi.clearAllMocks();
  boundary.invoke.mockImplementation(async (domain: string, action: string, payload?: unknown) => {
    if (domain === IPC_DOMAINS.SESSION && action === 'list') {
      return { success: true, data: [latestRun, earlierRun] };
    }
    // 侧栏挂载时会建一个空白新会话（与 host 同形的返回）；空白会话不进侧栏分组。
    if (domain === IPC_DOMAINS.SESSION && action === 'create') {
      const { title } = payload as { title: string };
      return {
        success: true,
        data: { id: 'blank-new-session', title, type: 'chat', createdAt: 1, updatedAt: 1, modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL } },
      };
    }
    if (domain === IPC_DOMAINS.CRON && action === 'listJobs') return { success: true, data: [morningJob, job] };
    // 冷启动：任务列表只带每个任务最近一次执行（limit=1），旧运行不在这份缓存里。
    if (domain === IPC_DOMAINS.CRON && action === 'getExecutions') {
      const { jobId, limit } = payload as { jobId: string; limit: number };
      return { success: true, data: executionsForJob(jobId, limit) };
    }
    if (domain === IPC_DOMAINS.CRON && action === 'getExecutionsForSessions') {
      const rows: Record<string, CronJobExecution> = { [earlierRun.id]: earlierExecution, [latestRun.id]: latestExecution };
      const ids = (payload as { sessionIds: string[] }).sessionIds;
      return { success: true, data: Object.fromEntries(ids.filter((id) => rows[id]).map((id) => [id, rows[id]])) };
    }
    if (domain === IPC_DOMAINS.SYNC) return { success: true, data: useAuthStore.getInitialState().syncStatus };
    return { success: true, data: [] };
  });
  window.domainAPI = { ...originalDomainAPI, invoke: boundary.invoke };
  useAuthStore.setState(useAuthStore.getInitialState());
  useSessionStore.setState(useSessionStore.getInitialState());
  useSessionUIStore.setState(useSessionUIStore.getInitialState());
  useCronStore.setState(useCronStore.getInitialState());
  resetSessionListLoadState();
});

afterEach(() => {
  cleanup();
  window.domainAPI = originalDomainAPI;
  boundary.language = 'zh';
  useAppStore.setState({ language: 'zh' });
});

describe('scheduled run rows read their own persisted execution after a restart', () => {
  it.each([
    ['denied', 'zh'],
    ['denied', 'en'],
    ['failed', 'zh'],
    ['failed', 'en'],
  ] as const)('earlier %s run shows attention, latest run shows completion (%s)', async (outcome, language) => {
    boundary.language = language;
    useAppStore.setState({ language });
    earlierExecution = EARLIER_EXECUTIONS[outcome];
    const copy = languages[language];
    // 冷缓存：侧栏加载前 cron 执行缓存是空的。
    expect(useCronStore.getState().latestExecutions).toEqual({});
    expect(useCronStore.getState().recentExecutions).toEqual([]);
    expect(useCronStore.getState().executionsByJobId).toEqual({});

    render(<Sidebar />);
    await act(async () => { await useSessionStore.getState().loadSessions(); });

    // 最新一次运行：它自己的执行成功，行下方状态行是绿色「完成」。
    await waitFor(() => {
      const latestRow = screen.getByTestId(`sidebar-session-${latestRun.id}`);
      expect(latestRow.querySelector('[data-testid="sidebar-cron-run-completed"]')?.textContent)
        .toBe(copy.cronCenter.status.completed);
    });
    // 这份「最近一次」缓存只认得最新运行，旧运行不在任何内存执行缓存里。
    expect(useCronStore.getState().latestExecutions[JOB_ID]?.id).toBe(latestExecution.id);
    expect(useCronStore.getState().recentExecutions).toEqual([]);
    expect(useCronStore.getState().executionsByJobId[JOB_ID]).toBeUndefined();

    expect(screen.queryByTestId('sidebar-cron-run-toggle')).toBeNull();
    // 打开旧运行也不在侧栏弹出第二行；改由搜索露出旧运行行，校验它仍按自己那次执行显终态。
    act(() => useSessionStore.setState({ currentSessionId: earlierRun.id }));
    expect(screen.queryByTestId(`sidebar-session-${earlierRun.id}`)).toBeNull();
    act(() => useSessionUIStore.setState({ searchQuery: '周会' }));
    await waitFor(() => {
      const earlierRow = screen.getByTestId(`sidebar-session-${earlierRun.id}`);
      expect(earlierRow.closest('[data-testid="sidebar-cron-older-run"]')).toBeNull();
      expect(earlierRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
      expect(earlierRow.innerHTML).not.toContain('text-badge-success');
      if (outcome === 'denied') {
        expect(earlierRow.querySelector('[data-testid="sidebar-cron-permission-denied"]')?.textContent)
          .toBe(copy.cronCenter.permissionDeniedBadge);
      } else {
        expect(earlierRow.querySelector('.bg-mark-danger')).toBeTruthy();
      }
    });
    const latestRow = screen.getByTestId(`sidebar-session-${latestRun.id}`);
    expect(latestRow.querySelector('[data-testid="sidebar-cron-run-completed"]')?.textContent)
      .toBe(copy.cronCenter.status.completed);
    act(() => useSessionUIStore.setState({ searchQuery: '' }));

    // 项目抽屉：同一份逐会话结果。
    fireEvent.click(screen.getByRole('button', { name: copy.sidebarProject.moreActions.replace('{name}', FOLDER) }));
    fireEvent.click(screen.getByRole('menuitem', { name: copy.sidebarProject.openConsole }));
    const drawer = screen.getByRole('dialog');
    const card = (messageCount: number) => {
      const countText = interpolatePlural(copy.sidebarProject.messageCount, messageCount);
      const match = within(drawer).getAllByRole('button')
        .filter((button) => button.getAttribute('aria-label')?.includes('周会行动项') && button.textContent?.includes(countText));
      expect(match).toHaveLength(1);
      return match[0];
    };
    const earlierCard = card(earlierRun.messageCount);
    const latestCard = card(latestRun.messageCount);
    expect(earlierCard.textContent).not.toContain(copy.outcomeWords.completed.timeline.label);
    expect(earlierCard.innerHTML).not.toContain('text-badge-success');
    if (outcome === 'denied') {
      expect(earlierCard.textContent).toContain(copy.cronCenter.permissionDeniedBadge);
      expect(earlierCard.innerHTML).toContain('text-badge-warning');
    } else {
      expect(earlierCard.textContent).toContain(copy.common.error);
      expect(earlierCard.innerHTML).toContain('text-badge-danger');
    }
    expect(latestCard.textContent).toContain(copy.outcomeWords.completed.timeline.label);
    expect(latestCard.innerHTML).toContain('text-badge-success');

    // 数据来自侧栏正常加载：会话列表一到就按会话 id 向 host 要各自的执行记录。
    const lookups = boundary.invoke.mock.calls.filter(([domain, action]) =>
      domain === IPC_DOMAINS.CRON && action === 'getExecutionsForSessions');
    expect(lookups.length).toBeGreaterThan(0);
    expect((lookups[0]![2] as { sessionIds: string[] }).sessionIds.sort()).toEqual([earlierRun.id, latestRun.id].sort());
  });
});
