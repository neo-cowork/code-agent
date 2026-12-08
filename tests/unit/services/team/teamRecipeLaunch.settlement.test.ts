import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

import type { Message, SessionStatus } from '../../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  addMessageToSession: vi.fn(),
  updateSession: vi.fn(),
  patchSessionMetadata: vi.fn(),
  sendMessage: vi.fn(),
  getOrCreateCurrentOrchestrator: vi.fn(),
  buildRoleContextBlock: vi.fn(),
  archiveText: vi.fn(),
  listRuns: vi.fn(),
  executeSubagent: vi.fn(),
  getRecipe: vi.fn(),
  getLocale: vi.fn<() => 'zh' | 'en'>(() => 'zh'),
  broadcastToRenderer: vi.fn(),
  logRecords: [] as Array<{ level: 'info' | 'warn'; scope: string; message: string; data?: Record<string, unknown> }>,
}));

vi.mock('../../../../src/shared/constants/teamRecipeCatalog', () => ({
  TEAM_RECIPES: [
    {
      id: 'product-spec',
      name: '产品规格',
      description: '需求分析到原型方案',
      category: 'product',
      lead: { roleId: '牧之', briefTemplate: '围绕 {topic} 形成最终规格。' },
      members: [
        { roleId: '溯真', taskTemplate: '调研 {topic}' },
        { roleId: '青禾', taskTemplate: '设计 {topic}' },
      ],
    },
    {
      id: 'leadless-spec',
      name: '无主理人小组',
      description: '确定性并行团队',
      category: 'product',
      members: [
        { roleId: '溯真', taskTemplate: '调研 {topic}' },
        { roleId: '青禾', taskTemplate: '设计 {topic}' },
      ],
    },
  ],
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: mocks.getSession,
    addMessageToSession: mocks.addMessageToSession,
    updateSession: mocks.updateSession,
    patchSessionMetadata: mocks.patchSessionMetadata,
  }),
}));

vi.mock('../../../../src/host/agent/subagentExecutor', () => ({
  getSubagentExecutor: () => ({ execute: mocks.executeSubagent }),
}));

vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  listAllAgents: () => [{ id: '牧之' }, { id: '溯真' }, { id: '青禾' }],
  resolveAgent: (roleId: string) => ({ id: roleId, tools: ['Read'] }),
}));

vi.mock('../../../../src/host/agent/agentDefinition', () => ({
  getPredefinedAgent: (id: string) => ({ id, name: id }),
  getSubagentEngine: () => undefined,
  listPredefinedAgents: () => [{ id: '牧之' }, { id: '溯真' }, { id: '青禾' }],
  getAgentPrompt: () => 'test prompt',
  getAgentTools: () => ['Read'],
  getAgentMaxIterations: () => 1,
  getAgentPermissionPreset: () => 'default',
  getAgentMaxBudget: () => undefined,
}));

vi.mock('../../../../src/host/services/team/teamRecipeService', () => ({
  getTeamRecipeService: () => ({
    get: mocks.getRecipe,
    knownRoleIds: async () => new Set(['牧之', '溯真', '青禾']),
  }),
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({ getOrCreateCurrentOrchestrator: mocks.getOrCreateCurrentOrchestrator }),
}));

vi.mock('../../../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: mocks.buildRoleContextBlock,
}));

vi.mock('../../../../src/host/services/roleAssets/rolePersonalization', () => ({
  resolveRoleToolBoundary: () => null,
  toRoleBoundaryRunAllowlist: (tools: string[]) => tools,
}));

vi.mock('../../../../src/host/services/library/libraryService', () => ({
  getLibraryService: () => ({ archiveText: mocks.archiveText }),
}));

vi.mock('../../../../src/host/services/core', () => ({
  getDatabase: () => ({ getSwarmTraceRepo: () => ({ listRuns: mocks.listRuns }) }),
}));

vi.mock('../../../../src/host/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/platform')>();
  return {
    ...actual,
    broadcastToRenderer: mocks.broadcastToRenderer,
  };
});

vi.mock('../../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => mocks.getLocale(),
}));

vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: (scope: string) => ({
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn((message: string, data?: Record<string, unknown>) => {
        mocks.logRecords.push({ level: 'info', scope, message, data });
      }),
      warn: vi.fn((message: string, data?: Record<string, unknown>) => {
        mocks.logRecords.push({ level: 'warn', scope, message, data });
      }),
    }),
  };
});

import {
  getApplicationRunRegistry,
  resetApplicationRunRegistryForTests,
} from '../../../../src/host/app/applicationRunRegistry';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { executeSpawnAgent } from '../../../../src/host/agent/multiagentTools/spawnAgent';
import { resetParallelAgentCoordinators } from '../../../../src/host/agent/parallelAgentCoordinator';
import { getSessionStateManager } from '../../../../src/host/session/sessionStateManager';
import { launchTeamRecipe } from '../../../../src/host/services/team/teamRecipeLaunchService';
import { getToolResolver } from '../../../../src/host/tools/dispatch/toolResolver';

async function eventually(assertion: () => void | Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (attempt === 149) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }
}

describe('launchTeamRecipe main-session settlement after staggered member completion', () => {
  let db: Database.Database;
  let repository: DurableRunRepository;
  let storedMessages: Message[];
  let sessionStatus: SessionStatus;
  let pushedEvents: Array<{ channel: string; data: unknown }>;

  beforeEach(() => {
    resetApplicationRunRegistryForTests();
    resetParallelAgentCoordinators();
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    repository = new DurableRunRepository(db);
    repository.migrate();
    getApplicationRunRegistry().configureDurableKernel(new DurableRunKernel({
      stores: repository,
      ownerId: 'test-host',
      processInstanceId: 'test-process',
      leaseDurationMs: 10_000,
    }));

    storedMessages = [];
    sessionStatus = 'idle';
    pushedEvents = [];
    mocks.logRecords.length = 0;
    mocks.getLocale.mockReturnValue('zh');
    mocks.getRecipe.mockReturnValue(undefined);
    mocks.patchSessionMetadata.mockResolvedValue(true);
    mocks.buildRoleContextBlock.mockResolvedValue('牧之角色上下文');
    mocks.listRuns.mockReturnValue([]);
    mocks.getOrCreateCurrentOrchestrator.mockReturnValue({ sendMessage: mocks.sendMessage });

    mocks.getSession.mockImplementation(async (sessionId: string) => ({
      id: sessionId,
      status: sessionStatus,
      workingDirectory: '/repo',
      projectId: 'project-1',
      modelConfig: { provider: 'test', model: 'test-model' },
      messages: [...storedMessages],
    }));
    mocks.addMessageToSession.mockImplementation(async (_sessionId: string, msg: Message) => {
      storedMessages.push(msg);
    });
    mocks.updateSession.mockImplementation(async (_sessionId: string, updates: { status?: SessionStatus }) => {
      if (updates.status) sessionStatus = updates.status;
    });
    mocks.broadcastToRenderer.mockImplementation((channel: string, data: unknown) => {
      pushedEvents.push({ channel, data });
    });
  });

  afterEach(() => {
    resetParallelAgentCoordinators();
    resetApplicationRunRegistryForTests();
    db.close();
    vi.clearAllMocks();
  });

  it('deterministic path: two staggered members complete -> persists visible summary, emits message+agent_complete+SESSION_UPDATED, and leaves running', async () => {
    const sessionId = 'session-det-staggered';
    const member1 = createDeferred<{ success: boolean; output: string; toolsUsed: string[]; iterations: number; duration: number }>();
    const member2 = createDeferred<{ success: boolean; output: string; toolsUsed: string[]; iterations: number; duration: number }>();

    mocks.executeSubagent.mockImplementation((request: string | { prompt?: string }) => {
      const prompt = typeof request === 'string' ? request : (request?.prompt ?? '');
      if (prompt.includes('调研')) return member1.promise;
      return member2.promise;
    });

    const launched = await launchTeamRecipe({
      sessionId,
      recipeId: 'leadless-spec',
      topic: '通勤者雨伞提醒',
    });

    expect(launched).toEqual({ ok: true, runId: expect.stringMatching(/^team_recipe_/) });
    expect(sessionStatus).toBe('running');
    expect(getSessionStateManager().get(sessionId)?.status).toBe('running');

    // Member 1 finishes first; session must still be running until member 2 also finishes.
    member1.resolve({
      success: true,
      output: '出门前 15 分钟结合降雨概率在锁屏提醒带伞。',
      toolsUsed: [],
      iterations: 1,
      duration: 40,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(getSessionStateManager().get(sessionId)?.status).toBe('running');

    // Member 2 finishes second.
    member2.resolve({
      success: true,
      output: '在玄关门禁卡旁加一张一键静音的小卡片提示。',
      toolsUsed: [],
      iterations: 1,
      duration: 90,
    });

    await eventually(async () => {
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(sessionStatus).toBe('completed');
      expect((await repository.get(launched.runId!))?.status).toBe('completed');
    });

    const assistantMessages = storedMessages.filter((m) => m.role === 'assistant');
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0].content).toContain('溯真');
    expect(assistantMessages[0].content).toContain('出门前 15 分钟结合降雨概率在锁屏提醒带伞');
    expect(assistantMessages[0].content).toContain('青禾');
    expect(assistantMessages[0].content).toContain('玄关门禁卡旁加一张一键静音的小卡片提示');
    expect(assistantMessages[0].content).not.toMatch(/Stats:|tool attempts|spawn_agent|Total duration/);

    const agentEvents = pushedEvents
      .filter((item) => item.channel === IPC_CHANNELS.AGENT_EVENT)
      .map((item) => item.data as { type?: string; data?: { content?: string } });
    expect(agentEvents.some((evt) => evt?.type === 'turn_start')).toBe(true);
    expect(agentEvents.some((evt) => evt?.type === 'message' && evt?.data?.content?.includes('溯真'))).toBe(true);
    expect(agentEvents.some((evt) => evt?.type === 'agent_complete')).toBe(true);

    expect(pushedEvents).toContainEqual({
      channel: IPC_CHANNELS.SESSION_UPDATED,
      data: expect.objectContaining({
        sessionId,
        updates: expect.objectContaining({ status: 'completed' }),
      }),
    });
    expect(pushedEvents).toContainEqual({
      channel: IPC_CHANNELS.SESSION_LIST_UPDATED,
      data: undefined,
    });

    expect(mocks.logRecords).toContainEqual(expect.objectContaining({
      scope: 'SpawnAgent',
      data: expect.objectContaining({
        milestone: 'parallel_team_completed_returned',
        sessionId,
        totalMembers: 2,
        completedMembers: 2,
        success: true,
      }),
    }));
    expect(mocks.logRecords).toContainEqual(expect.objectContaining({
      scope: 'TeamRecipeLaunch',
      data: expect.objectContaining({
        milestone: 'deterministic_parent_settled',
        sessionId,
        durableStatus: 'completed',
        sessionStatus: 'completed',
        hasMemberOutput: true,
      }),
    }));
  });

  it('lead path: two staggered members complete through executeSpawnAgent -> archives post-team summary (not prior turn), logs milestones, and leaves running', async () => {
    const sessionId = 'session-lead-staggered';
    const earlierTimestamp = Date.now() - 60_000;
    storedMessages.push({
      id: 'earlier-turn-assistant',
      role: 'assistant',
      content: '这是上一轮不相关的旧回复',
      timestamp: earlierTimestamp,
    });

    const member1 = createDeferred<{ success: boolean; output: string; toolsUsed: string[]; iterations: number; duration: number }>();
    const member2 = createDeferred<{ success: boolean; output: string; toolsUsed: string[]; iterations: number; duration: number }>();
    mocks.executeSubagent.mockImplementation((request: string | { prompt?: string }) => {
      const prompt = typeof request === 'string' ? request : (request?.prompt ?? '');
      if (prompt.includes('调研')) return member1.promise;
      return member2.promise;
    });

    let capturedRunId: string | undefined;
    mocks.sendMessage.mockImplementation(async () => {
      sessionStatus = 'running';
      getSessionStateManager().updateStatus(sessionId, 'running');
      const leadParent = await getApplicationRunRegistry().startDurable({
        sessionId,
        runId: `lead_turn_${Date.now()}`,
        workspace: '/repo',
        cwd: '/repo',
      });
      capturedRunId = leadParent.context.runId;

      // Lead emits a tool-call message invoking spawn_agent before members complete.
      storedMessages.push({
        id: 'lead-spawn-call-msg',
        role: 'assistant',
        content: '正在分派两位专家。',
        timestamp: Date.now(),
        toolCalls: [{ id: 'tc-team-1', name: 'spawn_agent', arguments: { parallel: true } }],
      });

      const teamPromise = executeSpawnAgent(
        {
          parallel: true,
          agents: [
            { role: '溯真', task: '调研 通勤者雨伞提醒' },
            { role: '青禾', task: '设计 通勤者雨伞提醒' },
          ],
        },
        {
          runId: capturedRunId,
          sessionId,
          workspace: '/repo',
          cwd: '/repo',
          modelConfig: { provider: 'test', model: 'test-model' },
          resolver: getToolResolver(),
          permission: { request: async () => true },
          events: { emit: () => undefined },
          abortSignal: new AbortController().signal,
          currentToolCallId: 'tc-team-1',
        },
      );

      // Staggered completion: member 1 then member 2.
      member1.resolve({
        success: true,
        output: '点子 A：出门前天气预警推送。',
        toolsUsed: [],
        iterations: 1,
        duration: 25,
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      member2.resolve({
        success: true,
        output: '点子 B：雨伞挂钩离线感知提醒。',
        toolsUsed: [],
        iterations: 1,
        duration: 50,
      });

      const teamResult = await teamPromise;
      expect(teamResult.success).toBe(true);
      const completedAt = Date.now();
      mocks.listRuns.mockReturnValue([{
        sessionId,
        startedAt: completedAt - 50,
        endedAt: completedAt,
        completedCount: 2,
      }]);

      // Lead wakes with teamResult and writes the post-team final synthesis message.
      storedMessages.push({
        id: 'lead-post-team-summary',
        role: 'assistant',
        content: '汇总：结合溯真与青禾的方案，推荐「出门前降雨提醒 + 门厅挂钩提示」。',
        timestamp: completedAt + 5,
      });

      await getApplicationRunRegistry().terminalDurable(capturedRunId, {
        now: Date.now(),
        status: 'completed',
        event: { type: 'run_completed', payload: {}, recordedAt: Date.now() },
      }, leadParent);
    });

    await expect(launchTeamRecipe({
      sessionId,
      recipeId: 'product-spec',
      topic: '通勤者雨伞提醒',
    })).resolves.toEqual({ ok: true, sessionId });

    await eventually(() => {
      expect(mocks.archiveText).toHaveBeenCalledWith({
        projectId: 'project-1',
        title: '产品规格·通勤者雨伞提醒',
        text: '汇总：结合溯真与青禾的方案，推荐「出门前降雨提醒 + 门厅挂钩提示」。',
        tags: ['定稿'],
        sourceSessionId: sessionId,
      });
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(sessionStatus).toBe('completed');
    });

    expect(mocks.logRecords).toContainEqual(expect.objectContaining({
      scope: 'SpawnAgent',
      data: expect.objectContaining({
        milestone: 'parallel_team_completed_returned',
        sessionId,
        totalMembers: 2,
        completedMembers: 2,
      }),
    }));
    expect(mocks.logRecords).toContainEqual(expect.objectContaining({
      scope: 'TeamRecipeLaunch',
      data: expect.objectContaining({
        milestone: 'lead_summary_settled',
        sessionId,
        recipeId: 'product-spec',
      }),
    }));
  });

  it('lead empty-summary path: ignores earlier turn assistant message, posts plain-language fallback, logs milestone, and leaves running', async () => {
    const sessionId = 'session-lead-empty-summary';
    storedMessages.push({
      id: 'prior-turn-reply',
      role: 'assistant',
      content: '上一轮的旧结论，绝不能误判成本次团队汇总',
      timestamp: Date.now() - 120_000,
    });

    mocks.sendMessage.mockImplementation(async () => {
      sessionStatus = 'running';
      getSessionStateManager().updateStatus(sessionId, 'running');
      const now = Date.now();
      storedMessages.push({
        id: 'lead-pre-team-spawn',
        role: 'assistant',
        content: '正在启动团队成员。',
        timestamp: now,
        toolCalls: [{ id: 'tc-2', name: 'spawn_agent', arguments: { parallel: true } }],
      });
      mocks.listRuns.mockReturnValue([{
        sessionId,
        startedAt: now,
        endedAt: now + 50,
        completedCount: 2,
      }]);
      // Lead finishes turn without writing any assistant message after team completion.
    });

    await launchTeamRecipe({
      sessionId,
      recipeId: 'product-spec',
      topic: '通勤者雨伞提醒',
    });

    await eventually(() => {
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(sessionStatus).toBe('completed');
      expect(mocks.logRecords).toContainEqual(expect.objectContaining({
        scope: 'TeamRecipeLaunch',
        data: expect.objectContaining({
          milestone: 'lead_empty_summary_fallback',
          sessionId,
          recipeId: 'product-spec',
        }),
      }));
    });

    expect(mocks.archiveText).not.toHaveBeenCalled();
    const lastMessage = storedMessages[storedMessages.length - 1];
    expect(lastMessage.role).toBe('assistant');
    expect(lastMessage.content).toContain('团队成员已完成');
    expect(lastMessage.content).not.toContain('spawn_agent');

    expect(pushedEvents).toContainEqual({
      channel: IPC_CHANNELS.SESSION_UPDATED,
      data: expect.objectContaining({
        sessionId,
        updates: expect.objectContaining({ status: 'completed' }),
      }),
    });
  });

  it('lead degradation fallback: lead_turn_error falls back to deterministic, finishes two staggered members, posts summary, and leaves running', async () => {
    const sessionId = 'session-lead-degraded';
    mocks.sendMessage.mockRejectedValue(new Error('lead stream error'));

    const member1 = createDeferred<{ success: boolean; output: string; toolsUsed: string[]; iterations: number; duration: number }>();
    const member2 = createDeferred<{ success: boolean; output: string; toolsUsed: string[]; iterations: number; duration: number }>();
    mocks.executeSubagent.mockImplementation((request: string | { prompt?: string }) => {
      const prompt = typeof request === 'string' ? request : (request?.prompt ?? '');
      if (prompt.includes('调研')) return member1.promise;
      return member2.promise;
    });

    await launchTeamRecipe({
      sessionId,
      recipeId: 'product-spec',
      topic: '通勤者雨伞提醒',
    });

    await eventually(() => {
      expect(mocks.logRecords).toContainEqual(expect.objectContaining({
        scope: 'TeamRecipeLaunch',
        data: expect.objectContaining({
          milestone: 'lead_degraded_to_deterministic',
          reason: 'lead_turn_error',
          sessionId,
        }),
      }));
      expect(getSessionStateManager().get(sessionId)?.status).toBe('running');
    });

    member1.resolve({
      success: true,
      output: '方案一：地铁口天气卡片。',
      toolsUsed: [],
      iterations: 1,
      duration: 20,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    member2.resolve({
      success: true,
      output: '方案二：语音播报带伞提醒。',
      toolsUsed: [],
      iterations: 1,
      duration: 45,
    });

    await eventually(() => {
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(sessionStatus).toBe('completed');
      expect(mocks.logRecords).toContainEqual(expect.objectContaining({
        scope: 'TeamRecipeLaunch',
        data: expect.objectContaining({
          milestone: 'deterministic_parent_settled',
          sessionId,
          durableStatus: 'completed',
          sessionStatus: 'completed',
        }),
      }));
    });

    const assistantMessages = storedMessages.filter((m) => m.role === 'assistant');
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0].content).toContain('方案一：地铁口天气卡片');
    expect(assistantMessages[0].content).toContain('方案二：语音播报带伞提醒');
  });

  it('deterministic failure: when all members fail with no output, posts plain-language reason without raw stacks and settles to error/idle', async () => {
    const sessionId = 'session-det-failed';
    mocks.getLocale.mockReturnValue('en');
    mocks.executeSubagent.mockResolvedValue({
      success: false,
      output: '',
      error: 'spawn_agent crashed\n    at internal (/tmp/secret.ts:1:1)',
      toolsUsed: [],
      iterations: 0,
      duration: 5,
    });

    const launched = await launchTeamRecipe({
      sessionId,
      recipeId: 'leadless-spec',
      topic: 'Commuter umbrella reminder',
    });

    expect(launched.ok).toBe(true);
    await eventually(async () => {
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(sessionStatus).toBe('error');
      expect((await repository.get(launched.runId!))?.status).toBe('failed');
    });

    const assistantMessages = storedMessages.filter((m) => m.role === 'assistant');
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0].content).not.toMatch(/spawn_agent|\/tmp\/secret\.ts|at internal/);
    expect(assistantMessages[0].content).toMatch(/could not complete|could not finish/i);

    expect(pushedEvents).toContainEqual({
      channel: IPC_CHANNELS.SESSION_UPDATED,
      data: expect.objectContaining({
        sessionId,
        updates: expect.objectContaining({ status: 'error' }),
      }),
    });
    expect(mocks.logRecords).toContainEqual(expect.objectContaining({
      scope: 'TeamRecipeLaunch',
      data: expect.objectContaining({
        milestone: 'deterministic_parent_settled',
        sessionId,
        durableStatus: 'failed',
        sessionStatus: 'error',
      }),
    }));
  });
});
