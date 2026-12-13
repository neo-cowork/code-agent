// N-CRON-SOURCE-CHAT-CONTEXT r3：对话里建的定时任务每次运行都不走跨会话恢复。
// 跨会话恢复会整段读「同目录最新会话」（对话里建的任务继承来源对话的文件夹，那个会话通常
// 就是来源对话）；来源对话只能经有界只读的 <source_conversation> 节选进入。
// 走生产入口：真 executeCronAgentAction → 真 TaskManager → 真 AgentOrchestrator → 真 AgentLoop
// 建出的 RuntimeContext（cronAgentActionOpenSessionDigest 同款 harness，只桩模型一步与可选启动上下文）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';
import type { Message } from '../../../src/shared/contract';

const state = vi.hoisted(() => {
  const fakeLogger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const sessions = new Map<string, { id: string; title: string; messages: Message[]; createdAt: number; updatedAt: number }>();
  const sessionManager = {
    restoreSession: async (id: string) => sessions.get(id) ?? null,
    getSession: async (id: string) => sessions.get(id) ?? null,
    getCurrentSession: async () => null,
    getCurrentSessionId: () => null,
    setCurrentSession: vi.fn(),
    addMessage: async () => undefined,
    addMessageToSession: async (id: string, message: Message) => {
      sessions.get(id)?.messages.push(message);
    },
    updateMessage: async () => undefined,
    updateSession: async () => undefined,
    getSessionMetadata: () => undefined,
    getTodos: async () => [] as unknown[],
    saveTodos: async () => undefined,
    patchSessionMetadata: async () => null,
    deleteSession: async () => undefined,
  };
  return { fakeLogger, sessions, sessionManager, createSession: vi.fn(), runtimeIncludeSessionRecovery: [] as unknown[] };
});

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: vi.fn(() => state.fakeLogger),
  logger: state.fakeLogger,
  default: state.fakeLogger,
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: state.createSession,
}));
vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async () => ({}),
}));
vi.mock('../../../src/host/cron/cronConnectorLost', () => ({
  precheckLostCliConnectors: () => [],
  recordCronConnectorLost: async () => undefined,
  scanLostMcpConnectors: () => [],
  refreshLostCoreCliConnectors: async () => ({ kind: 'none' }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => state.sessionManager,
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/services/wake/userReturn', () => ({
  cancelTimeWakesOnUserReturn: async () => undefined,
}));
vi.mock('../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({
  resolveAgentRouting: async () => null,
}));
vi.mock('../../../src/host/services/surfaceExecution/UserBrowserLinkService', () => ({
  getUserBrowserLinkService: () => ({ end: vi.fn(async () => undefined) }),
}));
vi.mock('../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter', () => ({
  getManagedBrowserProviderAdapter: () => ({ activateConversationResumeState: vi.fn() }),
}));

import { ModelRouter } from '../../../src/host/model/modelRouter';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { StreamHandler } from '../../../src/host/agent/runtime/streamHandler';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { getLangfuseService } from '../../../src/host/services';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';

const CRON_SESSION_ID = 'cron-session-recovery';
const FINAL_ASSISTANT_TEXT = '已查过两个选题的新进展。\n<cron_summary>\nurgency: fyi\n两个选题本周各有一条新进展。\n</cron_summary>';

function definitionFor(action: AgentAction, metadata?: Record<string, unknown>): CronJobDefinition {
  return {
    id: 'job-recovery-switch',
    runsOn: 'local',
    name: '选题进展追踪',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...(metadata ? { metadata } : {}),
  };
}

function hostFor(definition: CronJobDefinition) {
  return {
    loadJob: () => definition,
    updateJob: vi.fn(async () => undefined),
    deliverCronResult: vi.fn(async () => undefined),
    recordSessionId: vi.fn(async () => undefined),
  };
}

describe('chat-created scheduled runs build their runtime without cross-session recovery (production entry)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.sessions.clear();
    state.sessions.set(CRON_SESSION_ID, { id: CRON_SESSION_ID, title: '选题进展追踪', messages: [], createdAt: 1, updatedAt: 1 });
    state.runtimeIncludeSessionRecovery = [];
    state.createSession.mockResolvedValue({ id: CRON_SESSION_ID, workingDirectory: undefined });
    resetTaskManager();
    initTaskManager();
    getTaskManager().initialize({
      configService: {
        getSettings: () => ({
          permissions: { autoApprove: { read: true, write: true, execute: false, network: false } },
          models: { default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } },
        }),
        getApiKey: () => 'fixture-key',
        getServiceApiKey: () => '',
        isDevModeAutoApproveEnabled: () => false,
      } as never,
      onAgentEvent: () => undefined,
    });
    vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({
      type: 'text' as const,
      content: FINAL_ASSISTANT_TEXT,
      finishReason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 50 },
    } as never);
    // Capture the RuntimeContext the real AgentLoop built for this run; optional startup sources stay isolated.
    vi.spyOn(ConversationRuntime.prototype, 'initializeRun').mockImplementation(async function (this: ConversationRuntime, prompt) {
      const runtime = (this as unknown as { ctx: RuntimeContext }).ctx;
      state.runtimeIncludeSessionRecovery.push(runtime.includeSessionRecovery);
      runtime.turn.beginRun(prompt);
      return { langfuse: getLangfuseService(), isSimpleTask: true, genNum: 8 } as never;
    });
    vi.spyOn(StreamHandler.prototype, 'injectContextualMemory').mockResolvedValue(undefined);
    vi.spyOn(StreamHandler.prototype, 'injectPlanContext').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await getTaskManager().whenAgentEventsSettled(CRON_SESSION_ID).catch(() => undefined);
    resetTaskManager();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('a task created from a chat runs with includeSessionRecovery=false in its RuntimeContext', async () => {
    const action: AgentAction = {
      type: 'agent',
      agentType: 'default',
      prompt: '每天 9 点把我们刚才聊的选题再查一遍新进展',
      context: { sourceSessionId: 'source-chat-recovery' },
    };
    const definition = definitionFor(action, { sourceSessionId: 'source-chat-recovery', createdVia: 'slash_schedule' });
    await executeCronAgentAction(hostFor(definition), definition, action, 'exec-recovery-off');
    expect(state.runtimeIncludeSessionRecovery).toEqual([false]);
  });

  it('a task without a source chat leaves cross-session recovery at its default', async () => {
    const action: AgentAction = { type: 'agent', agentType: 'default', prompt: '每天 9 点汇总一次行业新闻' };
    const definition = definitionFor(action);
    await executeCronAgentAction(hostFor(definition), definition, action, 'exec-recovery-default');
    expect(state.runtimeIncludeSessionRecovery).toEqual([undefined]);
  });
});
