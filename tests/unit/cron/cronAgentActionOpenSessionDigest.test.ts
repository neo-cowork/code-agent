// N-FIX-CRON-RUN-OPEN-SESSION-DIGEST-LOST：打开跑中的 cron 会话不得换掉 run 正在写的
// 历史数组（setMessages 换新数组），否则收尾 digest 从 orchestrator.getMessages() 读到
// 旧快照，artifacts 丢成 []。走生产入口回归：
// 真 executeCronAgentAction（真 TaskManager 单例 + 脚本化建会话，cronAgentActionRuntimeReady
// 同款）→ 真 AgentOrchestrator（不脚本化 getMessages；真 AgentLoop，run 的历史数组就是
// 构造时 getMessagesForRun() 给出的那个）→ 真 SessionLifecycleAppService.loadSession 在
// run 阻塞时调用。只有模型一步被桩（ModelRouter.inference）：挂在一个 promise 上，
// 释放后由真循环把带 <cron_summary> 的终答追加进 run 的历史数组。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';
import type { Message } from '../../../src/shared/contract';

const state = vi.hoisted(() => {
  const fakeLogger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  // 内存会话账本：orchestrator 落的用户消息 / loadSession 的 restoreSession 都走它。
  const sessions = new Map<string, { id: string; title: string; messages: Message[]; createdAt: number; updatedAt: number }>();
  const sessionManager = {
    restoreSession: async (id: string) => sessions.get(id) ?? null,
    getSession: async (id: string) => sessions.get(id) ?? null,
    getCurrentSession: async () => null,
    getCurrentSessionId: () => [...sessions.keys()][0] ?? null,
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
  // 模型步闸门：inference 挂起，等 loadSession 插进来之后再放行。
  let release: () => void = () => undefined;
  const gate = {
    promise: new Promise<void>((resolve) => { release = resolve; }),
    release: () => release(),
    calls: 0,
  };
  return { fakeLogger, sessions, sessionManager, createSession: vi.fn(), gate };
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
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { StreamHandler } from '../../../src/host/agent/runtime/streamHandler';
import { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { getLangfuseService } from '../../../src/host/services';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { SessionLifecycleAppService } from '../../../src/host/app/sessionLifecycleAppService';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';

const CRON_SESSION_ID = 'cron-session-1';
const FINAL_ASSISTANT_TEXT = [
  '三份会议纪要已合并成周报，待办单独成文件。',
  '<cron_summary>',
  '本周周报已生成：合并产品/工程/设计三份纪要，含决议与风险段。',
  'artifact: weekly-report.md',
  'artifact: todo.md',
  '</cron_summary>',
].join('\n');

const action: AgentAction = { type: 'agent', agentType: 'default', prompt: 'turn the three meeting notes into weekly-report.md and todo.md' };
const definition: CronJobDefinition = {
  id: 'job-open-session-digest',
  runsOn: 'local',
  name: 'Weekly report',
  scheduleType: 'every',
  schedule: { type: 'every', interval: 1, unit: 'minutes' },
  action,
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};
const host = {
  loadJob: () => definition,
  updateJob: vi.fn(async () => undefined),
  deliverCronResult: vi.fn(async () => undefined),
  recordSessionId: vi.fn(async () => undefined),
};

function makeLifecycleDeps(currentSessionId: { value: string | null }) {
  return {
    getTaskManager: () => getTaskManager(),
    getConfigService: () => null,
    getCurrentSessionId: () => currentSessionId.value,
    setCurrentSessionId: (id: string) => { currentSessionId.value = id; },
    getWorkingDirectory: () => undefined,
  };
}

describe('打开跑中的 cron 会话不丢 digest（生产入口回归）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // legacy 引擎让推理走 ctx.runtime.modelRouter.inference（cancelBeforeFirstPacket 同款），
    // 默认 aisdk 适配器绕开该原型方法。
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.sessions.clear();
    state.sessions.set(CRON_SESSION_ID, {
      id: CRON_SESSION_ID,
      title: 'Weekly report',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    });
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
    // 只有模型一步被桩：挂起，放行后真循环把 <cron_summary> 终答写进 run 的历史数组。
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(() => {
      state.gate.calls += 1;
      return state.gate.promise.then(() => ({
        type: 'text' as const,
        content: FINAL_ASSISTANT_TEXT,
        finishReason: 'end_turn',
        usage: { inputTokens: 100, outputTokens: 50 },
      }));
    });
    // 隔离可选启动上下文（会话指挥台/记忆/规划），loop 主链保持真实现。
    vi.spyOn(ConversationRuntime.prototype, 'initializeRun').mockImplementation(async function (this: ConversationRuntime, prompt) {
      const runtime = (this as unknown as { ctx: RuntimeContext }).ctx;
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

  it('(a) run 阻塞时打开会话：不换历史数组，digest 仍是两个 artifact', async () => {
    const currentSessionId = { value: null as string | null };
    const run = executeCronAgentAction(host, definition, action, 'exec-open-a');
    await vi.waitFor(() => expect(state.gate.calls).toBe(1), { timeout: 8000 });
    const orchestrator = getTaskManager().getOrchestrator(CRON_SESSION_ID) as AgentOrchestrator;
    expect(orchestrator.isProcessing()).toBe(true);

    // 生产入口：run 跑到一半打开它的会话。
    const lifecycle = new SessionLifecycleAppService(makeLifecycleDeps(currentSessionId));
    const loaded = await lifecycle.loadSession(CRON_SESSION_ID);
    expect(loaded.id).toBe(CRON_SESSION_ID);
    // 会话打开后不能把活跑的历史换掉：run 的历史数组必须还是原来那个。
    expect(orchestrator.getMessages().some((m) => m.role === 'user')).toBe(true);

    state.gate.release();
    const result = await run as { digest: { artifacts: string[] } };
    expect(result.digest.artifacts).toEqual(['weekly-report.md', 'todo.md']);
    expect(state.fakeLogger.info).toHaveBeenCalledWith('Session context hydration skipped: live run', { sessionId: CRON_SESSION_ID });
  });

  it('(b) 从头到尾不打开会话：digest 同样是两个 artifact', async () => {
    const run = executeCronAgentAction(host, definition, action, 'exec-open-b');
    await vi.waitFor(() => expect(state.gate.calls).toBe(1));
    state.gate.release();
    const result = await run as { digest: { artifacts: string[] } };
    expect(result.digest.artifacts).toEqual(['weekly-report.md', 'todo.md']);
    expect(state.fakeLogger.info).not.toHaveBeenCalledWith('Session context hydration skipped: live run', expect.anything());
  });
});
