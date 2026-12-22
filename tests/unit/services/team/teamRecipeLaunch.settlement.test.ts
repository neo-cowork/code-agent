import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it.each([
    ['plain recipe', 'leadless-spec', 2, 'TEAM_NOTICE_ARCHIVED'],
    ['lead that wrote nothing', 'product-spec', 0, 'TEAM_NOTICE_UNSAVED'],
  ])('shows an unsaved closing message instead of finishing silently: %s', async (_name, recipeId, memberRuns, code) => {
    const sessionId = `session-unsaved-${recipeId}`;
    const library = mkdtempSync(join(tmpdir(), 'team-library-'));
    mocks.archiveText.mockImplementation((entry: { title: string; text: string }) => {
      const pathOrUri = join(library, `${mocks.archiveText.mock.calls.length}.md`);
      writeFileSync(pathOrUri, entry.text);
      return { pathOrUri };
    });
    mocks.addMessageToSession.mockImplementation(async (_sessionId: string, msg: Message) => {
      if (msg.role === 'assistant') throw new Error('synthetic insert failure');
      storedMessages.push(msg);
    });
    mocks.executeSubagent.mockResolvedValue({ success: true, output: '成员要点', toolsUsed: [], iterations: 1, duration: 1 });
    mocks.sendMessage.mockImplementation(async () => {
      mocks.listRuns.mockReturnValue([{ sessionId, startedAt: Date.now(), endedAt: Date.now(), completedCount: 2 }]);
    });

    await launchTeamRecipe({ sessionId, recipeId, topic: '通勤者雨伞提醒' });

    const agentEvents = () => pushedEvents
      .filter((item) => item.channel === IPC_CHANNELS.AGENT_EVENT)
      .map((item) => item.data as { type: string; data?: unknown });
    await eventually(() => expect(agentEvents().at(-1)?.type).toBe('agent_complete'));
    expect(agentEvents().filter((evt) => evt.type === 'error').map((evt) => evt.data))
      .toEqual([{ code, message: code }]);
    const kept = mocks.archiveText.mock.calls.map(([entry]) => entry as { title: string; text: string })
      .filter((entry) => entry.title.startsWith('未交付 · '));
    expect(kept).toHaveLength(memberRuns ? 1 : 0);
    if (memberRuns) expect(kept[0].text).toContain('成员要点');
    mocks.archiveText.mockReset();
    rmSync(library, { recursive: true, force: true });
    expect(sessionStatus).toBe('error');
    expect(storedMessages.map((msg) => msg.role)).toEqual(['user']);
    expect(mocks.executeSubagent).toHaveBeenCalledTimes(memberRuns);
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

  it('I1: direct leadless startDurable failure does not broadcast an unclosed topic user message that leaves renderer stuck running', async () => {
    const sessionId = 'session-i1-direct-start-failed';
    const registry = getApplicationRunRegistry();
    vi.spyOn(registry, 'startDurable').mockRejectedValueOnce(new Error('durable kernel not ready'));

    const launched = await launchTeamRecipe({
      sessionId,
      recipeId: 'leadless-spec',
      topic: '通勤者雨伞提醒',
    });

    expect(launched).toEqual({ ok: false, error: '组队运行时尚未就绪，请稍后重试' });

    const agentEvents = pushedEvents
      .filter((item) => item.channel === IPC_CHANNELS.AGENT_EVENT)
      .map((item) => item.data as { type?: string; data?: { role?: string } });
    const broadcastUserTopic = agentEvents.some(
      (evt) => evt?.type === 'message' && evt?.data?.role === 'user',
    );
    expect(broadcastUserTopic).toBe(false);
    expect(storedMessages).toHaveLength(0);
  });

  it('I1: lead degradation after topic broadcast settles error/idle + agent_complete when fallback startDurable fails', async () => {
    const sessionId = 'session-i1-degrade-start-failed';
    mocks.sendMessage.mockRejectedValue(new Error('lead stream error'));
    const registry = getApplicationRunRegistry();
    vi.spyOn(registry, 'startDurable').mockRejectedValue(new Error('durable kernel not ready'));

    await expect(launchTeamRecipe({
      sessionId,
      recipeId: 'product-spec',
      topic: '通勤者雨伞提醒',
    })).resolves.toEqual({ ok: true, sessionId });

    await eventually(() => {
      expect(sessionStatus).toBe('error');
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(pushedEvents).toContainEqual({
        channel: IPC_CHANNELS.SESSION_UPDATED,
        data: expect.objectContaining({
          sessionId,
          updates: expect.objectContaining({ status: 'error' }),
        }),
      });
      const agentEvents = pushedEvents
        .filter((item) => item.channel === IPC_CHANNELS.AGENT_EVENT)
        .map((item) => item.data as { type?: string });
      expect(agentEvents.some((evt) => evt?.type === 'agent_complete')).toBe(true);
    });

    const assistantMessages = storedMessages.filter((m) => m.role === 'assistant');
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0].content).not.toMatch(/spawn_agent|Error:/);
    expect(mocks.logRecords).toContainEqual(expect.objectContaining({
      scope: 'TeamRecipeLaunch',
      data: expect.objectContaining({
        milestone: 'deterministic_fallback_start_failed',
        reason: 'lead_turn_error',
        sessionId,
      }),
    }));
  });

  it('I2: deterministic settlement waits for terminalDurable before agent_complete and never clobbers a newer active turn', async () => {
    const sessionId = 'session-i2-det-new-turn';
    mocks.executeSubagent.mockResolvedValue({
      success: true,
      output: '专家建议：出门前提醒带伞。',
      toolsUsed: [],
      iterations: 1,
      duration: 20,
    });

    const registry = getApplicationRunRegistry();
    const originalTerminalDurable = registry.terminalDurable.bind(registry);
    let agentCompleteBeforeTerminal = false;
    let assistantMessageBeforeTerminal = false;
    let terminalStatusPersistedBeforeTerminal = false;
    let nextTurnRunId: string | undefined;

    vi.spyOn(registry, 'terminalDurable').mockImplementation(async (runId, input, expected) => {
      const eventsBefore = pushedEvents
        .filter((item) => item.channel === IPC_CHANNELS.AGENT_EVENT)
        .map((item) => item.data as { type?: string; data?: { role?: string } });
      agentCompleteBeforeTerminal = eventsBefore.some((evt) => evt?.type === 'agent_complete');
      assistantMessageBeforeTerminal = eventsBefore.some(
        (evt) => evt?.type === 'message' && evt?.data?.role === 'assistant',
      );
      terminalStatusPersistedBeforeTerminal = mocks.updateSession.mock.calls.some(
        ([sid, updates]) => sid === sessionId && (updates?.status === 'completed' || updates?.status === 'error'),
      );

      const envelope = await originalTerminalDurable(runId, input, expected);

      // Simulate the user starting Turn #2 right after parentRunId is unregistered.
      const nextHandle = await registry.startDurable({
        sessionId,
        runId: `next_turn_${Date.now()}`,
        workspace: '/repo',
        cwd: '/repo',
      });
      nextTurnRunId = nextHandle.context.runId;
      sessionStatus = 'running';
      getSessionStateManager().updateStatus(sessionId, 'running');
      pushedEvents.length = 0;

      return envelope;
    });

    const launched = await launchTeamRecipe({
      sessionId,
      recipeId: 'leadless-spec',
      topic: '通勤者雨伞提醒',
    });
    expect(launched.ok).toBe(true);

    await eventually(() => {
      expect(mocks.logRecords).toContainEqual(expect.objectContaining({
        scope: 'TeamRecipeLaunch',
        data: expect.objectContaining({
          milestone: 'deterministic_parent_settled',
          sessionId,
        }),
      }));
    });

    expect(agentCompleteBeforeTerminal).toBe(false);
    expect(assistantMessageBeforeTerminal).toBe(false);
    expect(terminalStatusPersistedBeforeTerminal).toBe(false);
    expect(nextTurnRunId).toBeDefined();
    expect(getSessionStateManager().get(sessionId)?.status).toBe('running');
    expect(sessionStatus).toBe('running');
    expect(pushedEvents.some((item) => item.channel === IPC_CHANNELS.SESSION_UPDATED)).toBe(false);
    expect(pushedEvents.some(
      (item) => item.channel === IPC_CHANNELS.AGENT_EVENT
        && (item.data as { type?: string })?.type === 'agent_complete',
    )).toBe(false);
  });

  it('I2: unregisters deterministic parent run even if terminalDurable throws so subsequent turns do not hit 409', async () => {
    const sessionId = 'session-i2-terminal-durable-throws';
    mocks.executeSubagent.mockResolvedValue({
      success: true,
      output: '专家建议：带伞提醒。',
      toolsUsed: [],
      iterations: 1,
      duration: 15,
    });

    const registry = getApplicationRunRegistry();
    vi.spyOn(registry, 'terminalDurable').mockRejectedValueOnce(new Error('durable terminal write failed'));

    const launched = await launchTeamRecipe({
      sessionId,
      recipeId: 'leadless-spec',
      topic: '通勤者雨伞提醒',
    });
    expect(launched.ok).toBe(true);

    await eventually(() => {
      expect(getSessionStateManager().get(sessionId)?.status).toBe('idle');
      expect(sessionStatus).toBe('completed');
    });

    expect(registry.hasSession(sessionId)).toBe(false);
    // Clean up durable DB row or verify in-memory registry slot is free for a fresh run.
    expect(registry.getBySessionId(sessionId)).toBeUndefined();
  });

  it('I2: restores DB session status to running if a newer turn takes over while persistSessionStatus is awaiting', async () => {
    const registry = getApplicationRunRegistry();
    const sessionId = 'session-i2-persist-race';

    mocks.sendMessage.mockImplementationOnce(async () => {
      const now = Date.now();
      sessionStatus = 'running';
      getSessionStateManager().updateStatus(sessionId, 'running');
      mocks.listRuns.mockReturnValue([{
        sessionId,
        startedAt: now,
        endedAt: now + 30,
        completedCount: 2,
      }]);
      storedMessages.push({
        id: 'lead-summary-before-db-race',
        role: 'assistant',
        content: '汇总：采用天气联动提醒。',
        timestamp: now + 40,
      });
    });

    let racedNewTurn = false;
    mocks.updateSession.mockImplementation(async (sid: string, updates: { status?: SessionStatus }) => {
      if (sid === sessionId && updates.status === 'completed' && !racedNewTurn) {
        racedNewTurn = true;
        // Simulate a newer turn claiming the session and setting DB running while this
        // late terminal updateSession write is in flight, then this write overwrites it.
        await registry.startDurable({
          sessionId,
          runId: 'next_turn_during_persist',
          workspace: '/repo',
          cwd: '/repo',
        });
        getSessionStateManager().updateStatus(sessionId, 'running');
        pushedEvents.length = 0;
        sessionStatus = 'completed';
        return;
      }
      if (updates.status) sessionStatus = updates.status;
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
          milestone: 'lead_summary_settled',
          sessionId,
        }),
      }));
    });

    expect(racedNewTurn).toBe(true);
    expect(sessionStatus).toBe('running');
    expect(getSessionStateManager().get(sessionId)?.status).toBe('running');
    expect(pushedEvents.some((item) => item.channel === IPC_CHANNELS.SESSION_UPDATED)).toBe(false);
  });

  it('I2: lead empty-summary and lead success settlement do not clobber a newer turn started after orchestrator.sendMessage resolves', async () => {
    const registry = getApplicationRunRegistry();

    // Case A: empty-summary path with a newer active turn started before getSession finishes.
    const emptySessionId = 'session-i2-lead-empty-new-turn';
    mocks.sendMessage.mockImplementationOnce(async () => {
      const now = Date.now();
      mocks.listRuns.mockReturnValue([{
        sessionId: emptySessionId,
        startedAt: now,
        endedAt: now + 30,
        completedCount: 2,
      }]);
    });
    const baseGetSession = mocks.getSession.getMockImplementation()!;
    let getSessionCallsEmpty = 0;
    mocks.getSession.mockImplementation(async (sid: string) => {
      const result = await baseGetSession(sid);
      if (sid === emptySessionId) {
        getSessionCallsEmpty += 1;
        if (getSessionCallsEmpty === 2) {
          await registry.startDurable({
            sessionId: emptySessionId,
            runId: 'next_turn_empty_case',
            workspace: '/repo',
            cwd: '/repo',
          });
          sessionStatus = 'running';
          getSessionStateManager().updateStatus(emptySessionId, 'running');
          pushedEvents.length = 0;
          return { ...result, status: 'running' };
        }
      }
      return result;
    });

    await launchTeamRecipe({
      sessionId: emptySessionId,
      recipeId: 'product-spec',
      topic: '通勤者雨伞提醒',
    });

    await eventually(() => {
      expect(mocks.logRecords).toContainEqual(expect.objectContaining({
        scope: 'TeamRecipeLaunch',
        data: expect.objectContaining({
          milestone: 'lead_empty_summary_fallback',
          sessionId: emptySessionId,
        }),
      }));
    });

    expect(getSessionStateManager().get(emptySessionId)?.status).toBe('running');
    expect(sessionStatus).toBe('running');
    expect(pushedEvents.some((item) => item.channel === IPC_CHANNELS.SESSION_UPDATED)).toBe(false);
    expect(pushedEvents.some(
      (item) => item.channel === IPC_CHANNELS.AGENT_EVENT
        && (item.data as { type?: string })?.type === 'agent_complete',
    )).toBe(false);

    // Case B: lead success path with a newer active turn whose running status appears in getSession snapshot.
    const successSessionId = 'session-i2-lead-success-new-turn';
    storedMessages = [];
    sessionStatus = 'idle';
    pushedEvents.length = 0;
    mocks.sendMessage.mockImplementationOnce(async () => {
      const now = Date.now();
      mocks.listRuns.mockReturnValue([{
        sessionId: successSessionId,
        startedAt: now,
        endedAt: now + 30,
        completedCount: 2,
      }]);
      storedMessages.push({
        id: 'lead-summary-before-next-turn',
        role: 'assistant',
        content: '汇总：采用门厅感应提醒方案。',
        timestamp: now + 40,
      });
    });

    let getSessionCallsSuccess = 0;
    mocks.getSession.mockImplementation(async (sid: string) => {
      const result = await baseGetSession(sid);
      if (sid === successSessionId) {
        getSessionCallsSuccess += 1;
        if (getSessionCallsSuccess === 2) {
          await registry.startDurable({
            sessionId: successSessionId,
            runId: 'next_turn_success_case',
            workspace: '/repo',
            cwd: '/repo',
          });
          sessionStatus = 'running';
          getSessionStateManager().updateStatus(successSessionId, 'running');
          pushedEvents.length = 0;
          return { ...result, status: 'running' };
        }
      }
      return result;
    });

    await launchTeamRecipe({
      sessionId: successSessionId,
      recipeId: 'product-spec',
      topic: '通勤者雨伞提醒',
    });

    await eventually(() => {
      expect(mocks.logRecords).toContainEqual(expect.objectContaining({
        scope: 'TeamRecipeLaunch',
        data: expect.objectContaining({
          milestone: 'lead_summary_settled',
          sessionId: successSessionId,
        }),
      }));
      expect(mocks.archiveText).toHaveBeenCalledWith(expect.objectContaining({
        sourceSessionId: successSessionId,
        text: '汇总：采用门厅感应提醒方案。',
      }));
    });

    expect(getSessionStateManager().get(successSessionId)?.status).toBe('running');
    expect(sessionStatus).toBe('running');
    expect(pushedEvents.some((item) => item.channel === IPC_CHANNELS.SESSION_UPDATED)).toBe(false);
  });
});
