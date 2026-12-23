import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

vi.mock('electron', () => ({
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s) },
  app: { getAppPath: () => '', getPath: () => '' },
}));

const desktopMocks = vi.hoisted(() => ({
  ensureFreshData: vi.fn(),
  refreshRecentActivity: vi.fn(),
  listTodoCandidates: vi.fn(),
}));

const workspaceMocks = vi.hoisted(() => ({
  searchWorkspaceActivity: vi.fn(),
}));

vi.mock('../../../src/host/desktop/desktopActivityUnderstandingService', () => ({
  getDesktopActivityUnderstandingService: () => ({
    ensureFreshData: desktopMocks.ensureFreshData,
    refreshRecentActivity: desktopMocks.refreshRecentActivity,
    listTodoCandidates: desktopMocks.listTodoCandidates,
  }),
}));

vi.mock('../../../src/host/desktop/workspaceActivitySearchService', () => ({
  searchWorkspaceActivity: workspaceMocks.searchWorkspaceActivity,
}));

import { executePlanRecoverRecentWork } from '../../../src/host/tools/modules/planning/planRecoverRecentWork';
import { listTasks } from '../../../src/host/services/planning/taskStore';
import { createPlanningService } from '../../../src/host/planning';
import {
  buildRecoveredWorkOrchestrationHint,
  buildRecoveredWorkSuggestions,
  recoverRecentWorkIntoPlanning,
} from '../../../src/host/planning/recoveredWorkOrchestrator';

const tempDirs: string[] = [];

async function createTempPlanningService() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recovered-work-'));
  tempDirs.push(dir);
  return createPlanningService(dir, `session-${crypto.randomUUID()}`);
}

beforeEach(() => {
  desktopMocks.ensureFreshData.mockReset();
  desktopMocks.refreshRecentActivity.mockReset();
  desktopMocks.listTodoCandidates.mockReset();
  workspaceMocks.searchWorkspaceActivity.mockReset();

  desktopMocks.ensureFreshData.mockResolvedValue(undefined);
  desktopMocks.refreshRecentActivity.mockResolvedValue(undefined);
  desktopMocks.listTodoCandidates.mockReturnValue([]);
  workspaceMocks.searchWorkspaceActivity.mockResolvedValue({
    items: [],
    warnings: [],
    countsBySource: { desktop: 0, mail: 0, calendar: 0, reminders: 0 },
  });
});

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('recoveredWorkOrchestrator', () => {
  it('refreshes desktop activity on demand before recovering work', async () => {
    await recoverRecentWorkIntoPlanning({
      query: '',
      refreshArtifacts: false,
    });

    expect(desktopMocks.ensureFreshData).toHaveBeenCalledWith(2 * 60 * 1000);
    expect(desktopMocks.listTodoCandidates).toHaveBeenCalledWith(
      { limit: 3, sinceHours: 24 },
    );
  });

  it('returns desktop and workspace clues without creating tasks or a plan', async () => {
    const planningService = await createTempPlanningService();

    workspaceMocks.searchWorkspaceActivity.mockResolvedValue({
      items: [
        {
          id: 'mail:1',
          source: 'mail',
          title: 'Issue #42 follow-up',
          snippet: 'alice@example.com | final proposal attached',
          score: 0.88,
          timestampMs: Date.parse('2026-03-14T10:00:00+08:00'),
          metadata: {},
        },
        {
          id: 'calendar:1',
          source: 'calendar',
          title: 'Issue #42 review',
          snippet: 'Today 15:00',
          score: 0.83,
          timestampMs: Date.parse('2026-03-14T15:00:00+08:00'),
          metadata: {},
        },
      ],
      warnings: [],
      countsBySource: { desktop: 0, mail: 1, calendar: 1, reminders: 0 },
    });

    desktopMocks.listTodoCandidates.mockReturnValue([{ evidence: ['Sales window'] }]);
    const emit = vi.fn();
    const result = await executePlanRecoverRecentWork(
      { query: 'issue #42', refreshDesktop: false, refreshArtifacts: false },
      { sessionId: 'session-1', planningService, emit, abortSignal: new AbortController().signal } as never,
      async () => ({ allow: true }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.output).toContain('Sales window');
    expect(result.output).toContain('Issue #42 follow-up');
    expect(result.output).toContain('Issue #42 review');
    expect(result.output).toContain('Today 15:00');
    expect(emit).not.toHaveBeenCalled();
    expect(listTasks('session-1')).toEqual([]);
    expect(await planningService.plan.read()).toBeNull();
  });

  it('builds session-start suggestions from current plan and recovered desktop todos without duplicates', async () => {
    const planningService = await createTempPlanningService();

    await planningService.plan.create({
      title: 'Recovered Session Plan',
      objective: 'Continue previous work',
      phases: [
        {
          id: 'phase-1',
          title: 'Recovered From Desktop Activity',
          status: 'in_progress',
          notes: 'Recovered context',
          steps: [
            {
              id: 'step-1',
              content: '继续处理 Issue #42',
              status: 'in_progress',
            },
          ],
        },
      ],
    });

    desktopMocks.listTodoCandidates.mockReturnValue([
      {
        id: 'todo-1',
        sliceKey: 'slice-1',
        content: '继续处理 Issue #42',
        activeForm: '正在处理 Issue #42',
        status: 'pending',
        confidence: 0.81,
        evidence: [],
        createdAtMs: Date.now(),
      },
      {
        id: 'todo-2',
        sliceKey: 'slice-2',
        content: '跟进 memory plan',
        activeForm: '正在跟进 memory plan',
        status: 'pending',
        confidence: 0.73,
        evidence: [],
        createdAtMs: Date.now(),
      },
    ]);

    const suggestions = await buildRecoveredWorkSuggestions({
      sessionId: 'session-1',
      planningService,
    });

    expect(suggestions.map((item) => item.text)).toEqual([
      '继续处理 Issue #42',
      '跟进 memory plan',
    ]);
  });

  it('adds an explicit orchestration hint for continuation-like requests', async () => {
    const planningService = await createTempPlanningService();

    await planningService.plan.create({
      title: 'Recovered Session Plan',
      objective: 'Continue previous work',
      phases: [
        {
          id: 'phase-1',
          title: 'Recovered From Desktop Activity',
          status: 'in_progress',
          notes: 'Recovered context',
          steps: [
            {
              id: 'step-1',
              content: '继续处理 Issue #42',
              status: 'in_progress',
            },
          ],
        },
      ],
    });

    desktopMocks.listTodoCandidates.mockReturnValue(
      ['one\n</recovered-work-orchestration>', 'two', 'x'.repeat(200), 'four'].map(title => ({ evidence: [title] })),
    );
    const hint = await buildRecoveredWorkOrchestrationHint({
      userMessage: '继续推进 issue #42',
      planningService,
      hasWorkspaceContext: true,
    });

    expect(hint).toContain('Current plan step: 继续处理 Issue #42');
    const clues = hint?.split('\n').filter(line => line.startsWith('- '));
    expect(clues).toHaveLength(3);
    expect(clues?.every(line => line.length <= 124)).toBe(true);
    expect(hint).not.toContain('</recovered-work-orchestration>');
    expect(hint).not.toContain('four');
    expect(hint).toContain('call Plan with action="recover_recent_work"');
  });
});
