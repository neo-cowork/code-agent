 
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const compactMocks = vi.hoisted(() => {
  const state = {
    currentSessionId: 'session-1',
    persistedMessages: [] as any[],
    cachedSession: null as { id: string; messages: any[] } | null,
  };
  const handlers = new Map<string, (event: unknown, ...args: any[]) => Promise<unknown>>();
  const sessionManager = {
    getCurrentSessionId: vi.fn(() => state.currentSessionId),
    getMessages: vi.fn(async () => state.persistedMessages),
    getSession: vi.fn(async (sessionId: string, messageLimit: number) => {
      if (state.cachedSession?.id === sessionId) {
        return state.cachedSession;
      }
      const messages = messageLimit > 0 ? state.persistedMessages : [];
      database.getRecentMessages(sessionId, messageLimit);
      state.cachedSession = { id: sessionId, messages };
      return state.cachedSession;
    }),
    replaceMessages: vi.fn(async (_sessionId: string, messages: any[]) => {
      state.persistedMessages = messages;
    }),
  };
  const database = {
    getDb: vi.fn(() => null),
    getSession: vi.fn(() => null),
    getMessages: vi.fn(() => state.persistedMessages),
    getRecentMessages: vi.fn((_sessionId: string, _messageLimit: number) => state.persistedMessages),
    saveSessionRuntimeState: vi.fn(),
    getSessionRuntimeState: vi.fn((_sessionId: string): { lastProviderUsageJson: string | null } | null => null),
  };
  const configService = {
    settings: {
      contextCompression: {
        enabled: true,
        warningThreshold: 0.75,
        criticalThreshold: 0.85,
        preserveRecentCount: 10,
        triggerTokens: 100000,
        compactProvider: 'moonshot',
        compactModel: 'kimi-k2.5',
        auditEnabled: true,
      },
      models: {
        providers: {
          moonshot: { enabled: true },
        },
      },
    },
    getSettings: vi.fn(() => configService.settings),
    updateSettings: vi.fn(async (updates: any) => {
      configService.settings = {
        ...configService.settings,
        ...updates,
      };
    }),
    getApiKey: vi.fn(() => 'test-key'),
  };
  return {
    state,
    handlers,
    ipcHost: {
      handle: vi.fn((channel: string, handler: (event: unknown, ...args: any[]) => Promise<unknown>) => {
        handlers.set(channel, handler);
      }),
    },
    sessionManager,
    database,
    configService,
    compactModelSummarize: vi.fn(async () => '压缩摘要'),
    compactModelSummarizeWithMetadata: vi.fn(async (_prompt: string, _maxTokens: number, _options?: { useMainModel?: boolean; instructions?: string }) => ({
      summary: '压缩摘要',
      metadata: {
        provider: 'moonshot',
        model: 'kimi-k2.5',
        useMainModel: false,
      },
    })),
    resetCompactModel: vi.fn(),
    getCompactModelInfo: vi.fn(() => ({ provider: 'moonshot', model: 'kimi-k2.5' })),
  };
});

vi.mock('../../../src/host/platform', () => ({
  ipcHost: compactMocks.ipcHost,
  AppWindow: class MockBrowserWindow {},
  app: {
    getPath: vi.fn((_name: string) => '/tmp/test-userdata'),
    getVersion: vi.fn(() => '0.0.0-test'),
    getName: vi.fn(() => 'code-agent-test'),
    getAppPath: vi.fn(() => '/tmp/test-app'),
    getLocale: vi.fn(() => 'en-US'),
    isReady: vi.fn(() => true),
    isPackaged: false,
    commandLine: { appendSwitch: vi.fn() },
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn(),
    emit: vi.fn(() => false),
    quit: vi.fn(),
    exit: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    setAppUserModelId: vi.fn(),
    setAsDefaultProtocolClient: vi.fn(() => false),
    setPath: vi.fn(),
    whenReady: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => compactMocks.sessionManager,
  getConfigService: () => compactMocks.configService,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => compactMocks.database,
}));

vi.mock('../../../src/host/context/compactModel', () => ({
  compactModelSummarize: compactMocks.compactModelSummarize,
  compactModelSummarizeWithMetadata: compactMocks.compactModelSummarizeWithMetadata,
  resetCompactModel: compactMocks.resetCompactModel,
  getCompactModelInfo: compactMocks.getCompactModelInfo,
}));

import { registerContextHealthHandlers, resolveContextHealthForSession } from '../../../src/host/ipc/contextHealth.ipc';
import { getContextHealthService } from '../../../src/host/context/contextHealthService';
import { getAutoCompressor, initAutoCompressor } from '../../../src/host/context/autoCompressor';
import { getSessionStateManager } from '../../../src/host/session/sessionStateManager';
import { initTaskManager } from '../../../src/host/task/TaskManager';
import { DEFAULT_MODEL, getContextWindow } from '../../../src/shared/constants';
import type { AgentApplicationService } from '../../../src/shared/contract/appService';
import type { CompactResult } from '../../../src/shared/contract/contextHealth';
import { GoalNoticeJournal } from '../../../src/host/agent/runtime/goalNoticeJournal';
import { createHostReason, HostReasonCode, parseGoalNoticeMessageId, type AgentEvent, type Message } from '../../../src/shared/contract';

async function unsupportedAppServiceOperation(): Promise<never> {
  throw new Error('not implemented');
}

/** 用生产写入器 GoalNoticeJournal 产出一个目标的开始卡与回执（id 跟着开启话走），不手拼落库行。 */
async function goalCardRows(openingId: string, outcome: 'met' | 'aborted'): Promise<[Message, Message]> {
  const goal = '把项目周报.md 整理成三条要点，写进 weekly-summary.md';
  const written: Message[] = [];
  const journal = new GoalNoticeJournal({
    goal,
    visible: true,
    resumed: false,
    resumedElapsedMs: undefined,
    messages: [{ id: openingId, role: 'user', content: goal, timestamp: 0 }],
    persist: async (message) => { written.push(message); },
    emit: () => {},
  });
  await journal.open(goal);
  journal.observe({
    type: 'goal_gate',
    data: {
      gate: 1,
      pass: true,
      verificationCard: {
        status: 'not_run',
        summary: 'No verification command was executed.',
        counts: { passed: 0, failed: 0, notRun: 1, total: 1 },
        requiredStatus: 'not_run',
        commands: [],
        evidenceRefIds: ['evidence_568c5052'],
        skippedChecks: [],
      },
    },
  } satisfies AgentEvent);
  journal.observe((outcome === 'met'
    ? { type: 'goal_complete', data: { status: 'met', turns: 2, tokensUsed: 30 } }
    : {
        type: 'goal_complete',
        data: {
          status: 'aborted',
          turns: 2,
          tokensUsed: 30,
          reason: createHostReason(HostReasonCode.GoalAbortTurnLimit, '轮次用尽，目标未达成'),
        },
      }) satisfies AgentEvent);
  await journal.settle();
  expect(written.map((message) => message.id)).toEqual([`goal-start:${openingId}`, `goal-end:${openingId}`]);
  return written as [Message, Message];
}

function makeAppService(sessionId: string, messages: Message[], modelOverride?: string): AgentApplicationService {
  return {
    getMessages: async () => messages,
    sessionExists: async () => false,
    getSessionTasks: async () => [],
    getSerializedCompressionState: () => null,
    getCurrentSessionId: () => sessionId,
    sendMessage: async () => {},
    cancel: async () => {},
    handlePermissionResponse: () => 'delivered' as const,
    interruptAndContinue: async () => ({ outcome: 'steered' }),
    getWorkingDirectory: () => undefined,
    setWorkingDirectory: () => {},
    createSession: async () => { throw new Error('not implemented'); },
    closeSession: async () => { throw new Error('not implemented'); },
    loadSession: async () => { throw new Error('not implemented'); },
    deleteSession: async () => {},
    listSessions: async () => [],
    resolveExpertHome: async () => ({ kind: 'home' as const, sessionId: 'home' }),
    expertHomeLinks: async () => ({ homes: [], sides: [] }),
    expertRosterActivity: async () => ({}),
    findExpertThreadSession: async () => ({ sessionId: null }),
    updateSession: async () => {},
    archiveSession: async () => null,
    unarchiveSession: async () => null,
    forkSession: unsupportedAppServiceOperation,
    getForkLineage: unsupportedAppServiceOperation,
    listForkChildren: unsupportedAppServiceOperation,
    exportSessionFork: unsupportedAppServiceOperation,
    importSessionFork: unsupportedAppServiceOperation,
    enqueueSessionForkSync: unsupportedAppServiceOperation,
    ingestSessionForkSync: unsupportedAppServiceOperation,
    importReadySessionForkSync: unsupportedAppServiceOperation,
    searchSessionForkExports: unsupportedAppServiceOperation,
    readSessionForkTree: unsupportedAppServiceOperation,
    readSessionForkNeighborhood: unsupportedAppServiceOperation,
    replayConversationBranch: unsupportedAppServiceOperation,
    compareConversationBranches: unsupportedAppServiceOperation,
    traceConversationProvenance: unsupportedAppServiceOperation,
    auditConversationLineage: unsupportedAppServiceOperation,
    quarantineConversationLineage: unsupportedAppServiceOperation,
    repairConversationLineage: unsupportedAppServiceOperation,
    recordConversationEvaluationAttribution: unsupportedAppServiceOperation,
    listConversationEvaluationAttributions: unsupportedAppServiceOperation,
    rewindConversation: unsupportedAppServiceOperation,
    restoreConversationRewind: unsupportedAppServiceOperation,
    listLostFiles: unsupportedAppServiceOperation,
    restoreLostFiles: unsupportedAppServiceOperation,
    restoreWorkspaceFilesAtCheckpoint: unsupportedAppServiceOperation,
    turnCheckout: unsupportedAppServiceOperation,
    turnRedo: unsupportedAppServiceOperation,
    loadOlderMessages: async () => ({ messages: [], hasMore: false }),
    exportSession: async () => null,
    exportSessionMarkdown: async () => ({ markdown: '', suggestedFileName: 'session.md' }),
    importSession: async () => sessionId,
    setCurrentSessionId: () => {},
    getMemoryContext: async () => null,
    switchModel: async () => ({ persisted: true }),
    getModelOverride: () => modelOverride ? {
      provider: 'openai',
      model: modelOverride,
    } : undefined,
    clearModelOverride: async () => ({ persisted: true }),
    setDelegateMode: () => {},
    isDelegateMode: () => false,
    pause: () => {},
    resume: () => {},
    rewindToPrompt: async () => { throw new Error('not implemented'); },
    exportSessionDiagnostics: async () => { throw new Error('not implemented'); },
  };
}

describe('resolveContextHealthForSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getContextHealthService().clear();
    getSessionStateManager().clear();
    compactMocks.handlers.clear();
    initAutoCompressor({ preserveRecentCount: 10 });
    compactMocks.state.currentSessionId = 'session-1';
    compactMocks.state.persistedMessages = [];
    compactMocks.state.cachedSession = null;
    compactMocks.configService.settings.contextCompression = {
      enabled: true,
      warningThreshold: 0.75,
      criticalThreshold: 0.85,
      preserveRecentCount: 10,
      triggerTokens: 100000,
      compactProvider: 'moonshot',
      compactModel: 'kimi-k2.5',
      auditEnabled: true,
    };
    compactMocks.configService.getSettings.mockClear();
    compactMocks.configService.updateSettings.mockClear();
    compactMocks.configService.getApiKey.mockClear();
    compactMocks.resetCompactModel.mockClear();
    compactMocks.getCompactModelInfo.mockClear();
    compactMocks.compactModelSummarize.mockResolvedValue('压缩摘要');
    compactMocks.compactModelSummarizeWithMetadata.mockResolvedValue({
      summary: '压缩摘要',
      metadata: {
        provider: 'moonshot',
        model: 'kimi-k2.5',
        useMainModel: false,
      },
    });
  });

  it('derives context health from persisted messages when runtime health is empty', async () => {
    const sessionId = 'session-with-history';
    const messages: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: '帮我检查这个历史会话的上下文统计。'.repeat(80),
        timestamp: 1,
      },
      {
        id: 'm2',
        role: 'assistant',
        content: '这是已经存在的历史回复，切换会话时也应该计入上下文。'.repeat(80),
        timestamp: 2,
      },
    ];

    const health = await resolveContextHealthForSession(
      { getAppService: () => makeAppService(sessionId, messages, DEFAULT_MODEL) },
      sessionId,
    );

    expect(health.currentTokens).toBeGreaterThan(0);
    expect(health.breakdown.messages).toBeGreaterThan(0);
    expect(health.maxTokens).toBe(getContextWindow(DEFAULT_MODEL));
    expect(getContextHealthService().get(sessionId).currentTokens).toBe(health.currentTokens);
    expect(getSessionStateManager().getSummary(sessionId)?.contextHealth?.currentTokens).toBe(health.currentTokens);
  });

  describe('persisted provider usage goes stale once history moves past it', () => {
    const sessionId = 'session-stale-provider-usage';
    const bigMessages: Message[] = [{
      id: 'big',
      role: 'user',
      content: '这是一段很长的历史，用来让本地估算明显大于旧的实报值。'.repeat(6000),
      timestamp: 1,
    }];
    const toContext = (messages: Message[]) => messages.map((m) => ({ role: m.role, content: m.content }));

    function useStatefulRuntimeStateStore(initial: string | null): void {
      let stored: string | null = initial;
      compactMocks.database.saveSessionRuntimeState.mockImplementation(
        (_id: string, state: { lastProviderUsageJson?: string | null }) => {
          if (state.lastProviderUsageJson !== undefined) stored = state.lastProviderUsageJson;
        },
      );
      compactMocks.database.getSessionRuntimeState.mockImplementation(() => ({ lastProviderUsageJson: stored }));
    }

    afterEach(() => {
      compactMocks.database.saveSessionRuntimeState.mockReset();
      compactMocks.database.getSessionRuntimeState.mockReset();
      compactMocks.database.getSessionRuntimeState.mockReturnValue(null);
    });

    for (const [name, usage] of [
      ['estimated turn without provider usage', undefined],
      ['interrupted turn that reported zero usage', { inputTokens: 0 }],
    ] as const) {
      it(`after ${name}, a reload estimates the current history instead of reading the old 30000`, async () => {
        useStatefulRuntimeStateStore(null);
        const service = getContextHealthService();
        service.update(sessionId, toContext(bigMessages).slice(0, 1).map((m) => ({ ...m, content: 'hi' })), '', DEFAULT_MODEL, undefined, undefined, undefined, { inputTokens: 30000 });
        expect(compactMocks.database.getSessionRuntimeState(sessionId)?.lastProviderUsageJson).toContain('30000');

        const estimated = service.update(sessionId, toContext(bigMessages), '', DEFAULT_MODEL, undefined, undefined, undefined, usage);
        expect(estimated.tokenSource).toBe('estimated');
        expect(estimated.currentTokens).toBeGreaterThan(60000);

        service.clear();
        const reloaded = await resolveContextHealthForSession(
          { getAppService: () => makeAppService(sessionId, bigMessages, DEFAULT_MODEL) },
          sessionId,
        );
        expect(reloaded.tokenSource).toBe('estimated');
        expect(reloaded.currentTokens).not.toBe(30000);
        expect(reloaded.currentTokens).toBeGreaterThan(60000);
      });
    }

    it('still reloads a fresh provider report as tokenSource=provider', async () => {
      useStatefulRuntimeStateStore(null);
      const service = getContextHealthService();
      service.update(sessionId, toContext(bigMessages), '', DEFAULT_MODEL, undefined, undefined, undefined, { inputTokens: 30000 });
      service.clear();
      const reloaded = await resolveContextHealthForSession(
        { getAppService: () => makeAppService(sessionId, bigMessages, DEFAULT_MODEL) },
        sessionId,
      );
      expect(reloaded.tokenSource).toBe('provider');
      expect(reloaded.currentTokens).toBe(30000);
    });
  });

  it('reuses the hydrated session cache without reading messages from DB again', async () => {
    const sessionId = 'session-health-cache-hit';
    const messages: Message[] = [{
      id: 'cached-message',
      role: 'user',
      content: '已经由 restoreSession 装进缓存的完整历史。'.repeat(80),
      timestamp: 1,
    }];
    compactMocks.state.cachedSession = { id: sessionId, messages };

    const health = await resolveContextHealthForSession(
      { getAppService: () => null },
      sessionId,
    );

    expect(health.breakdown.messages).toBeGreaterThan(0);
    expect(compactMocks.sessionManager.getSession).toHaveBeenCalledWith(
      sessionId,
      Number.MAX_SAFE_INTEGER,
    );
    expect(compactMocks.database.getRecentMessages).not.toHaveBeenCalled();
    expect(compactMocks.database.getMessages).not.toHaveBeenCalled();
  });

  it('falls back through getSession to DB when the session cache is cold', async () => {
    const sessionId = 'session-health-cache-miss';
    compactMocks.state.persistedMessages = [{
      id: 'persisted-message',
      role: 'assistant',
      content: '缓存未命中时仍必须从数据库恢复真实上下文。'.repeat(80),
      timestamp: 1,
    }];

    const health = await resolveContextHealthForSession(
      { getAppService: () => null },
      sessionId,
    );

    expect(health.breakdown.messages).toBeGreaterThan(0);
    expect(compactMocks.database.getRecentMessages).toHaveBeenCalledWith(
      sessionId,
      Number.MAX_SAFE_INTEGER,
    );
    expect(compactMocks.state.cachedSession?.messages).toEqual(compactMocks.state.persistedMessages);
  });

  it('includes assistant tool call arguments when deriving context health', async () => {
    const sessionId = 'session-with-tool-calls';
    const messages: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: '请读取一批文件并整理结果。',
        timestamp: 1,
      },
      {
        id: 'm2',
        role: 'assistant',
        content: '',
        timestamp: 2,
        toolCalls: [
          {
            id: 'call-1',
            name: 'Read',
            arguments: {
              file_path: '/Users/linchen/Downloads/ai/code-agent/src/host/context/contextHealthService.ts',
              note: 'tool call arguments should count toward context usage '.repeat(120),
            },
          },
        ],
      },
    ];

    const health = await resolveContextHealthForSession(
      { getAppService: () => makeAppService(sessionId, messages, DEFAULT_MODEL) },
      sessionId,
    );

    expect(health.breakdown.messages).toBeGreaterThan(1000);
    // commit 2ae3efa2 后 currentTokens 加上了 toolDefinitions（每次推理都发给模型的
    // tool schema 序列化），这里没传 systemPrompt 也没 tool result，所以
    // currentTokens = messages + toolDefinitions。toolDefinitions 来自 ContextHealthService
    // 自动从 tool registry 估算（小红书 session 漏算 ~14k 是修这个 bug 的初衷）。
    expect(health.currentTokens).toBe(
      health.breakdown.messages + (health.breakdown.toolDefinitions ?? 0)
    );
  });

  it('includes the last persisted system prompt when deriving history health', async () => {
    const sessionId = 'session-with-system-prompt';
    const messages: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: '只回复 OK。'.repeat(40),
        timestamp: 1,
      },
    ];
    const systemPrompt = '系统提示词也属于真实上下文，历史会话回看时不能漏掉。'.repeat(120);

    const health = await resolveContextHealthForSession(
      {
        getAppService: () => makeAppService(sessionId, messages, DEFAULT_MODEL),
        getSystemPromptForSession: () => systemPrompt,
      },
      sessionId,
    );

    expect(health.breakdown.systemPrompt).toBeGreaterThan(0);
    // commit 2ae3efa2 后 currentTokens 加上了 toolDefinitions：systemPrompt + messages
    // + toolResults + toolDefinitions。这里 toolResults=0，所以 currentTokens 等于
    // systemPrompt + messages + toolDefinitions。
    expect(health.currentTokens).toBe(
      health.breakdown.systemPrompt + health.breakdown.messages + (health.breakdown.toolDefinitions ?? 0)
    );
  });

  it('uses the session model override when estimating max context window', async () => {
    const sessionId = 'session-with-model';
    const messages: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: '模型窗口也要按当前会话来算。',
        timestamp: 1,
      },
    ];

    const health = await resolveContextHealthForSession(
      { getAppService: () => makeAppService(sessionId, messages, 'gpt-5.5') },
      sessionId,
    );

    expect(health.maxTokens).toBe(getContextWindow('gpt-5.5'));
  });

  it('compacts the current session through IPC and persists a compaction block', async () => {
    const sessionId = 'session-compact-current';
    const messages: Message[] = Array.from({ length: 14 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: index + 1,
    }));
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);
    const setMessages = vi.fn();
    const taskManager = {
      getOrchestrator: vi.fn(() => ({ setMessages })),
    };

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => taskManager as any,
      getSystemPromptForSession: () => '',
    });

    const handler = compactMocks.handlers.get('context:compact-current');
    expect(handler).toBeDefined();

    const result = await handler!({}, sessionId) as CompactResult;

    expect(result.success).toBe(true);
    expect(result.savedTokens).toBeGreaterThan(0);
    expect(compactMocks.sessionManager.replaceMessages).toHaveBeenCalledWith(
      sessionId,
      expect.any(Array),
      expect.any(Number),
    );
    expect(compactMocks.state.persistedMessages.some((message) => message.compaction?.type === 'compaction')).toBe(true);
    expect(compactMocks.database.saveSessionRuntimeState).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ compressionStateJson: expect.any(String) }),
    );
    expect(setMessages).toHaveBeenCalledWith(compactMocks.state.persistedMessages);
    expect(getContextHealthService().get(sessionId).currentTokens).toBeGreaterThan(0);
    expect(getContextHealthService().get(sessionId).currentTokens).toBeLessThan(result.beforeTokens);
    expect(compactMocks.compactModelSummarizeWithMetadata.mock.calls[0][0]).not.toContain('User Focus For This Compaction:');
  });

  // 发行版里注入的 getTaskManager 恒为 null（setupAllIpcHandlers 的唯一调用方 webServer.ts
  // 写死 `() => null`），于是压缩结果只落库、不写回正在跑的 orchestrator——那句
  // "TaskManager not available" 的 warn 长期空转。判据是**真实行为**：真 TaskManager 单例 +
  // 真 orchestrator，注入项给 null，压缩后 orchestrator 手里的消息必须已经是压缩过的。
  it('注入的 TaskManager 为 null（发行版形状）时，压缩结果仍写回真实活跃的 orchestrator', async () => {
    const sessionId = 'session-compact-web-mode';
    const messages: Message[] = Array.from({ length: 14 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: index + 1,
    }));
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);

    const taskManager = initTaskManager();
    taskManager.initialize({
      configService: {
        getSettings: () => ({
          permissions: { autoApprove: {}, devModeAutoApprove: false },
          models: { default: 'openai', providers: {}, routing: {} },
        }),
        getApiKey: () => '',
      } as never,
      onAgentEvent: () => {},
    } as never);
    const orchestrator = taskManager.getOrCreateCurrentOrchestrator(sessionId)!;
    orchestrator.setMessages(messages);

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => null, // ← 发行版形状
      getSystemPromptForSession: () => '',
    });

    const handler = compactMocks.handlers.get('context:compact-current');
    const result = await handler!({}, sessionId) as CompactResult;

    expect(result.success).toBe(true);
    // 真实行为：正在跑的那个 orchestrator 手里的消息已经被换成压缩后的
    expect(orchestrator.getMessages()).toEqual(compactMocks.state.persistedMessages);
    expect(orchestrator.getMessages().some((m) => m.compaction?.type === 'compaction')).toBe(true);
    expect(orchestrator.getMessages().length).toBeLessThan(messages.length);
  });

  // N-FIX-GOAL-RECEIPT-NOT-PERSISTED：目标卡是只供展示的落库行。手动压缩交给摘要模型的消息、
  // 压缩后写回活跃 orchestrator 的消息都不带卡片；保留窗口里的卡片留在库里的原位，界面重载
  // 照常看得到；整轮被压掉的目标，卡片随那一轮一起走。
  // 冷库按时间戳、行号读，缓存按写入顺序读。开始卡都在同戳开启话之后；切进一轮时，如果
  // 只留了回答，开始卡跟着被压掉的开启话走，回执跟着留下的回答走。
  const coldOrder = (rows: Message[]) => [...rows].sort((left, right) => left.timestamp - right.timestamp);
  const arrivalOrder = (rows: Message[]) => rows;
  it.each([
    { label: '冷库按时间戳', order: coldOrder },
    { label: '会话缓存按写入先后', order: arrivalOrder },
    { label: '压缩边界在开启话与回复之间', order: coldOrder, anchor: 'm10' },
  ])('手动压缩：摘要与活跃 orchestrator 拿不到目标卡，留下的卡仍在库里原位（$label）', async ({ order, anchor }) => {
    const sessionId = 'session-compact-goal-cards';
    const base: Message[] = Array.from({ length: 16 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: (index + 1) * 10,
    }));
    // 卡片由生产写入器产出：开始卡与开启话同戳，回执在那一轮的回答之后。
    const placed: Message[] = [];
    for (const [openingNumber, outcome] of [[1, 'met'], [9, 'met'], [11, 'aborted']] as const) {
      const [start, receipt] = await goalCardRows(`m${openingNumber}`, outcome);
      placed.push({ ...start, timestamp: openingNumber * 10 });
      placed.push({ ...receipt, timestamp: (openingNumber + 1) * 10 + 1 });
    }
    // 写入先后：开启话落库后才开始跑、才写开始卡；回执在那一轮的回答之后。
    // 分支会话里复制来的卡片，行 id 重新铸过，不再带开启话的 id：m3 那一轮（会被压掉）与 m7 那一轮（保留）各一对。
    const copied = new Map<number, Message>();
    for (const openingNumber of [3, 7]) {
      const [start, receipt] = await goalCardRows(`m${openingNumber}`, 'met');
      copied.set(openingNumber, { ...start, id: `msg_fork_1700000000000_${openingNumber}_start`, timestamp: openingNumber * 10 });
      copied.set(openingNumber + 1, { ...receipt, id: `msg_fork_1700000000000_${openingNumber}_end`, timestamp: (openingNumber + 1) * 10 + 1 });
    }
    const byArrival = base.flatMap((row) => {
      const number = Number(row.id.slice(1));
      const [owner, kind] = number % 2 === 1 ? [row.id, 'start'] : [`m${number - 1}`, 'end'];
      const cards = placed.filter((card) => {
        const parsed = parseGoalNoticeMessageId(card.id);
        return parsed?.openingMessageId === owner && parsed.kind === kind;
      });
      const copy = copied.get(number);
      return copy ? [row, ...cards, copy] : [row, ...cards];
    });
    const messages = order(byArrival);
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);

    const taskManager = initTaskManager();
    taskManager.initialize({
      configService: {
        getSettings: () => ({
          permissions: { autoApprove: {}, devModeAutoApprove: false },
          models: { default: 'openai', providers: {}, routing: {} },
        }),
        getApiKey: () => '',
      } as never,
      onAgentEvent: () => {},
    } as never);
    const orchestrator = taskManager.getOrCreateCurrentOrchestrator(sessionId)!;
    orchestrator.setMessages(messages);

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => null,
      getSystemPromptForSession: () => '',
    });

    const result = (anchor
      ? await compactMocks.handlers.get('context:compact-from')!({}, anchor)
      : await compactMocks.handlers.get('context:compact-current')!({}, sessionId)) as CompactResult;

    expect(result.success).toBe(true);
    // 摘要模型的输入：没有卡片行，也没有卡片里的原因码。
    const summaryPrompt = compactMocks.compactModelSummarizeWithMetadata.mock.calls[0][0] as string;
    expect(summaryPrompt).toContain('[user m1]');
    expect(summaryPrompt).not.toMatch(/\[system (?:goal-(?:start|end):|msg_fork_)/);
    expect(summaryPrompt).not.toMatch(/GOAL_ABORT|evidence_|goalNotice/);
    // 活跃 orchestrator：拿到压缩后的对话，没有卡片。
    const live = orchestrator.getMessages();
    expect(live.some((m) => m.compaction?.type === 'compaction')).toBe(true);
    expect(live.some((m) => m.metadata?.goalNotice)).toBe(false);
    // 库里：保留窗口（m7 起）原样，窗口里的卡片回到原位——复制来的卡按落库先后归到它前面最近的那句
    // 开启话（m7）：开始卡紧随其后，回执排在那一轮最后一条留下的回复之后；被压掉的那几轮，卡片随之移除。
    const storedIds = compactMocks.state.persistedMessages
      .filter((message) => message.compaction?.type !== 'compaction')
      .map((message) => message.id);
    expect(storedIds).toEqual([
      ...(anchor ? [] : [
        'm7', 'msg_fork_1700000000000_7_start', 'm8', 'msg_fork_1700000000000_7_end',
        // Same timestamp: keep these start rows after their user anchor so rewind hides them.
        'm9', 'goal-start:m9',
      ]),
      'm10', 'goal-end:m9',
      'm11', 'goal-start:m11', 'm12', 'goal-end:m11',
      'm13', 'm14', 'm15', 'm16',
    ]);
    expect(compactMocks.state.persistedMessages.find((message) => message.id === 'goal-end:m11').metadata.goalNotice)
      .toMatchObject({ kind: 'aborted', reasonCode: HostReasonCode.GoalAbortTurnLimit });
  });

  it('手动压缩切在目标执行中补充的那句话上：补充不算新的一轮，回执跟着留下的答复走', async () => {
    const sessionId = 'session-compact-goal-supplement';
    const [start, receipt] = await goalCardRows('m9', 'met');
    // m9 开启目标，m11 是执行中补充的要求，m12 是目标的最终答复，回执在它之后。
    const messages: Message[] = Array.from({ length: 16 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: (index + 1) * 10,
      ...(index === 10 ? { metadata: { workbench: { runtimeInputMode: 'supplement' as const } } } : {}),
    })).flatMap((row): Message[] => {
      if (row.id === 'm9') return [row, { ...start, timestamp: row.timestamp }];
      return row.id === 'm12' ? [row, { ...receipt, timestamp: row.timestamp + 1 }] : [row];
    });
    registerContextHealthHandlers({
      getAppService: () => makeAppService(sessionId, messages, DEFAULT_MODEL),
      getTaskManager: () => null,
      getSystemPromptForSession: () => '',
    });

    const result = await compactMocks.handlers.get('context:compact-from')!({}, 'm11') as CompactResult;

    expect(result.success).toBe(true);
    expect(compactMocks.state.persistedMessages
      .filter((message) => message.compaction?.type !== 'compaction')
      .map((message) => message.id)).toEqual(['m11', 'm12', 'goal-end:m9', 'm13', 'm14', 'm15', 'm16']);
  });

  it('rejects compact-current when preserving the latest user leaves no safe span', async () => {
    const sessionId = 'session-compact-current-no-safe-span';
    const messages: Message[] = [
      { id: 'm1', role: 'system', content: 'historical context', timestamp: 1 },
      { id: 'm2', role: 'user', content: 'current request must remain intact', timestamp: 2 },
      { id: 'm3', role: 'assistant', content: 'current response', timestamp: 3 },
    ];
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => null,
      getSystemPromptForSession: () => '',
    });

    const handler = compactMocks.handlers.get('context:compact-current');
    expect(handler).toBeDefined();

    const result = await handler!({}, sessionId) as CompactResult;

    expect(result).toMatchObject({
      success: false,
      reason: 'no_safe_compaction_span',
      savedTokens: 0,
    });
    expect(compactMocks.compactModelSummarizeWithMetadata).not.toHaveBeenCalled();
    expect(compactMocks.sessionManager.replaceMessages).not.toHaveBeenCalled();
  });

  it('passes optional current compact focus text through IPC into the summary prompt', async () => {
    const sessionId = 'session-compact-current-focus';
    const messages: Message[] = Array.from({ length: 14 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: index + 1,
    }));
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => ({
        getOrchestrator: vi.fn(() => ({ setMessages: vi.fn() })),
      }) as any,
      getSystemPromptForSession: () => '',
    });

    const handler = compactMocks.handlers.get('context:compact-current');
    expect(handler).toBeDefined();

    const result = await handler!({}, sessionId, '优先保留 /compact 命令修复线索') as CompactResult;

    expect(result.success).toBe(true);
    expect(compactMocks.compactModelSummarizeWithMetadata.mock.calls[0][0]).toContain('User Focus For This Compaction:');
    expect(compactMocks.compactModelSummarizeWithMetadata.mock.calls[0][0]).toContain('优先保留 /compact 命令修复线索');
  });

  it('dedupes concurrent manual compact of the same session to one summary call', async () => {
    const sessionId = 'session-compact-inflight';
    const messages: Message[] = Array.from({ length: 14 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: index + 1,
    }));
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);
    let releaseSummary: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    compactMocks.compactModelSummarizeWithMetadata.mockImplementation(async () => {
      await gate;
      return {
        summary: '压缩摘要',
        metadata: { provider: 'moonshot', model: 'kimi-k2.5', useMainModel: false },
      };
    });

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => ({
        getOrchestrator: vi.fn(() => ({ setMessages: vi.fn() })),
      }) as any,
      getSystemPromptForSession: () => '',
    });

    const handler = compactMocks.handlers.get('context:compact-current');
    expect(handler).toBeDefined();
    const first = handler!({}, sessionId);
    const second = handler!({}, sessionId);
    await vi.waitFor(() => {
      expect(compactMocks.compactModelSummarizeWithMetadata).toHaveBeenCalledTimes(1);
    });
    releaseSummary!();
    const [left, right] = await Promise.all([first, second]) as CompactResult[];
    expect(compactMocks.compactModelSummarizeWithMetadata).toHaveBeenCalledTimes(1);
    expect(left.success).toBe(true);
    expect(right).toEqual(left);
  });

  it('runs a second compact with a different focus after the in-flight one, not as its result', async () => {
    const sessionId = 'session-compact-different-focus';
    const messages: Message[] = Array.from({ length: 14 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: index + 1,
    }));
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    compactMocks.compactModelSummarizeWithMetadata.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) await firstGate;
      return {
        summary: '压缩摘要',
        metadata: { provider: 'moonshot', model: 'kimi-k2.5', useMainModel: false },
      };
    });

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => ({
        getOrchestrator: vi.fn(() => ({ setMessages: vi.fn() })),
      }) as any,
      getSystemPromptForSession: () => '',
    });

    const handler = compactMocks.handlers.get('context:compact-current');
    expect(handler).toBeDefined();
    const first = handler!({}, sessionId, '保留甲');
    const second = handler!({}, sessionId, '保留乙');
    await vi.waitFor(() => {
      expect(compactMocks.compactModelSummarizeWithMetadata).toHaveBeenCalledTimes(1);
    });
    expect(calls).toBe(1);
    releaseFirst!();
    await vi.waitFor(() => {
      expect(compactMocks.compactModelSummarizeWithMetadata).toHaveBeenCalledTimes(2);
    });
    const [left, right] = await Promise.all([first, second]) as CompactResult[];
    expect(left.success).toBe(true);
    expect(right.success).toBe(true);
    const prompts = compactMocks.compactModelSummarizeWithMetadata.mock.calls.map((call) => String(call[0]));
    expect(prompts[0]).toContain('保留甲');
    expect(prompts[1]).toContain('保留乙');
    expect(prompts[0]).not.toContain('保留乙');
  });

  it('returns an empty result when summary fails, without an unhandled rejection', async () => {
    const sessionId = 'session-compact-summary-fails';
    const messages: Message[] = Array.from({ length: 14 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息 ${index + 1}\n${'这是一段需要被压缩的长上下文。'.repeat(260)}`,
      timestamp: index + 1,
    }));
    const appService = makeAppService(sessionId, messages, DEFAULT_MODEL);
    compactMocks.compactModelSummarizeWithMetadata.mockRejectedValue(new Error('summary down'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);

    registerContextHealthHandlers({
      getAppService: () => appService,
      getTaskManager: () => ({
        getOrchestrator: vi.fn(() => ({ setMessages: vi.fn() })),
      }) as any,
      getSystemPromptForSession: () => '',
    });

    try {
      const handler = compactMocks.handlers.get('context:compact-current');
      expect(handler).toBeDefined();
      const result = await handler!({}, sessionId) as CompactResult;
      expect(result.success).toBe(false);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('exposes and persists context compression config through IPC', async () => {
    registerContextHealthHandlers({
      getAppService: () => null,
      getTaskManager: () => null,
      getSystemPromptForSession: () => '',
    });

    const getHandler = compactMocks.handlers.get('context:compression-config:get');
    const setHandler = compactMocks.handlers.get('context:compression-config:set');
    expect(getHandler).toBeDefined();
    expect(setHandler).toBeDefined();

    // Stale disk value from the removed Clean-at slider. It must not come back
    // on the contract, and it must not become the window occupancy.
    compactMocks.configService.settings.contextCompression.criticalThreshold = 0.5;

    const initial = await getHandler!({}) as any;
    expect(initial.config.preserveRecentCount).toBe(10);
    expect(initial.features.manifest).toBe('enabled');
    // The fixture's 100000 is the historical default, so it is not a live trigger.
    expect(initial.config.triggerTokens).toBeUndefined();
    expect(initial.config.triggerTokensExplicit).toBe(false);
    expect(initial.config).not.toHaveProperty('criticalThreshold');
    expect(initial.config.warningThreshold).toBe(0.75);
    const compressor = getAutoCompressor();
    expect(compressor.getConfig()).not.toHaveProperty('criticalThreshold');
    expect(compressor.getConfig().warningThreshold).toBe(0.75);
    expect(compressor.getConfig().enabled).toBe(true);
    expect(compressor.getConfig().preserveRecentCount).toBe(10);
    const glmWindow = getContextWindow('glm-4.7');
    expect(glmWindow).toBe(202_752);
    // 0.5 × 202752 would be the stale slider. 100000 is the legacy fixed trigger.
    // Neither is the derived point (172339).
    expect(compressor.shouldTriggerByTokens(100_000, glmWindow)).toBe(false);
    expect(compressor.shouldTriggerByTokens(172_339, glmWindow)).toBe(true);

    const updated = await setHandler!({}, {
      enabled: false,
      preserveRecentCount: 6,
      warningThreshold: 0.8,
      compactProvider: 'openai',
      compactModel: 'gpt-5.5',
      auditEnabled: false,
    }) as any;

    expect(updated.config.enabled).toBe(false);
    expect(updated.config.preserveRecentCount).toBe(6);
    expect(updated.config.warningThreshold).toBe(0.8);
    expect(updated.config.compactProvider).toBe('openai');
    expect(updated.config.compactModel).toBe('gpt-5.5');
    expect(updated.features.audit).toBe('disabled');
    expect(compactMocks.configService.updateSettings).toHaveBeenCalledWith({
      contextCompression: expect.objectContaining({
        enabled: false,
        preserveRecentCount: 6,
        compactProvider: 'openai',
        compactModel: 'gpt-5.5',
        auditEnabled: false,
      }),
    });
  });

  it('keeps a user-saved trigger and can persist the legacy 100000 only when marked explicit', async () => {
    registerContextHealthHandlers({
      getAppService: () => null,
      getTaskManager: () => null,
      getSystemPromptForSession: () => '',
    });
    const setHandler = compactMocks.handlers.get('context:compression-config:set');
    const custom = await setHandler!({}, { triggerTokens: 80_000 }) as any;
    expect(custom.config.triggerTokens).toBe(80_000);
    expect(custom.config.triggerTokensExplicit).toBe(true);

    const legacy = await setHandler!({}, { triggerTokens: 100_000, triggerTokensExplicit: true }) as any;
    expect(legacy.config.triggerTokens).toBe(100_000);
    expect(legacy.config.triggerTokensExplicit).toBe(true);

    const cleared = await setHandler!({}, { triggerTokensExplicit: false }) as any;
    expect(cleared.config.triggerTokens).toBeUndefined();
    expect(cleared.config.triggerTokensExplicit).toBe(false);
  });
});
