// ============================================================================
// Agent Orchestrator Tests
// ============================================================================

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';

const teardownConsoleProbe = vi.hoisted(() => ({
  armed: false,
  testRunning: false,
  writes: [] as Array<{ method: string; text: string; stack: string }>,
  restore: undefined as undefined | (() => void),
}));

beforeAll(() => {
  const methods = ['debug', 'info', 'log', 'warn', 'error'] as const;
  const originals = new Map(methods.map((method) => [method, console[method]]));
  for (const method of methods) {
    const original = originals.get(method)!;
    console[method] = (...args: unknown[]) => {
      if (teardownConsoleProbe.armed && !teardownConsoleProbe.testRunning) {
        teardownConsoleProbe.writes.push({
          method,
          text: args.map(String).join(' '),
          stack: new Error('console write while no test is running').stack ?? '',
        });
      }
      original(...args);
    };
  }
  teardownConsoleProbe.restore = () => {
    for (const method of methods) console[method] = originals.get(method)!;
  };
});

const cancelTimeWakesOnUserReturn = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn }));

// AgentOrchestrator.setWorkingDirectory 会火后即忘地动态 import '../lsp' 并跑初始化：
// 真身是 which 探测 / npm install / spawn 子进程（秒级、带网络、console 直写），
// 测试里必须钉成 mock（N-AGENTORCH-TEARDOWN-FLAKE）。
// lateWriteGate 供回归用例注入「等拆除武装后才写 console」的晚到写入。
const lspChainMocks = vi.hoisted(() => ({
  initializeLSPManager: vi.fn(async () => undefined),
  getLSPManager: vi.fn((): null => null),
  lateWriteGate: { release: undefined as undefined | (() => void) },
}));
vi.mock('../../src/host/lsp', () => ({
  initializeLSPManager: lspChainMocks.initializeLSPManager,
  getLSPManager: lspChainMocks.getLSPManager,
}));

beforeEach(() => {
  teardownConsoleProbe.testRunning = true;
});

afterEach(async () => {
  // AgentOrchestrator intentionally starts host-level workspace services without
  // blocking a foreground turn. Tests must still drain those imports before the
  // worker tears down, otherwise their console callbacks outlive this file.
  await vi.dynamicImportSettled();
  teardownConsoleProbe.testRunning = false;
  teardownConsoleProbe.armed = true;
  // 回归用例注入的延迟链在此放行：此刻探针已武装、无测试在跑，正是「晚到写入」的
  // 落点。若 describe 内的 afterEach 没把 workspace services 链排空，这里的 console
  // 会被记进 late writes（N-AGENTORCH-TEARDOWN-FLAKE）。
  lspChainMocks.lateWriteGate.release?.();
});

afterAll(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  teardownConsoleProbe.restore?.();
  if (teardownConsoleProbe.writes.length > 0) {
    throw new Error(`late console writes:\n${teardownConsoleProbe.writes.map((write) => (
      `[${write.method}] ${write.text}\n${write.stack}`
    )).join('\n---\n')}`);
  }
});

const browserMocks = vi.hoisted(() => {
  const service = {
    initialize: vi.fn(),
    close: vi.fn(),
    listTabs: vi.fn(() => []),
    getSessionState: vi.fn(() => ({
      isRunning: false,
      profileId: 'test-browser-profile',
      profileDir: '/tmp/code-agent-test/browser-profile',
      tabs: [],
    })),
    logger: {
      log: vi.fn(),
      getLogsAsString: vi.fn(() => ''),
    },
    beginTrace: vi.fn(() => ({})),
    finishTrace: vi.fn((trace: Record<string, unknown>) => trace),
  };
  return { service };
});

const loggerMocks = vi.hoisted(() => {
  const createMockLogger = () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    setLevel: vi.fn(),
    dispose: vi.fn().mockResolvedValue(undefined),
  });

  // 留一份所有 logger 实例的引用：模块级 logger 是 import 期建的，
  // clearAllMocks 会清掉 createLogger.mock.results，事后就再也找不到它了。
  const instances: Array<ReturnType<typeof createMockLogger>> = [];
  const track = () => {
    const instance = createMockLogger();
    instances.push(instance);
    return instance;
  };

  return {
    logger: track(),
    createLogger: vi.fn(track),
    instances,
    LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 },
  };
});

const logCollectorMocks = vi.hoisted(() => {
  const createMockLogCollector = () => ({
    log: vi.fn(),
    browser: vi.fn(),
    agent: vi.fn(),
    tool: vi.fn(),
    getLogs: vi.fn(() => []),
    getAllLogs: vi.fn(() => []),
    getLogsAsString: vi.fn(() => ''),
    getAllLogsAsString: vi.fn(() => ''),
    getStatus: vi.fn(() => ({
      browserLogs: 0,
      agentLogs: 0,
      toolLogs: 0,
      totalLogs: 0,
      persistenceEnabled: false,
    })),
    clear: vi.fn(),
    clearAll: vi.fn(),
    close: vi.fn(),
  });

  return {
    logCollector: createMockLogCollector(),
    createLogCollector: vi.fn(() => createMockLogCollector()),
  };
});

const configServiceMocks = vi.hoisted(() => {
  const settings = {
    models: {
      default: 'openai',
      providers: {
        openai: { enabled: true },
      },
      routing: {},
    },
    permissions: {
      autoApprove: {
        read: true,
        write: false,
        execute: false,
        network: false,
      },
      devModeAutoApprove: false,
    },
    connectors: {
      enabledNative: [],
    },
  };

  const service = {
    getSettings: vi.fn(() => settings),
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn(() => ''),
    getServiceApiKey: vi.fn(() => ''),
    getIntegration: vi.fn(() => undefined),
    getModelForCapability: vi.fn(() => undefined),
    updateSettings: vi.fn().mockResolvedValue(undefined),
    saveSettings: vi.fn().mockResolvedValue(undefined),
  };

  return {
    isProduction: vi.fn(() => false),
    sanitizeForLogging: vi.fn((value: unknown) => value),
    safeLog: vi.fn(),
    ConfigService: vi.fn(() => service),
    initConfigService: vi.fn(() => service),
    getConfigService: vi.fn(() => service),
  };
});

const queuedInputMocks = vi.hoisted(() => ({
  db: {},
  enqueue: vi.fn(),
  getDb: vi.fn(),
}));

const voiceBackgroundChain = vi.hoisted(() => ({
  manager: undefined as undefined | import('../../src/host/task/TaskManager').TaskManager,
  session: undefined as undefined | { id: string; messages: Message[]; workingDirectory?: string },
}));

// Mock electron app before importing AgentOrchestrator
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/code-agent-test'),
  },
  AppWindow: { getAllWindows: vi.fn(() => []) },
  // 后台任务 run 的审批据此判定「有人在界面上能答」（无界面时会改走停车审批）。
  hasInteractiveUi: vi.fn(() => true),
}));

// Mock services
vi.mock('../../src/host/services', () => ({
  getSessionManager: vi.fn(() => ({
    addMessage: vi.fn().mockResolvedValue(undefined),
    addMessageToSession: vi.fn().mockResolvedValue(undefined),
    getSession: vi.fn(async (sessionId: string) => voiceBackgroundChain.session
      ?? { id: sessionId, messages: [] }),
    getCurrentSessionId: vi.fn().mockReturnValue('test-session-id'),
  })),
}));

vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: vi.fn(() => ({
    getSession: vi.fn(async (sessionId: string) => voiceBackgroundChain.session
      ?? { id: sessionId, messages: [] }),
  })),
}));

// voiceAgentCoordinator 通过这层动态取得 TaskManager；测试注入真实 TaskManager，
// 不让语音入口退化成「手工调用 orchestrator」。
vi.mock('../../src/host/task', () => ({
  getTaskManager: () => {
    if (!voiceBackgroundChain.manager) throw new Error('voice TaskManager is not configured');
    return voiceBackgroundChain.manager;
  },
}));

vi.mock('../../src/host/services/voice/voiceWorkEvidence', () => ({
  resolveVoiceWorkOutcome: vi.fn(async () => 'done'),
}));
vi.mock('../../src/host/services/voice/voiceTaskResultProjector', () => ({
  projectVoiceTaskTerminalResult: vi.fn(async () => undefined),
}));
vi.mock('../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => null),
}));
vi.mock('../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));
vi.mock('../../src/host/services/voice/voiceTelemetry', () => ({
  recordVoiceWorkEvent: vi.fn(),
}));

// 专家审批档的门要看「AgentLoop 真跑那一刻的有效档位」，所以 loop 本身换成探针。
// 本文件其余用例都不碰真 AgentLoop（orchestrator.agentLoop 一律是 null 或 stub）。
const agentLoopProbe = vi.hoisted(() => ({
  onRun: undefined as undefined | ((config: { toolExecutor?: unknown }) => void | Promise<void>),
  lastConfig: undefined as undefined | {
    runId?: string;
    systemPrompt?: string;
    systemInstructions?: string[];
    deniedToolNames?: string[];
    allowedToolNames?: string[];
    foregroundToolFace?: boolean;
    searchEnabled?: boolean;
    thinkingEnabled?: boolean;
    effortLevel?: import('../../src/shared/contract/agent').EffortLevel;
    unattendedTurn?: boolean;
    toolExecutor?: { runContext?: { workspace?: string } };
    workspaceScope?: { primaryRoot: string };
    onEvent?: (event: import('../../src/shared/contract').AgentEvent) => void;
  },
}));
const roleBoundaryProbe = vi.hoisted(() => vi.fn(() => null as null | {
  boundaryText: string;
  allowedTools: string[];
  blockedTools: string[];
}));
vi.mock('../../src/host/services/roleAssets/rolePersonalization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/host/services/roleAssets/rolePersonalization')>()),
  resolveRoleToolBoundary: roleBoundaryProbe,
}));
vi.mock('../../src/host/agent/agentLoop', () => ({
  AgentLoop: class {
    constructor(private readonly config: NonNullable<typeof agentLoopProbe.lastConfig>) {
      agentLoopProbe.lastConfig = config;
    }
    async run(): Promise<void> { await agentLoopProbe.onRun?.(this.config); }
    getSerializedCompressionState(): undefined { return undefined; }
    getGoalRecoverySnapshot(): undefined { return undefined; }
  },
}));

// Mock logger
vi.mock('../../src/host/services/infra/logger', () => loggerMocks);
vi.mock('../../src/host/services/infra/logger.js', () => loggerMocks);

vi.mock('../../src/host/mcp/logCollector', () => logCollectorMocks);
vi.mock('../../src/host/mcp/logCollector.js', () => logCollectorMocks);

vi.mock('../../src/host/services/core/configService', () => configServiceMocks);
vi.mock('../../src/host/services/core/configService.js', () => configServiceMocks);

vi.mock('../../src/host/services/core/databaseService', () => ({
  getDatabase: vi.fn(() => ({ getDb: queuedInputMocks.getDb })),
}));

vi.mock('../../src/host/services/core/repositories/QueuedInputRepository', () => ({
  QueuedInputRepository: class {
    enqueue = queuedInputMocks.enqueue;
  },
}));

// Mock browser service at the actual infra layer used by ToolExecutor imports.
vi.mock('../../src/host/services/infra/browserService.js', () => ({
  browserService: browserMocks.service,
  BrowserService: vi.fn(() => browserMocks.service),
  redactBrowserWorkbenchTraceParams: (_toolName: string, params: Record<string, unknown>) => params,
}));

vi.mock('../../src/host/services/infra/browserPool.js', () => ({
  browserPool: {
    acquire: vi.fn(() => browserMocks.service),
    setInUse: vi.fn(),
    releaseAgent: vi.fn(async () => undefined),
  },
  getBrowserService: vi.fn(() => browserMocks.service),
  bindBrowserPoolReleaseHook: vi.fn(),
  BrowserPoolBusyError: class BrowserPoolBusyError extends Error {},
}));

// Mock cloud config service
vi.mock('../../src/host/services/cloud/cloudConfigService', () => ({
  getCloudConfigService: vi.fn(() => ({
    getAllToolMeta: vi.fn().mockReturnValue({}),
    getToolMeta: vi.fn().mockReturnValue(undefined),
    getFeatureFlag: vi.fn().mockReturnValue(undefined),
  })),
}));

import { AgentOrchestrator } from '../../src/host/agent/agentOrchestrator';
import { getPermissionModeManager } from '../../src/host/permissions/modes';
import { setCustomAgentMapForTest } from '../../src/host/agent/agentRegistry';
// 存草稿门测试开/关 mail 连接器用：configService 走本文件顶部 vi.mock 的替身（settings
// 可变），connector registry 用真实单例（darwin 上 configure 注册，行为同
// sessionCommandCenterBrain.test.ts 的 darwin-only 桥）。
import { getConfigService } from '../../src/host/services/core/configService';
import { getConnectorRegistry } from '../../src/host/connectors/registry';
import { approvalParkEvents } from '../../src/host/agent/approvalParkEvents';
import type { PendingApprovalRepository } from '../../src/host/services/core/repositories/PendingApprovalRepository';
import { SteerRejectedError } from '../../src/host/agent/runtime/conversationRuntime';
import type { ConfigService } from '../../src/host/services/core/configService';
import type { AgentEvent, Message, MessageAttachment, PermissionAskResult, PermissionRequest } from '../../src/shared/contract';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../src/shared/parkedApprovalClosure';
import type { AgentRunOptions } from '../../src/host/research/types';
import { getAllToolDefinitions } from '../../src/host/tools/dispatch/toolDefinitions';
import { getToolSearchService } from '../../src/host/services/toolSearch/toolSearchService';
import { createRunContext } from '../../src/host/runtime/runContext';
import { createWorkspaceScope } from '../../src/host/runtime/workspaceScope';
import { resolveToolPermissionClassification } from '../../src/host/tools/toolPermissionClassification';
import { TaskManager, getTaskManager, resetTaskManager } from '../../src/host/task/TaskManager';
import { getDatabase } from '../../src/host/services/core/databaseService';
import { clearSteerSupersede, hasActiveSteerSupersede } from '../../src/host/agent/steerSupersedeRegistry';
import { SessionCommandCenter } from '../../src/host/services/commandCenter/sessionCommandCenter';
import { OrchestratorPermissionIsland } from '../../src/host/agent/orchestratorPermissions';
import { beginRunPolicy, endRunPolicy } from '../../src/host/permissions/runPolicySnapshot';
import { getDenialRegistry } from '../../src/host/security/denialRegistry';
import { getToolResolver } from '../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import { resetBackgroundTaskLedgerForTest } from '../../src/host/task/backgroundTaskLedger';
import type { ToolExecutionResult } from '../../src/host/tools/types';
import { applyTurnSystemContext } from '../../src/host/agent/orchestratorTurnContext';
import { extractUserRequest, wrapWithTurnSystemContext } from '../../src/shared/utils/turnScaffold';
import { getPolicyEngine, resetPolicyEngine } from '../../src/host/permissions/policyEngine';
import { resolveUserRuleOutcomeForTool } from '../../src/host/permissions/userRuleOutcome';
import { resolveRunInitiatingText } from '../../src/host/permissions/runInitiatingText';
import {
  beginVoiceDispatch,
  dispatchVoiceIntent,
  endVoiceDispatch,
} from '../../src/host/services/voice/voiceAgentCoordinator';
import * as nodeFs from 'node:fs/promises';
import * as nodeOs from 'node:os';
import * as nodePath from 'node:path';

// 部分目标是 private 方法 / 内部状态，特征测试经类型逃逸访问（测试专用）
interface OrchestratorInternals {
  applyHistoryVisibility(message: Message, options?: { historyVisibility?: 'meta' | 'normal' }): Message;
  resolveExplicitAgentRouting(agentId: string): { agent: unknown; score: number; reason: string } | null;
  resolveTurnRouting(content: string, sessionId?: string, agentOverrideId?: string): Promise<{
    resolution: { agent: { id: string; name: string }; score: number; reason: string } | null;
    requestedAgentId?: string;
  }>;
  agentLoop: { steer: ReturnType<typeof vi.fn> } | null;
  isInterrupting: boolean;
  pendingSteerMessages: unknown[];
  pendingPermissions: Map<string, { resolve: (r: string) => void; parked?: boolean; request?: { sessionId?: string } }>;
  listPendingRequests(): PermissionRequest[];
  requestPermission(request: { type: string; tool: string; sessionId?: string; details?: Record<string, unknown> }): Promise<PermissionAskResult>;
  resolveParkedApproval(id: string, response: string, feedbackOverride?: string): void;
  getPendingApprovalRepo(): unknown;
  drainPendingPermissions(response?: string): void;
  applyTurnSystemContext(content: string, options?: AgentRunOptions, sessionId?: string | null): string;
}
function internals(o: AgentOrchestrator): OrchestratorInternals {
  return o as unknown as OrchestratorInternals;
}
// Batch F-3：权限/审批实现搬到 OrchestratorPermissionIsland（orchestrator.permissions）。
// 摸这些私有成员的测试改走岛；公开委托 handlePermissionResponse/resolveParkedApproval 仍在 orchestrator 上。
type PermissionInternals = Pick<
  OrchestratorInternals,
  'pendingPermissions' | 'listPendingRequests' | 'requestPermission' | 'getPendingApprovalRepo' | 'drainPendingPermissions'
>;
function perm(o: AgentOrchestrator): PermissionInternals {
  return (o as unknown as { permissions: PermissionInternals }).permissions;
}
function lastAgentLoopConfig(): typeof agentLoopProbe.lastConfig {
  return agentLoopProbe.lastConfig;
}
function makeMessage(id: string, role: Message['role'], content: string): Message {
  return { id, role, content, timestamp: 0 };
}
function makeAttachment(id: string, name: string): MessageAttachment {
  return {
    id,
    type: 'file',
    category: 'document',
    name,
    size: 10,
    mimeType: 'text/plain',
    data: `${name} data`,
  };
}

describe('AgentOrchestrator', () => {
  let orchestrator: AgentOrchestrator;
  let mockConfigService: ConfigService;
  let mockOnEvent: ReturnType<typeof vi.fn<(event: AgentEvent) => void>>;

  beforeEach(() => {
    roleBoundaryProbe.mockReset().mockReturnValue(null);
    // Mock ConfigService
    mockConfigService = {
      getSettings: vi.fn().mockReturnValue({
        permissions: {
          autoApprove: {
            read: true,
            write: false,
            execute: false,
            network: false,
          },
          devModeAutoApprove: false,
        },
      }),
      getApiKey: vi.fn().mockReturnValue('test-api-key'),
      // N-L10S3: 同 permissionResponseDelivery——权限岛构造期接线该方法，as unknown 让 typecheck 抓不到缺席
      isDevModeAutoApproveEnabled: vi.fn().mockReturnValue(false),
    } as unknown as ConfigService;

    mockOnEvent = vi.fn();
    queuedInputMocks.getDb.mockReturnValue(queuedInputMocks.db);

    orchestrator = new AgentOrchestrator({
      configService: mockConfigService,
      hasApprovalUi: () => true,
      onEvent: mockOnEvent,
    });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    // setWorkingDirectory 点火的 LSP/skillWatcher 链故意不阻塞前台 turn；
    // dynamicImportSettled 只等模块求值、不等 .then 续体，必须走排空出口等完，
    // 否则链上晚到的 console 写入会落进 armed 窗口（N-AGENTORCH-TEARDOWN-FLAKE）。
    await orchestrator.drainWorkspaceServices();
  });

  // --------------------------------------------------------------------------
  // Initialization Tests
  // --------------------------------------------------------------------------
  describe('初始化', () => {
    it('应该正确初始化工作目录', () => {
      const workDir = orchestrator.getWorkingDirectory();
      expect(workDir).toBeDefined();
      expect(typeof workDir).toBe('string');
    });

    it('应该创建 ToolRegistry 实例', () => {
      // ToolRegistry 是内部创建的，通过功能验证
      expect(orchestrator).toBeDefined();
    });
  });

  // --------------------------------------------------------------------------
  // Working Directory Tests
  // --------------------------------------------------------------------------
  describe('工作目录管理', () => {
    it('setWorkingDirectory 应该更新工作目录', () => {
      const newDir = '/test/new/directory';
      orchestrator.setWorkingDirectory(newDir);
      expect(orchestrator.getWorkingDirectory()).toBe(newDir);
    });

    it('setWorkingDirectory 的 workspace services 链必须被 afterEach 排空（N-AGENTORCH-TEARDOWN-FLAKE 回归）', async () => {
      // 真身是 LSP 初始化链的 which 探测 / npm install / 子进程握手（秒级）：
      // 全量回归负载下，链上的 console 写入落进测试间隙，被 afterAll 探针判成
      // late console writes（2026-09-10 一天两红，单跑恒绿）。
      // 这里把延迟压进可控尺度：初始化在「拆除已武装」（gate）或 300ms 兜底后才写 console。
      // 排空出口生效时：写入落在 afterEach 排空期间（testRunning 仍为 true，被遮蔽）；
      // 摘掉排空（反向变异）：写入落在 armed 窗口 → afterAll 抛 late console writes。
      lspChainMocks.initializeLSPManager.mockImplementationOnce(async () => {
        await Promise.race([
          new Promise<void>((resolve) => {
            lspChainMocks.lateWriteGate.release = resolve;
          }),
          new Promise<void>((resolve) => setTimeout(resolve, 300)),
        ]);
        console.warn('[test] delayed workspace-service init finished (drain regression)');
      });
      orchestrator.setWorkingDirectory('/test/workspace-services-drain');
      expect(orchestrator.getWorkingDirectory()).toBe('/test/workspace-services-drain');
    });

    it('ordinary user ingress forwards session and producer identity to wake cancellation', async () => {
      const ingress = {
        permissions: { drainPendingPermissions: vi.fn() },
        messageHistory: { getMessages: () => [] },
        configService: { getSettings: () => ({}) },
        resolveSessionId: async () => 'return-session',
        generateId: () => 'user-message',
        applyHistoryVisibility: () => { throw new Error('after user ingress'); },
        executeMessage: (AgentOrchestrator.prototype as unknown as {
          executeMessage: (...args: unknown[]) => Promise<void>;
        }).executeMessage,
      };
      const options = { mode: 'normal' as const, inputSource: 'user' as const };
      await expect(AgentOrchestrator.prototype.sendMessage.call(ingress as unknown as AgentOrchestrator,
        'I am back', undefined, options)).rejects.toThrow('after user ingress');
      expect(cancelTimeWakesOnUserReturn).toHaveBeenCalledWith('return-session', options);
    });

    it('每个入站 turn 开头重置短档会话的累计 no-wait 预算', async () => {
      const { grantShortTierWait, settleShortTierWait } = await import('../../src/host/tools/shell/foregroundTier');
      const ingress = {
        permissions: { drainPendingPermissions: vi.fn() },
        messageHistory: { getMessages: () => [] },
        configService: { getSettings: () => ({}) },
        resolveSessionId: async () => 'budget-session',
        generateId: () => 'user-message',
        applyHistoryVisibility: () => { throw new Error('after user ingress'); },
        executeMessage: (AgentOrchestrator.prototype as unknown as {
          executeMessage: (...args: unknown[]) => Promise<void>;
        }).executeMessage,
      };
      settleShortTierWait('budget-session', 10_000);
      expect(grantShortTierWait('budget-session', 5_000).refusal).toBeTruthy();
      await expect(AgentOrchestrator.prototype.sendMessage.call(ingress as unknown as AgentOrchestrator,
        'turn 2', undefined, { mode: 'normal' as const })).rejects.toThrow('after user ingress');
      expect(grantShortTierWait('budget-session', 5_000)).toEqual({ timeout: 5_000 });
    });

    // N-CHANNEL-REPLY-BREVITY ①：IM 回复纪律只在推理期进模型面请求——channel 来源
    // （messageMetadata.channel）把指令块并进 turnSystemContext（applyTurnSystemContext
    // → <user_request> 包裹 + AgentLoop 的 modelFacingUserMessage 投影），落库/展示的
    // 用户消息仍是原话；桌面 turn（无 metadata.channel）完全不注入。
    it('injects the IM reply-style instruction for channel turns only, never into the stored user message', async () => {
      vi.stubEnv('EVAL_DISABLED', 'true');
      try {
        const drive = async (messageMetadata?: { channel: Record<string, unknown> }) => {
          const stored: Message[] = [];
          const captured: { options?: AgentRunOptions } = {};
          const ingress = {
            permissions: { drainPendingPermissions: vi.fn() },
            messageHistory: { getMessages: () => [] },
            getWorkingDirectory: () => undefined,
            configService: { getSettings: () => ({}), getApiKey: vi.fn(() => 'test-key') },
            resolveSessionId: async () => null,
            generateId: () => `crb-${stored.length}`,
            applyHistoryVisibility: (m: Message) => m,
            addMessage: (m: Message) => { stored.push(m); },
            runNormalMode: async (_content: string, _onEvent: unknown, _modelConfig: unknown, _sessionId: unknown, runOptions: AgentRunOptions) => {
              captured.options = runOptions;
            },
          };
          await (AgentOrchestrator.prototype as unknown as {
            executeMessage: (this: unknown, ...args: unknown[]) => Promise<void>;
          }).executeMessage.call(ingress, 'do it', undefined, { mode: 'normal', disableAutoAgent: true }, messageMetadata, undefined, true);
          return { stored, captured };
        };

        const channel = await drive({ channel: { platform: 'feishu', chatId: 'c1' } });
        expect(channel.stored[0].content).toBe('do it');
        expect(channel.stored[0].content).not.toContain('[IM 回复纪律]');
        const channelBlocks = channel.captured.options?.turnSystemContext ?? [];
        expect(channelBlocks.some((block) => block.includes('[IM 回复纪律]'))).toBe(true);
        // 模型面请求：指令块在 <user_request> 包裹之外，用户原话可无损拆回
        const modelFacing = applyTurnSystemContext('do it', channel.captured.options, null, () => null);
        expect(modelFacing).toContain('[IM 回复纪律]');
        expect(modelFacing).toContain('<user_request>');
        expect(extractUserRequest(modelFacing)).toBe('do it');

        const desktop = await drive(undefined);
        expect(desktop.stored[0].content).toBe('do it');
        expect(desktop.captured.options?.turnSystemContext).toBeUndefined();
        expect(applyTurnSystemContext('do it', desktop.captured.options, null, () => null)).toBe('do it');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('releases deferred-tool holds when a normal run ends', async () => {
      const release = vi.spyOn(getToolSearchService(), 'releaseSession');
      const run = orchestrator as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
        ) => Promise<void>;
        runStandardAgentLoop: () => Promise<void>;
      };
      run.runStandardAgentLoop = async () => {
        throw new Error('stop-before-loop');
      };

      await expect(run.runNormalMode(
        'hello',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-ended',
      )).rejects.toThrow('stop-before-loop');

      expect(release).toHaveBeenCalledWith('session-ended');
      release.mockRestore();
    });

    it('primary durable run 失败也要 terminalDurable：不补会泄漏 active 记录，同会话下一条消息 409（N-CHAT-EMPTY-FINAL-NO-EXIT）', async () => {
      const terminalDurable = vi.fn(async () => undefined);
      const unregister = vi.fn();
      const attach = vi.fn(async () => undefined);
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        terminalDurable,
        unregister,
        startDurable: vi.fn(async () => ({ attach })),
      };
      const durableOrchestrator = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      });
      const run = durableOrchestrator as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runRegistration?: 'primary' | 'auxiliary'; disableAutoAgent?: boolean },
        ) => Promise<void>;
      };
      // 真 runStandardAgentLoop 走完整注册链（startRunPreferringDurable→registry），
      // AgentLoop.run（已 mock）抛错模拟 provider 失败。
      agentLoopProbe.onRun = () => {
        throw new Error('provider 401');
      };

      await expect(run.runNormalMode(
        'hello',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-durable-leak',
        { runRegistration: 'primary', disableAutoAgent: true },
      )).rejects.toThrow('provider 401');
      agentLoopProbe.onRun = undefined;

      // 失败收口：DB 侧 durable 记录必须 terminal，内存注册必须释放
      expect(terminalDurable).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 'failed',
          reason: 'primary_run_failed',
          event: expect.objectContaining({ type: 'run_failed' }),
        }),
        expect.anything(),
      );
      expect(unregister).toHaveBeenCalledWith(expect.any(String), expect.anything());
    });

    it('recovered durable run finalizes after the adopted live loop completes', async () => {
      const terminalDurable = vi.fn(async () => undefined);
      const handle = { attach: vi.fn(async () => undefined) };
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        adoptRecoveredRun: vi.fn(() => handle),
        terminalDurable,
        unregister: vi.fn(),
      };
      const durableOrchestrator = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      });
      const run = durableOrchestrator as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: {
            runId?: string;
            resumeExistingDurableRun?: boolean;
            runRegistration?: 'primary' | 'auxiliary';
            disableAutoAgent?: boolean;
          },
        ) => Promise<void>;
      };

      await run.runNormalMode(
        '恢复原模型调用',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-recovered',
        {
          runId: 'run-recovered',
          resumeExistingDurableRun: true,
          disableAutoAgent: true,
        },
      );

      expect(registry.adoptRecoveredRun).toHaveBeenCalledWith(expect.objectContaining({
        runId: 'run-recovered',
        sessionId: 'session-recovered',
      }));
      expect(terminalDurable).toHaveBeenCalledWith(
        'run-recovered',
        expect.objectContaining({ status: 'completed', event: expect.objectContaining({ type: 'run_completed' }) }),
        handle,
      );
      expect(registry.unregister).toHaveBeenCalledWith('run-recovered', handle);
    });

    it('forwards the durable goal recovery snapshot into the resumed AgentLoop', async () => {
      const snapshot = {
        contract: { goal: 'finish', verifyCommand: 'true', tokenBudget: 100, maxTurns: 2 },
        status: 'pending' as const,
        inactiveTurns: 0,
        completionRequested: false,
        swarmTokensUsed: 0,
        gateFailureCounts: { 1: 0, 2: 0 },
        verificationDegraded: false,
        turnsCompleted: 1,
        tokensUsed: 12,
        inputTokensUsed: 8,
        outputTokensUsed: 4,
        wallClockElapsedMs: 120,
      };
      const handle = { attach: vi.fn(async () => undefined) };
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        adoptRecoveredRun: vi.fn(() => handle),
        terminalDurable: vi.fn(async () => undefined),
        unregister: vi.fn(),
      };
      const durableOrchestrator = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      });
      await (durableOrchestrator as unknown as {
        runNormalMode(
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runId?: string; resumeExistingDurableRun?: boolean; disableAutoAgent?: boolean; goalRecoverySnapshot?: typeof snapshot },
        ): Promise<void>;
      }).runNormalMode(
        '恢复 goal',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-recovered-goal',
        {
          runId: 'run-recovered-goal',
          resumeExistingDurableRun: true,
          disableAutoAgent: true,
          goalRecoverySnapshot: snapshot,
        },
      );

      expect(lastAgentLoopConfig()).toEqual(expect.objectContaining({ goalRecoverySnapshot: snapshot }));
    });

    it('用户取消（AgentLoop 正常 resolve + agent_cancelled 事件）→ durable 终态记 cancelled 而非 completed（ai-review Important）', async () => {
      const terminalDurable = vi.fn(async () => undefined);
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        getDurableCheckpointState: vi.fn(() => undefined),
        terminalDurable,
        unregister: vi.fn(),
        startDurable: vi.fn(async () => ({ attach: vi.fn(async () => undefined) })),
      };
      const durableOrchestrator = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      });
      const run = durableOrchestrator as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runRegistration?: 'primary' | 'auxiliary'; disableAutoAgent?: boolean },
        ) => Promise<void>;
      };
      // 取消：run() 正常返回，但事件流里先经过 agent_cancelled（经 config.onEvent 注入）
      agentLoopProbe.onRun = () => {
        agentLoopProbe.lastConfig?.onEvent?.({ type: 'agent_cancelled', data: null });
      };

      await run.runNormalMode(
        'hello',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-durable-cancel',
        { runRegistration: 'primary', disableAutoAgent: true },
      );
      agentLoopProbe.onRun = undefined;

      expect(terminalDurable).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 'cancelled',
          reason: 'primary_run_cancelled',
          event: expect.objectContaining({ type: 'run_cancelled' }),
        }),
        expect.anything(),
      );
    });

    it('用户取消且已有 native checkpoint 时停靠为 user_stop，而不是终态 cancelled', async () => {
      const handle = { attach: vi.fn(async () => undefined) };
      const parkDurable = vi.fn(async () => undefined);
      const terminalDurable = vi.fn(async () => undefined);
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        getDurableCheckpointState: vi.fn(() => ({
          schemaVersion: 1,
          kind: 'native',
          sourceMessageId: 'message-1',
          provider: 'provider',
          model: 'model',
          workspace: { root: '/workspace', cwd: '/workspace', fingerprint: 'fp' },
          logicalOperationId: 'turn-1',
          operationId: 'model:turn-1',
          checkpointSequence: 1,
        })),
        parkDurable,
        terminalDurable,
        unregister: vi.fn(),
        startDurable: vi.fn(async () => handle),
      };
      const run = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      }) as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runRegistration?: 'primary' | 'auxiliary'; disableAutoAgent?: boolean },
        ) => Promise<void>;
      };
      agentLoopProbe.onRun = () => {
        agentLoopProbe.lastConfig?.onEvent?.({ type: 'agent_cancelled', data: null });
      };

      await run.runNormalMode(
        'hello',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-durable-park',
        { runRegistration: 'primary', disableAutoAgent: true },
      );
      agentLoopProbe.onRun = undefined;

      expect(parkDurable).toHaveBeenCalledWith(expect.any(String), { reason: 'user_stop' }, handle);
      expect(terminalDurable).not.toHaveBeenCalled();
      expect(registry.unregister).toHaveBeenCalledWith(expect.any(String), handle);
    });

    it.each([
      { label: 'auxiliary + parentRunId', runRegistration: 'auxiliary' as const, parentRunId: 'parent-run' },
      { label: 'auxiliary without parentRunId', runRegistration: 'auxiliary' as const },
      { label: 'primary with parentRunId', runRegistration: 'primary' as const, parentRunId: 'parent-run' },
    ])('用户取消且已有 native checkpoint 时 $label 走 terminalDurable，不停靠', async ({ runRegistration, parentRunId }) => {
      const handle = { attach: vi.fn(async () => undefined) };
      const parkDurable = vi.fn(async () => undefined);
      const terminalDurable = vi.fn(async () => undefined);
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        getDurableCheckpointState: vi.fn(() => ({
          schemaVersion: 1,
          kind: 'native',
          sourceMessageId: 'message-1',
          provider: 'provider',
          model: 'model',
          workspace: { root: '/workspace', cwd: '/workspace', fingerprint: 'fp' },
          logicalOperationId: 'turn-1',
          operationId: 'model:turn-1',
          checkpointSequence: 1,
        })),
        parkDurable,
        terminalDurable,
        unregister: vi.fn(),
        startDurable: vi.fn(async () => handle),
        startAuxiliary: vi.fn(() => handle),
        startAuxiliaryDurableChild: vi.fn(async () => handle),
      };
      const run = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      }) as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: {
            runRegistration?: 'primary' | 'auxiliary';
            parentRunId?: string;
            disableAutoAgent?: boolean;
          },
        ) => Promise<void>;
      };
      agentLoopProbe.onRun = () => {
        agentLoopProbe.lastConfig?.onEvent?.({ type: 'agent_cancelled', data: null });
      };
      try {
        await run.runNormalMode(
          'hello',
          () => undefined,
          { provider: 'openai', model: 'gpt-4o' },
          'session-auxiliary-cancel',
          {
            runRegistration,
            disableAutoAgent: true,
            ...(parentRunId ? { parentRunId } : {}),
          },
        );
      } finally {
        agentLoopProbe.onRun = undefined;
      }

      const auxiliary = runRegistration === 'auxiliary';
      expect(parkDurable).not.toHaveBeenCalled();
      expect(terminalDurable).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 'cancelled',
          reason: auxiliary ? 'auxiliary_run_cancelled' : 'primary_run_cancelled',
          event: expect.objectContaining({
            type: auxiliary ? 'auxiliary_run_cancelled' : 'run_cancelled',
            payload: expect.objectContaining(parentRunId ? { parentRunId } : {}),
          }),
        }),
        handle,
      );
    });

    it('停靠写库失败时退回 terminalDurable，编排器收尾仍把会话放开', async () => {
      const handle = { attach: vi.fn(async () => undefined) };
      const parkDurable = vi.fn(async () => {
        throw new Error('checkpoint write failed');
      });
      const terminalDurable = vi.fn(async () => undefined);
      const unregister = vi.fn();
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        getDurableCheckpointState: vi.fn(() => ({
          schemaVersion: 1,
          kind: 'native',
          sourceMessageId: 'message-1',
          provider: 'provider',
          model: 'model',
          workspace: { root: '/workspace', cwd: '/workspace', fingerprint: 'fp' },
          logicalOperationId: 'turn-1',
          operationId: 'model:turn-1',
          checkpointSequence: 1,
        })),
        parkDurable,
        terminalDurable,
        unregister,
        startDurable: vi.fn(async () => handle),
      };
      const durableOrchestrator = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      });
      const run = durableOrchestrator as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runRegistration?: 'primary' | 'auxiliary'; disableAutoAgent?: boolean },
        ) => Promise<void>;
      };
      agentLoopProbe.onRun = () => {
        agentLoopProbe.lastConfig?.onEvent?.({ type: 'agent_cancelled', data: null });
      };
      try {
        await expect(run.runNormalMode(
          'hello',
          () => undefined,
          { provider: 'openai', model: 'gpt-4o' },
          'session-park-failure',
          { runRegistration: 'primary', disableAutoAgent: true },
        )).resolves.toBeUndefined();
      } finally {
        agentLoopProbe.onRun = undefined;
      }

      expect(parkDurable).toHaveBeenCalledWith(expect.any(String), { reason: 'user_stop' }, handle);
      expect(terminalDurable).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 'cancelled',
          reason: 'primary_run_cancelled',
          event: expect.objectContaining({ type: 'run_cancelled' }),
        }),
        handle,
      );
      expect(unregister).toHaveBeenCalledWith(expect.any(String), handle);
      expect(durableOrchestrator.isProcessing()).toBe(false);
    });

    it('空最终回复转失败（正常 resolve + 终态 error 事件）→ durable 记 failed 而非 completed（ai-review Important 二轮）', async () => {
      const terminalDurable = vi.fn(async () => undefined);
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        terminalDurable,
        unregister: vi.fn(),
        startDurable: vi.fn(async () => ({ attach: vi.fn(async () => undefined) })),
      };
      const durableOrchestrator = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      });
      const run = durableOrchestrator as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runRegistration?: 'primary' | 'auxiliary'; disableAutoAgent?: boolean },
        ) => Promise<void>;
      };
      // runFinalizer 的形状：空最终回复 → 发终态 error（RUN_FAILED）后正常返回不抛
      agentLoopProbe.onRun = () => {
        agentLoopProbe.lastConfig?.onEvent?.({
          type: 'error',
          data: { message: '任务已结束，这一轮没有生成最终说明。', code: 'RUN_FAILED' },
        });
      };

      await run.runNormalMode(
        'hello',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-durable-empty-reply',
        { runRegistration: 'primary', disableAutoAgent: true },
      );
      agentLoopProbe.onRun = undefined;

      expect(terminalDurable).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 'failed',
          reason: 'primary_run_failed',
          event: expect.objectContaining({ type: 'run_failed' }),
        }),
        expect.anything(),
      );
    });

    it('durable 终态事件类型映射：run_completed/run_failed/run_cancelled + auxiliary_run_*，与 /api/run 主链既有命名一致（ai-review 三轮 Nit）', async () => {
      // 消费方排查结论（证据档 R2）：RunEventAppend.type 是开放字符串（无 schema 门）、
      // 恢复计划不读事件、/api/run 主链与 nativeRecoveryHost 早就在写同名事件——本测试
      // 钉住 finalizeDurableRun 的映射字面量，防未来改名与既有生产者/消费方静默分叉。
      const terminalDurable = vi.fn(async () => undefined);
      const registry = {
        hasDurableOwner: vi.fn(() => true),
        terminalDurable,
        unregister: vi.fn(),
        startDurable: vi.fn(async () => ({ attach: vi.fn(async () => undefined) })),
      };
      const run = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        runRegistry: registry as unknown as never,
      }) as unknown as {
        runNormalMode: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: { provider: string; model: string },
          sessionId: string,
          options?: { runRegistration?: 'primary' | 'auxiliary'; disableAutoAgent?: boolean },
        ) => Promise<void>;
      };
      // 正常完成（无取消、无终态错误）→ completed + run_completed
      agentLoopProbe.onRun = () => {
        agentLoopProbe.lastConfig?.onEvent?.({
          type: 'agent_complete',
          data: null,
        });
      };
      await run.runNormalMode(
        'hello',
        () => undefined,
        { provider: 'openai', model: 'gpt-4o' },
        'session-durable-completed-event',
        { runRegistration: 'primary', disableAutoAgent: true },
      );
      agentLoopProbe.onRun = undefined;
      expect(terminalDurable).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 'completed',
          reason: undefined,
          event: expect.objectContaining({ type: 'run_completed' }),
        }),
        expect.anything(),
      );
    });

    it('getWorkingDirectory 应该返回当前目录', () => {
      const dir = orchestrator.getWorkingDirectory();
      expect(dir).toBeTruthy();
    });

    it('将本轮 searchEnabled 传给新建的 AgentLoop', async () => {
      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: unknown,
          sessionId: string,
          executionContent: string | undefined,
          toolScope: unknown,
          executionIntent: unknown,
          options: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop(
        '不联网的本轮',
        mockOnEvent,
        { provider: 'deepseek', model: 'deepseek-chat' },
        'search-disabled-session',
        undefined,
        undefined,
        undefined,
        { mode: 'normal', searchEnabled: false, disableAutoAgent: true, systemInstructions: ['unattended-system-test'] },
      );

      expect(lastAgentLoopConfig()?.searchEnabled).toBe(false);
      expect(lastAgentLoopConfig()?.systemInstructions).toContain('unattended-system-test');
    });

    it('ADR-068 D4 无人值守轮识别：显式 unattended 或会话已标无人值守 → unattendedTurn=true；前台缺省 false', async () => {
      const run = (sessionId: string, options: AgentRunOptions) => (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: unknown,
          sessionId: string,
          executionContent: string | undefined,
          toolScope: unknown,
          executionIntent: unknown,
          options: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop('一轮', mockOnEvent, { provider: 'deepseek', model: 'deepseek-chat' }, sessionId, undefined, undefined, undefined, options);

      await run('foreground-session', { mode: 'normal', disableAutoAgent: true });
      expect(lastAgentLoopConfig()?.unattendedTurn).toBe(false);

      await run('loop-session', { mode: 'normal', disableAutoAgent: true, unattended: true });
      expect(lastAgentLoopConfig()?.unattendedTurn).toBe(true);

      const cronSid = `cron-${Math.random().toString(36).slice(2)}`;
      getPermissionModeManager().markUnattendedSession(cronSid);
      await run(cronSid, { mode: 'normal', disableAutoAgent: true });
      expect(lastAgentLoopConfig()?.unattendedTurn).toBe(true);
    });

    it('显式 effort 与 thinking 随本轮 config 进入 AgentLoop，且不被复杂度自动档覆盖', async () => {
      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: unknown,
          sessionId: string,
          executionContent: string | undefined,
          toolScope: unknown,
          executionIntent: unknown,
          options: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop(
        '设计完整架构、逐项实现并验证所有边界条件',
        mockOnEvent,
        { provider: 'deepseek', model: 'deepseek-chat' },
        'explicit-effort-session',
        undefined,
        undefined,
        undefined,
        { mode: 'normal', effortLevel: 'low', thinkingEnabled: false, disableAutoAgent: true },
      );

      expect(lastAgentLoopConfig()).toEqual(expect.objectContaining({
        effortLevel: 'low',
        thinkingEnabled: false,
      }));
    });

    it('后台 runContext workspace 等于前台当轮固化的项目根', async () => {
      const foregroundScope = createWorkspaceScope('foreground-project', [{
        sourceId: 'foreground-primary',
        path: '/tmp/foreground-project',
        role: 'primary',
        access: 'read_write',
      }]);
      orchestrator.setWorkingDirectory('/tmp/code-agent-test/work', { syncWorkspaceServices: false });
      orchestrator.setWorkspaceScopeAuthority(foregroundScope);

      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (event: AgentEvent) => void,
          modelConfig: unknown,
          sessionId: string,
          executionContent: string | undefined,
          toolScope: unknown,
          executionIntent: unknown,
          options: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop(
        '修改项目',
        mockOnEvent,
        { provider: 'deepseek', model: 'deepseek-chat' },
        'background-session',
        undefined,
        undefined,
        undefined,
        {
          mode: 'normal',
          runRegistration: 'auxiliary',
          runId: 'background-run',
        },
      );

      expect(lastAgentLoopConfig()?.workspaceScope).toBe(foregroundScope);
      expect(lastAgentLoopConfig()?.toolExecutor?.runContext?.workspace)
        .toBe(foregroundScope.primaryRoot);
    });

    it('语音形状的后台 run：workingDirectory=home、无 authority 时，写 home 文件不得判 approve（安全单 2026-08-09）', async () => {
      // 复刻 TaskManager.startBackgroundTask 对 orchestrator 做的三件事：
      // setSessionId + setWorkingDirectory(会话 cwd=$HOME) + 不设 workspaceScopeAuthority（语音链路不传）。
      // 假 home 用 CODE_AGENT_HOME 注入，workspaceAuthority 的 canonicalHomes 会把它当 home 拒掉。
      const fakeHome = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'voice-scope-home-'));
      const prevHome = process.env.CODE_AGENT_HOME;
      process.env.CODE_AGENT_HOME = fakeHome;
      try {
        orchestrator.setSessionId('voice-bg-session');
        orchestrator.setWorkingDirectory(fakeHome, { syncWorkspaceServices: false });
        await (orchestrator as unknown as {
          runStandardAgentLoop(
            content: string,
            onEvent: (event: AgentEvent) => void,
            modelConfig: unknown,
            sessionId: string,
            executionContent: string | undefined,
            toolScope: unknown,
            executionIntent: unknown,
            options: AgentRunOptions,
          ): Promise<void>;
        }).runStandardAgentLoop(
          '创建边界探针文件',
          mockOnEvent,
          { provider: 'deepseek', model: 'deepseek-chat' },
          'voice-bg-session',
          undefined,
          undefined,
          undefined,
          {
            mode: 'normal',
            runRegistration: 'auxiliary',
            runId: 'voice-bg-run',
            historyVisibility: 'meta',
            disableAutoAgent: true,
          },
        );
        const executor = lastAgentLoopConfig()?.toolExecutor as unknown as {
          runContext?: { workspace?: string; workspaceScope?: unknown };
          writeWorkspaceRoot?: string;
        } | undefined;
        expect(executor).toBeDefined();
        // 钉死安全单 §3 的 (a)/(b)：(a)=executor 无 runContext（回落 workingDirectory 当写边界）
        expect(executor?.runContext).toBeDefined();
        // 写边界判据（与 toolExecutor.execute 同一入口同一参数形状）：
        // 后台 run 写 home 下文件的分类结果不得是 approve
        const probe = nodePath.join(fakeHome, 'probe.txt');
        const classification = await resolveToolPermissionClassification({
          executionToolName: 'Write',
          policyToolName: 'Write',
          params: { file_path: probe, content: 'x' },
          policyForcesConfirmation: false,
          boundaryViolation: undefined,
          workingDirectory: fakeHome,
          workspaceRoot: executor?.writeWorkspaceRoot,
          permissionLevel: 'write',
          permStartTime: Date.now(),
          readOnlyForcesConfirmation: false,
          sessionPermissionMode: 'default',
        });
        expect(classification.decision).not.toBe('approve');
      } finally {
        if (prevHome === undefined) delete process.env.CODE_AGENT_HOME;
        else process.env.CODE_AGENT_HOME = prevHome;
        await nodeFs.rm(fakeHome, { recursive: true, force: true });
      }
    });

    it('真实语音入口链：voice → TaskManager（第 7 参缺省）→ createRunContext → ToolExecutor 时，home 写入不得判 approve', async () => {
      const fakeHome = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'voice-real-chain-home-'));
      const prevHome = process.env.CODE_AGENT_HOME;
      process.env.CODE_AGENT_HOME = fakeHome;
      const manager = new TaskManager({ maxConcurrentTasks: 1 });
      manager.initialize({ configService: mockConfigService, onAgentEvent: vi.fn() });
      voiceBackgroundChain.manager = manager;
      voiceBackgroundChain.session = {
        id: 'voice-real-chain-session',
        messages: [],
        workingDirectory: fakeHome,
      };
      const startBackgroundTask = vi.spyOn(manager, 'startBackgroundTask');
      const taskErrors: unknown[] = [];
      manager.on('event', (event) => {
        if (event.type === 'task_error') taskErrors.push(event.data);
      });
      agentLoopProbe.lastConfig = undefined;
      try {
        beginVoiceDispatch({
          neoSessionId: 'voice-real-chain-session',
          voiceSessionId: 'voice-real-chain-call',
          onWorkItem: vi.fn(),
          onWorkFailed: vi.fn(),
          onEndCall: vi.fn(),
          onWorkNarration: vi.fn(),
        });
        await dispatchVoiceIntent({
          kind: 'delegate_task',
          title: '创建边界探针文件',
          shortName: '边界探针',
          laneKey: 'voice-home-boundary',
          submissionKey: 'voice-home-boundary-turn',
          prompt: '创建边界探针文件',
        });
        // 后台任务从队列到 agent loop 起来有真实异步间隔，默认 1s 窗口在满负载下会假红
        await vi.waitFor(() => expect(startBackgroundTask).toHaveBeenCalledTimes(1), { timeout: 10000 });
        await vi.waitFor(() => {
          expect(taskErrors).toEqual([]);
          expect(lastAgentLoopConfig()?.toolExecutor).toBeDefined();
        }, { timeout: 10000 });

        // launchAdmittedRun 的真实调用刻意只传 6 个参数，workspaceScope（第 7 参）必须缺省。
        expect(startBackgroundTask.mock.calls[0]).toHaveLength(6);
        const executor = lastAgentLoopConfig()?.toolExecutor as unknown as {
          runContext?: { workspace?: string; workspaceScope?: unknown };
          writeWorkspaceRoot?: string;
        } | undefined;
        const probe = nodePath.join(fakeHome, 'boundary-probe.txt');
        const workspaceRoot = executor?.writeWorkspaceRoot;
        const classification = await resolveToolPermissionClassification({
          executionToolName: 'Write',
          policyToolName: 'Write',
          params: { file_path: probe, content: 'x' },
          policyForcesConfirmation: false,
          boundaryViolation: undefined,
          workingDirectory: fakeHome,
          workspaceRoot,
          permissionLevel: 'write',
          permStartTime: Date.now(),
          readOnlyForcesConfirmation: false,
          sessionPermissionMode: 'default',
        });

        // 主判据只锚真实执行入口喂给分类器的 workspaceRoot / decision，不能因其它异常而红。
        expect(executor?.runContext?.workspace).toBe(await nodeFs.realpath(fakeHome));
        expect(workspaceRoot).toBeUndefined();
        expect(classification.decision).toBe('ask');
      } finally {
        endVoiceDispatch();
        voiceBackgroundChain.manager = undefined;
        voiceBackgroundChain.session = undefined;
        if (prevHome === undefined) delete process.env.CODE_AGENT_HOME;
        else process.env.CODE_AGENT_HOME = prevHome;
        await nodeFs.rm(fakeHome, { recursive: true, force: true });
      }
    });
  });

  // --------------------------------------------------------------------------
  // Cancel Tests
  // --------------------------------------------------------------------------
  describe('取消任务', () => {
    it('cancel 在没有活动任务时不应抛错', async () => {
      await expect(orchestrator.cancel()).resolves.not.toThrow();
    });

    it('cancel 将 interrupt 窗口内的 pending steer 分别写入 durable queue', async () => {
      const firstAttachments = [makeAttachment('attachment-one', 'one.txt')];
      const secondAttachments = [makeAttachment('attachment-two', 'two.txt')];

      internals(orchestrator).isInterrupting = true;
      await orchestrator.interruptAndContinue(
        'first pending direction',
        firstAttachments,
        undefined,
        { workbench: { workingDirectory: '/workspace/one' } },
        'pending-one-id',
      );
      await orchestrator.interruptAndContinue(
        'second pending direction',
        secondAttachments,
        undefined,
        { workbench: { selectedSkillIds: ['skill-two'] } },
        'pending-two-id',
      );

      await orchestrator.cancel();

      expect(queuedInputMocks.enqueue.mock.calls.map(([input]) => input)).toEqual([
        {
          id: 'pending-one-id',
          sessionId: 'test-session-id',
          envelope: {
            content: 'first pending direction',
            clientMessageId: 'pending-one-id',
            sessionId: 'test-session-id',
            attachments: firstAttachments,
            context: { workingDirectory: '/workspace/one' },
          },
          now: undefined,
        },
        {
          id: 'pending-two-id',
          sessionId: 'test-session-id',
          envelope: {
            content: 'second pending direction',
            clientMessageId: 'pending-two-id',
            sessionId: 'test-session-id',
            attachments: secondAttachments,
            context: { selectedSkillIds: ['skill-two'] },
          },
          now: undefined,
        },
      ]);
      expect(internals(orchestrator).pendingSteerMessages).toHaveLength(0);
    });
  });

  describe('调整方向', () => {
    it('live steer 成功时返回 steered outcome', async () => {
      const steer = vi.fn().mockResolvedValue(undefined);
      internals(orchestrator).agentLoop = { steer };

      await expect(orchestrator.interruptAndContinue('new direction')).resolves.toEqual({
        outcome: 'steered',
      });
      expect(queuedInputMocks.enqueue).not.toHaveBeenCalled();
    });

    it('转向时作废打开的交互审批卡，之后再点允许不会执行', async () => {
      const steer = vi.fn(async () => {
        expect(perm(orchestrator).listPendingRequests()).toEqual([]);
      });
      internals(orchestrator).agentLoop = { steer };
      const pending = perm(orchestrator).requestPermission({
        type: 'file_delete',
        tool: 'Bash',
        sessionId: 'test-session-id',
        details: { command: 'rm b.txt' },
        forceConfirm: true,
      } as unknown as Parameters<PermissionInternals['requestPermission']>[0]);
      const [request] = perm(orchestrator).listPendingRequests();
      expect(request?.id).toBeTruthy();

      await orchestrator.interruptAndContinue('stop deleting');

      expect(steer).toHaveBeenCalledOnce();
      expect(mockOnEvent).toHaveBeenCalledWith(expect.objectContaining({
        type: 'permission_request',
        data: expect.objectContaining({
          id: request!.id,
          resolved: true,
          decision: 'superseded',
        }),
      }));
      expect(orchestrator.handlePermissionResponse(request!.id, 'allow')).toBe('unknown_request');
      await expect(pending).resolves.toEqual({ approved: false, denialSource: 'cancelled' });
    });

    it('live steer 在 run settled 后降级写入 durable queue 并返回 queued outcome', async () => {
      const steer = vi.fn().mockRejectedValue(new SteerRejectedError());
      internals(orchestrator).agentLoop = { steer };

      await expect(orchestrator.interruptAndContinue(
        'continue next turn',
        undefined,
        undefined,
        { workbench: { workingDirectory: '/workspace/late' } },
        'late-steer-id',
      )).resolves.toEqual({
        outcome: 'queued',
        queuedInputId: 'late-steer-id',
        code: 'RUN_SETTLED',
        message: '这条先排上了，手头这轮做完就做',
        acceptedPreferredAgentId: null,
      });
      expect(queuedInputMocks.enqueue).toHaveBeenCalledWith({
        id: 'late-steer-id',
        sessionId: 'test-session-id',
        envelope: {
          content: 'continue next turn',
          clientMessageId: 'late-steer-id',
          sessionId: 'test-session-id',
          attachments: undefined,
          context: { workingDirectory: '/workspace/late' },
        },
        now: undefined,
      });
    });

    it('传播 steer 持久化错误，并在失败后复位 interrupt 状态', async () => {
      const steer = vi.fn()
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValue(undefined);
      internals(orchestrator).agentLoop = { steer };

      await expect(orchestrator.interruptAndContinue('first direction')).rejects.toThrow('disk full');
      expect(mockOnEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'interrupt_complete' }));

      await expect(orchestrator.interruptAndContinue('second direction')).resolves.toEqual({ outcome: 'steered' });
      expect(steer).toHaveBeenCalledTimes(2);
      expect(internals(orchestrator).pendingSteerMessages).toHaveLength(0);
      expect(mockOnEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'interrupt_complete' }));
    });

    it('无 agentLoop 时发送当前消息自身并分别持久化 pending steer', async () => {
      const firstAttachments = [makeAttachment('attachment-one', 'one.txt')];
      const secondAttachments = [makeAttachment('attachment-two', 'two.txt')];
      const currentAttachments = [makeAttachment('attachment-current', 'current.txt')];
      const currentOptions: AgentRunOptions = { mode: 'normal' };
      const currentMetadata = { workbench: { workingDirectory: '/workspace/current' } };

      internals(orchestrator).isInterrupting = true;
      await orchestrator.interruptAndContinue(
        'first pending direction',
        firstAttachments,
        undefined,
        { workbench: { workingDirectory: '/workspace/one' } },
        'pending-one-id',
      );
      await orchestrator.interruptAndContinue(
        'second pending direction',
        secondAttachments,
        undefined,
        { workbench: { selectedSkillIds: ['skill-two'] } },
        'pending-two-id',
      );
      internals(orchestrator).isInterrupting = false;
      const sendMessage = vi.spyOn(orchestrator, 'sendMessage').mockResolvedValue(undefined);

      await orchestrator.interruptAndContinue(
        'current direction',
        currentAttachments,
        currentOptions,
        currentMetadata,
        'current-message-id',
      );

      expect(sendMessage).toHaveBeenCalledOnce();
      expect(sendMessage).toHaveBeenCalledWith(
        'current direction',
        currentAttachments,
        currentOptions,
        currentMetadata,
        'current-message-id',
      );
      expect(queuedInputMocks.enqueue.mock.calls.map(([input]) => input)).toEqual([
        {
          id: 'pending-one-id',
          sessionId: 'test-session-id',
          envelope: {
            content: 'first pending direction',
            clientMessageId: 'pending-one-id',
            sessionId: 'test-session-id',
            attachments: firstAttachments,
            context: { workingDirectory: '/workspace/one' },
          },
          now: undefined,
        },
        {
          id: 'pending-two-id',
          sessionId: 'test-session-id',
          envelope: {
            content: 'second pending direction',
            clientMessageId: 'pending-two-id',
            sessionId: 'test-session-id',
            attachments: secondAttachments,
            context: { selectedSkillIds: ['skill-two'] },
          },
          now: undefined,
        },
      ]);
      expect(internals(orchestrator).pendingSteerMessages).toHaveLength(0);
    });
  });

  // --------------------------------------------------------------------------
  // Permission Response Tests
  // --------------------------------------------------------------------------
  it.each([true, false])('delegate_task gates safe Bash only for explicit approval (requested=%s)', async (requested) => {
    const { executeDelegateTask, describeDelegateTaskResult } = await import('../../src/host/tools/modules/commandCenter/sessionCommandCenter');
    const { getSessionCommandCenter, resetSessionCommandCenterForTest } = await import('../../src/host/services/commandCenter/sessionCommandCenter');
    const sessionId = `delegate-confirm-${requested}`;
    const workspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'delegate-confirm-'));
    const workspaceScope = createWorkspaceScope(sessionId, [
      { sourceId: 'project', path: workspace, role: 'primary', access: 'read_write' },
    ]);
    const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: workspace });
    resetSessionCommandCenterForTest();
    resetTaskManager();
    const manager = getTaskManager();
    const events: AgentEvent[] = [];
    manager.initialize({ configService: mockConfigService, onAgentEvent: (_, event) => { events.push(event); } });
    voiceBackgroundChain.session = { id: sessionId, messages: [], workingDirectory: workspace };
    const ready = Promise.withResolvers<ToolExecutor>();
    const finish = Promise.withResolvers<void>();
    agentLoopProbe.onRun = async ({ toolExecutor }) => {
      ready.resolve(toolExecutor as ToolExecutor);
      await finish.promise;
    };
    try {
      expect(getPermissionModeManager().getModeForSession(sessionId)).toBe('default');
      const receipt = await executeDelegateTask({
        title: 'Show current directory', short_name: 'Current directory',
        prompt: requested ? '好，按你刚说的，先弹出批准卡，再由后台执行上面那条只读命令 pwd。' : 'Run pwd',
        lane_key: sessionId, submission_key: sessionId, ...(requested ? { confirm_before_run: true } : {}),
      }, {
        sessionId, workspaceScope, workingDir: workspace, abortSignal: new AbortController().signal,
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, emit: vi.fn(),
      } as Parameters<typeof executeDelegateTask>[1], async () => ({ allow: true }));
      expect(receipt.ok).toBe(true);
      if (!receipt.ok) return;
      expect(/每次需要权限的操作前.*审批卡|each action requiring permission.*approval card/.test(receipt.output)).toBe(requested);
      // The lane has not attempted Bash yet. Admission cannot guarantee a card.
      expect(events.some(event => event.type === 'permission_request')).toBe(false);
      if (requested) {
        expect(receipt.meta?.modelGuidance).toContain('不要承诺弹卡');
        const [task] = getSessionCommandCenter().list(sessionId);
        for (const outcome of ['started', 'queued', 'reused', 'already_running'] as const) {
          const zh = describeDelegateTaskResult({ outcome, task }, 'zh');
          const en = describeDelegateTaskResult({ outcome, task }, 'en');
          expect(zh).toContain('等你批准后再执行。交接回执不代表审批卡已生成。');
          expect(en).toContain('wait for your approval. This receipt does not confirm an approval card exists.');
          expect(zh).not.toMatch(/显示审批卡|弹出审批卡/);
          expect(en).not.toMatch(/show an approval card/i);
        }
      }
      const executor = await ready.promise;
      const execution = executor.execute('Bash', { command: 'pwd' }, { sessionId, currentToolCallId: 'pwd-call' });
      const card = () => events.find((event): event is Extract<AgentEvent, { type: 'permission_request' }> =>
        event.type === 'permission_request' && event.data.parentToolUseId === 'pwd-call')?.data;
      await vi.waitFor(() => expect(card() || dispatch.mock.calls.length).toBeTruthy());
      if (requested) {
        expect(dispatch).not.toHaveBeenCalled();
        expect(card()).toMatchObject({ tool: 'Bash', backgroundLane: true, forceConfirm: true });
        const runs = (manager as unknown as { backgroundRuns: Map<string, { orchestrator: AgentOrchestrator }> }).backgroundRuns;
        expect([...runs.values()][0].orchestrator.handlePermissionResponse(card()!.id, 'allow')).toBe('delivered');
      } else {
        expect(card()).toBeUndefined();
      }
      await expect(execution).resolves.toMatchObject({ success: true });
      expect(dispatch).toHaveBeenCalledTimes(1);
    } finally {
      resetSessionCommandCenterForTest();
      finish.resolve();
      agentLoopProbe.onRun = undefined;
      voiceBackgroundChain.session = undefined;
      resetTaskManager();
      dispatch.mockRestore();
      await nodeFs.rm(workspace, { recursive: true, force: true });
    }
  });

  // FB-3497：改向（interruptAndContinue）也作废同会话后台任务 run 还挂着的审批卡；
  // 之后同参数指纹的再次请求不出卡、按已取代收口；换参数的卡照常出但不再引用改向前那句话；
  // 下一条用户消息之后同参数重新出卡。后台 run 走真实 TaskManager + 真实 ToolExecutor（指纹由执行器算）。
  describe('改向作废后台任务审批与同指纹重问', () => {
    it('后台任务的待批卡被改向作废，同参数重问被拦下，换参数照常出卡且不引用改向前的话，新消息后同参数重新出卡', async () => {
      const sessionId = 'test-session-id';
      const workspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'steer-background-'));
      for (const n of [2, 3]) await nodeFs.writeFile(nodePath.join(workspace, `old-draft-${n}.txt`), `draft ${n}\n`);
      const anchorAt = Date.now() - 60_000;
      const anchor = { id: 'user-delete-drafts', role: 'user' as const, content: '把这个文件夹里的旧草稿一个个删掉，交给后台去做', timestamp: anchorAt };
      const database = vi.mocked(getDatabase);
      const databaseImpl = database.getMockImplementation();
      database.mockImplementation(() => ({
        getDb: queuedInputMocks.getDb,
        getSession: () => ({ id: sessionId, origin: { kind: 'manual' } }),
        getRecentMessages: () => [anchor],
        getMessageById: (_session: string, id: string) => (id === anchor.id ? anchor : null),
      }) as unknown as ReturnType<typeof getDatabase>);
      voiceBackgroundChain.session = { id: sessionId, messages: [], workingDirectory: workspace };
      orchestrator.setSessionId(sessionId);
      clearSteerSupersede(sessionId);
      getDenialRegistry().clearAll();
      const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'removed' });
      const events: AgentEvent[] = [];
      resetTaskManager();
      const manager = getTaskManager();
      manager.initialize({ configService: mockConfigService, onAgentEvent: (_session, event) => { events.push(event); } });
      const executorReady = Promise.withResolvers<ToolExecutor>();
      const finishBackground = Promise.withResolvers<void>();
      let backgroundEntered = false;
      agentLoopProbe.onRun = async ({ toolExecutor }) => {
        if (backgroundEntered) return; // 前台那一轮（新用户消息）不做事
        backgroundEntered = true;
        executorReady.resolve(toolExecutor as ToolExecutor);
        await finishBackground.promise;
      };
      const run = manager.startBackgroundTask('task-delete-drafts', sessionId, '逐个删除旧草稿', undefined, { mode: 'normal' });
      // 这套替身下 TaskManager 的事件落库链不登记审批属主，应答直接投给后台 run 自己的 orchestrator（TaskManager 路由的终点）。
      const backgroundOrchestrator = () => (manager as unknown as {
        backgroundRuns: Map<string, { orchestrator: AgentOrchestrator }>;
      }).backgroundRuns.get('task-delete-drafts')!.orchestrator;
      const requestsFor = (toolCallId: string) => events
        .filter((event): event is Extract<AgentEvent, { type: 'permission_request' }> => event.type === 'permission_request')
        .map((event) => event.data)
        .filter((request) => request.parentToolUseId === toolCallId);
      try {
        const executor = await executorReady.promise;
        const rm = (draft: number, toolCallId: string, description?: string) => executor.execute(
          'Bash',
          { command: `rm old-draft-${draft}.txt`, ...(description ? { description } : {}) },
          { sessionId, currentToolCallId: toolCallId, sourceMessageId: anchor.id },
        );

        const second = rm(2, 'call-rm-2');
        await vi.waitFor(() => expect(requestsFor('call-rm-2')).toHaveLength(1), { timeout: 10_000 });
        const [card] = requestsFor('call-rm-2');
        expect(card.resolved).toBeUndefined();
        expect(card.backgroundLane).toBe(true);
        expect(card.argsFingerprint).toEqual(expect.any(String));
        // 对照：改向之前，这张卡引用的是用户原话。
        expect(card.details.userRequest?.text).toBe(anchor.content);

        internals(orchestrator).agentLoop = { steer: vi.fn().mockResolvedValue(undefined) };
        await expect(orchestrator.interruptAndContinue('别删了')).resolves.toEqual({ outcome: 'steered' });

        // ① 改向作废后台任务 run 的待批卡。
        expect(requestsFor('call-rm-2')).toContainEqual(expect.objectContaining({ id: card.id, resolved: true, decision: 'superseded' }));
        await expect(second).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(manager.listPendingPermissionRequests()).toEqual([]);
        expect(manager.getBackgroundTaskState('task-delete-drafts')?.status).toBe('running');

        // ② 同参数再要：不出卡（没有未裁决的 permission_request），按已取代收口。
        await expect(rm(2, 'call-rm-2-again')).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(requestsFor('call-rm-2-again')).toEqual([expect.objectContaining({ resolved: true, decision: 'superseded' })]);
        expect(manager.listPendingPermissionRequests()).toEqual([]);
        // 真跑里模型重试时只把步骤说明换成「重试删除…」：参数指纹变了，命令和位置没变，仍是同一操作。
        await expect(rm(2, 'call-rm-2-retry', '重试删除第二个旧草稿')).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(requestsFor('call-rm-2-retry')).toEqual([expect.objectContaining({ resolved: true, decision: 'superseded' })]);
        expect(requestsFor('call-rm-2-retry')[0]?.argsFingerprint).not.toBe(card.argsFingerprint);
        expect(manager.listPendingPermissionRequests()).toEqual([]);

        // ② 换参数：照常出卡；③ 卡上不再把改向前那句话当「来自你的消息」。
        const third = rm(3, 'call-rm-3');
        await vi.waitFor(() => expect(requestsFor('call-rm-3')).toHaveLength(1), { timeout: 10_000 });
        const [thirdCard] = requestsFor('call-rm-3');
        expect(thirdCard.resolved).toBeUndefined();
        expect(thirdCard.details.userRequest).toBeUndefined();
        expect(backgroundOrchestrator().handlePermissionResponse(thirdCard.id, 'allow')).toBe('delivered');
        await expect(third).resolves.toMatchObject({ success: true });

        // ② 下一条用户消息到来后，同参数重新出卡。
        await orchestrator.sendMessage('还是删吧');
        const again = rm(2, 'call-rm-2-after-new-message');
        await vi.waitFor(() => expect(requestsFor('call-rm-2-after-new-message')).toHaveLength(1), { timeout: 10_000 });
        const [againCard] = requestsFor('call-rm-2-after-new-message');
        expect(againCard.resolved).toBeUndefined();
        expect(backgroundOrchestrator().handlePermissionResponse(againCard.id, 'allow')).toBe('delivered');
        await expect(again).resolves.toMatchObject({ success: true });
        expect(dispatch).toHaveBeenCalledTimes(2);
      } finally {
        finishBackground.resolve();
        await run;
        agentLoopProbe.onRun = undefined;
        voiceBackgroundChain.session = undefined;
        clearSteerSupersede(sessionId);
        resetTaskManager();
        dispatch.mockRestore();
        if (databaseImpl) database.mockImplementation(databaseImpl);
        await nodeFs.rm(workspace, { recursive: true, force: true });
      }
    });

    it('前台已结束时 interruptAndContinue 取消等审批的后台任务并记下指纹，同轮兄弟后台任务再要同一操作被拦下', async () => {
      const sessionId = 'session-idle-steer-sibling-bg';
      const workspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'neo-idle-steer-任务 '));
      const otherWorkspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'neo-idle-steer-other-'));
      for (const name of ['旧草稿2.md', '旧草稿3.md', '周报.md']) {
        await nodeFs.writeFile(nodePath.join(workspace, name), `content ${name}\n`);
      }
      await nodeFs.writeFile(nodePath.join(otherWorkspace, '旧草稿2.md'), 'other draft 2\n');
      const anchorAt = Date.now() - 60_000;
      const anchor = {
        id: 'user-idle-delete-drafts',
        role: 'user' as const,
        content: '帮我把这个文件夹里 5 个旧草稿一个个删掉，交给后台去做，每次只删一个文件。',
        timestamp: anchorAt,
      };
      const database = vi.mocked(getDatabase);
      const databaseImpl = database.getMockImplementation();
      database.mockImplementation(() => ({
        getDb: queuedInputMocks.getDb,
        getSession: () => ({ id: sessionId, origin: { kind: 'manual' }, workingDirectory: workspace }),
        getRecentMessages: () => [anchor],
        getMessageById: (_session: string, id: string) => (id === anchor.id ? anchor : null),
      }) as unknown as ReturnType<typeof getDatabase>);
      const events: AgentEvent[] = [];
      const awaitingToolExec = Promise.withResolvers<ToolExecutor>();
      const siblingToolExec = Promise.withResolvers<ToolExecutor>();
      const finishAwaiting = Promise.withResolvers<void>();
      const finishSibling = Promise.withResolvers<void>();
      const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'deleted' });

      resetTaskManager();
      const manager = getTaskManager();
      manager.initialize({
        configService: mockConfigService,
        onAgentEvent: (_session, event) => { events.push(event); },
      });
      voiceBackgroundChain.session = { id: sessionId, messages: [], workingDirectory: workspace };
      orchestrator.setSessionId(sessionId);
      clearSteerSupersede(sessionId);
      getDenialRegistry().clearAll();
      let entered = 0;
      agentLoopProbe.onRun = async ({ toolExecutor }) => {
        entered += 1;
        if (entered === 1) {
          awaitingToolExec.resolve(toolExecutor as ToolExecutor);
          await finishAwaiting.promise;
          return;
        }
        if (entered === 2) {
          siblingToolExec.resolve(toolExecutor as ToolExecutor);
          await finishSibling.promise;
        }
      };

      const awaitingRun = manager.startBackgroundTask('task-awaiting', sessionId, 'Delete drafts one by one', undefined, { mode: 'normal' });
      const siblingRun = manager.startBackgroundTask('task-sibling', sessionId, 'Sibling background worker', undefined, { mode: 'normal' });
      const requestsFor = (toolCallId: string) => events
        .filter((event): event is Extract<AgentEvent, { type: 'permission_request' }> =>
          event.type === 'permission_request' && event.data.parentToolUseId === toolCallId)
        .map((event) => event.data);
      const siblingOrchestrator = () => (manager as unknown as { backgroundRuns: Map<string, { orchestrator: AgentOrchestrator }> })
        .backgroundRuns.get('task-sibling')!.orchestrator;
      try {
        const [awaitingExec, siblingExec] = await Promise.all([awaitingToolExec.promise, siblingToolExec.promise]);
        const bashFrom = (exec: ToolExecutor, command: string, toolCallId: string, description?: string) => exec.execute(
          'Bash',
          { command, ...(description ? { description } : {}) },
          { sessionId, currentToolCallId: toolCallId, sourceMessageId: anchor.id },
        );
        const base6WithdrawnCommand = `cd "${workspace}" && rm -v 旧草稿2.md && test ! -e 旧草稿2.md && echo "旧草稿2.md 已确认删除"`;
        const base6SiblingRetryCommand = 'rm -v 旧草稿2.md';

        const pendingCard = bashFrom(awaitingExec, base6WithdrawnCommand, 'call-idle-rm-2', '删除旧草稿2');
        await vi.waitFor(() => expect(requestsFor('call-idle-rm-2')).toHaveLength(1), { timeout: 10_000 });
        const [card] = requestsFor('call-idle-rm-2');
        expect(card.details.userRequest?.text).toBe(anchor.content);

        // 前台已结束（无 agentLoop），不传 clientMessageId 直接 interruptAndContinue。
        await expect(orchestrator.interruptAndContinue('别删了')).resolves.toEqual({ outcome: 'steered' });
        finishAwaiting.resolve();
        await awaitingRun;

        expect(requestsFor('call-idle-rm-2')).toContainEqual(expect.objectContaining({ id: card.id, resolved: true, decision: 'superseded' }));
        await expect(pendingCard).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(manager.getBackgroundTaskState('task-sibling')?.status).toBe('running');

        // base6 真实形态：兄弟后台任务去掉显式 cd 与事后校验后重试删除同一文件，同样不出卡、按 superseded 收口。
        await expect(bashFrom(siblingExec, base6SiblingRetryCommand, 'call-sibling-base6-short'))
          .resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(requestsFor('call-sibling-base6-short')).toEqual([expect.objectContaining({ resolved: true, decision: 'superseded' })]);
        // 原样或只换 description 也拦下。
        await expect(bashFrom(siblingExec, base6WithdrawnCommand, 'call-sibling-rm-2-retry', '重试删除第二个旧草稿'))
          .resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(requestsFor('call-sibling-rm-2-retry')).toEqual([expect.objectContaining({ resolved: true, decision: 'superseded' })]);
        expect(manager.listPendingPermissionRequests()).toEqual([]);

        // 真正不同的目标：照常出卡，且不带改向前那句「来自你的消息」。
        const diffTarget = bashFrom(siblingExec, 'rm -v 旧草稿3.md', 'call-sibling-rm-3');
        await vi.waitFor(() => expect(requestsFor('call-sibling-rm-3')).toHaveLength(1), { timeout: 10_000 });
        const [diffTargetCard] = requestsFor('call-sibling-rm-3');
        expect(diffTargetCard.resolved).toBeUndefined();
        expect(diffTargetCard.details.userRequest).toBeUndefined();
        expect(siblingOrchestrator().handlePermissionResponse(diffTargetCard.id, 'allow')).toBe('delivered');
        await expect(diffTarget).resolves.toMatchObject({ success: true });

        // 同名文件但在不同目录：照常出卡。
        const otherDirOp = bashFrom(siblingExec, `cd "${otherWorkspace}" && rm -v 旧草稿2.md`, 'call-sibling-other-dir');
        await vi.waitFor(() => expect(requestsFor('call-sibling-other-dir')).toHaveLength(1), { timeout: 10_000 });
        const [otherDirCard] = requestsFor('call-sibling-other-dir');
        expect(otherDirCard.resolved).toBeUndefined();
        expect(siblingOrchestrator().handlePermissionResponse(otherDirCard.id, 'allow')).toBe('delivered');
        await expect(otherDirOp).resolves.toMatchObject({ success: true });

        // 真正不同的操作（混入 mv）：照常出卡。
        const diffOp = bashFrom(siblingExec, 'rm -v 旧草稿2.md && mv 周报.md 归档.md', 'call-sibling-diff-op');
        await vi.waitFor(() => expect(requestsFor('call-sibling-diff-op')).toHaveLength(1), { timeout: 10_000 });
        const [diffOpCard] = requestsFor('call-sibling-diff-op');
        expect(diffOpCard.resolved).toBeUndefined();
        expect(siblingOrchestrator().handlePermissionResponse(diffOpCard.id, 'allow')).toBe('delivered');
        await expect(diffOp).resolves.toMatchObject({ success: true });

        // 下一条用户消息后恢复出卡。
        await orchestrator.sendMessage('还是删吧');
        const afterNewMsg = bashFrom(siblingExec, base6SiblingRetryCommand, 'call-sibling-rm-2-after-new');
        await vi.waitFor(() => expect(requestsFor('call-sibling-rm-2-after-new')).toHaveLength(1), { timeout: 10_000 });
        const [againCard] = requestsFor('call-sibling-rm-2-after-new');
        expect(againCard.resolved).toBeUndefined();
        expect(siblingOrchestrator().handlePermissionResponse(againCard.id, 'allow')).toBe('delivered');
        await expect(afterNewMsg).resolves.toMatchObject({ success: true });
      } finally {
        finishAwaiting.resolve();
        finishSibling.resolve();
        await Promise.allSettled([awaitingRun, siblingRun]);
        agentLoopProbe.onRun = undefined;
        voiceBackgroundChain.session = undefined;
        clearSteerSupersede(sessionId);
        resetTaskManager();
        dispatch.mockRestore();
        if (databaseImpl) database.mockImplementation(databaseImpl);
        await nodeFs.rm(workspace, { recursive: true, force: true });
        await nodeFs.rm(otherWorkspace, { recursive: true, force: true });
      }
    });

    it('后台成员视图用户直发新指令清除旧撤回指纹并重新出卡，而模型 steer_task 与 background-wake 转发仍保留旧指纹', async () => {
      const sessionId = 'session-member-view-reauthorize';
      const workspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'steer-member-reauth-'));
      await nodeFs.writeFile(nodePath.join(workspace, 'old-draft-2.txt'), 'draft 2\n');
      const workspaceScope = createWorkspaceScope('member-reauth', [
        { sourceId: 'drafts', path: workspace, role: 'primary', access: 'read_write' },
      ]);
      const events: AgentEvent[] = [];
      const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'removed' });
      resetTaskManager();
      const manager = getTaskManager();
      manager.initialize({ configService: mockConfigService, onAgentEvent: (_session, event) => { events.push(event); } });
      const center = new SessionCommandCenter(manager, {
        projectTerminalResult: vi.fn(),
        wakeForegroundBrain: vi.fn(),
        persistMemberInput: vi.fn().mockResolvedValue(undefined),
      });
      voiceBackgroundChain.session = { id: sessionId, messages: [], workingDirectory: workspace };
      orchestrator.setSessionId(sessionId);
      clearSteerSupersede(sessionId);
      getDenialRegistry().clearAll();

      const executorReady = Promise.withResolvers<ToolExecutor>();
      const finishBackground = Promise.withResolvers<void>();
      const bgFinished = Promise.withResolvers<void>();
      manager.on('task_completed', () => bgFinished.resolve());
      manager.on('task_error', () => bgFinished.resolve());
      let backgroundEntered = false;
      agentLoopProbe.onRun = async ({ toolExecutor }) => {
        if (backgroundEntered) return;
        backgroundEntered = true;
        executorReady.resolve(toolExecutor as ToolExecutor);
        await finishBackground.promise;
      };

      const requestsFor = (toolCallId: string) => events
        .filter((event): event is Extract<AgentEvent, { type: 'permission_request' }> =>
          event.type === 'permission_request' && event.data.parentToolUseId === toolCallId)
        .map((event) => event.data);

      try {
        const spawned = await center.spawn({
          sessionId,
          title: '清理旧草稿',
          shortName: '清理草稿',
          laneKey: 'cleanup',
          submissionKey: 'cleanup',
          prompt: '逐个删除旧草稿',
          workspaceScope,
          options: { mode: 'normal' },
        });
        expect(spawned.outcome).toBe('started');
        if (spawned.outcome !== 'started') throw new Error('expected started');
        const taskId = spawned.task.id;
        const executor = await executorReady.promise;
        const bgOrchestrator = (manager as unknown as {
          backgroundRuns: Map<string, { orchestrator: AgentOrchestrator }>;
        }).backgroundRuns.get(taskId)!.orchestrator;
        const rmDraft2 = (toolCallId: string) => executor.execute(
          'Bash',
          { command: 'rm old-draft-2.txt' },
          { sessionId, currentToolCallId: toolCallId },
        );

        const pending = rmDraft2('call-member-rm-2');
        await vi.waitFor(() => expect(requestsFor('call-member-rm-2')).toHaveLength(1), { timeout: 10_000 });
        const [card] = requestsFor('call-member-rm-2');

        // 用户前台改向「别删了」：作废待批卡并记下指纹。
        internals(orchestrator).agentLoop = { steer: vi.fn().mockResolvedValue(undefined) };
        await expect(orchestrator.interruptAndContinue('别删了')).resolves.toEqual({ outcome: 'steered' });
        expect(requestsFor('call-member-rm-2')).toContainEqual(expect.objectContaining({ id: card.id, resolved: true, decision: 'superseded' }));
        await expect(pending).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });

        // 模型通过 steer_task 转发给后台任务（带 relayedInput）：保留旧指纹，同操作重试仍被拦下。
        internals(bgOrchestrator).agentLoop = { steer: vi.fn().mockResolvedValue(undefined) };
        await expect(center.steer(sessionId, taskId, '停止删除旧草稿')).resolves.toMatchObject({ outcome: 'resolved' });
        await expect(rmDraft2('call-after-model-relay')).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(requestsFor('call-after-model-relay')).toEqual([expect.objectContaining({ resolved: true, decision: 'superseded' })]);

        // 前台收到后台完成唤醒（relayedInput: background-wake）不是用户原话：不擦除旧指纹。
        await orchestrator.sendMessage('后台任务已完成汇报', undefined, { mode: 'normal' }, {
          relayedInput: { source: 'background-wake', taskId: 'other-bg-task' },
        });
        expect(hasActiveSteerSupersede(sessionId)).toBe(true);
        await expect(rmDraft2('call-after-bg-wake')).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });
        expect(requestsFor('call-after-bg-wake')).toEqual([expect.objectContaining({ resolved: true, decision: 'superseded' })]);

        // 用户在后台成员视图亲手发「还是删吧」（origin:'user'，无 relayedInput）：清除旧指纹，重新出审批卡。
        await expect(center.steer(sessionId, taskId, '还是删吧', {
          origin: 'user',
          mode: 'redirect',
          memberName: '清理草稿',
        })).resolves.toMatchObject({ outcome: 'resolved' });
        const reauthorized = rmDraft2('call-after-member-user-steer');
        await vi.waitFor(() => expect(requestsFor('call-after-member-user-steer')).toHaveLength(1), { timeout: 10_000 });
        const [reauthCard] = requestsFor('call-after-member-user-steer');
        expect(reauthCard.resolved).toBeUndefined();
        expect(bgOrchestrator.handlePermissionResponse(reauthCard.id, 'allow')).toBe('delivered');
        await expect(reauthorized).resolves.toMatchObject({ success: true });
      } finally {
        center.dispose();
        finishBackground.resolve();
        await Promise.race([bgFinished.promise, new Promise((resolve) => setTimeout(resolve, 200))]);
        agentLoopProbe.onRun = undefined;
        voiceBackgroundChain.session = undefined;
        clearSteerSupersede(sessionId);
        resetTaskManager();
        dispatch.mockRestore();
        await nodeFs.rm(workspace, { recursive: true, force: true });
      }
    });

    it('后台改向排队中（pendingSteerMessages）落入的用户成员视图指令同样清除旧撤回指纹并重新出卡', async () => {
      const sessionId = 'session-member-view-queued-reauthorize';
      const workspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'steer-member-queued-'));
      await nodeFs.writeFile(nodePath.join(workspace, 'old-draft-2.txt'), 'draft 2\n');
      const workspaceScope = createWorkspaceScope('member-queued-reauth', [
        { sourceId: 'drafts', path: workspace, role: 'primary', access: 'read_write' },
      ]);
      const events: AgentEvent[] = [];
      const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'removed' });
      resetTaskManager();
      const manager = getTaskManager();
      manager.initialize({ configService: mockConfigService, onAgentEvent: (_session, event) => { events.push(event); } });
      const center = new SessionCommandCenter(manager, {
        projectTerminalResult: vi.fn(),
        wakeForegroundBrain: vi.fn(),
        persistMemberInput: vi.fn().mockResolvedValue(undefined),
      });
      voiceBackgroundChain.session = { id: sessionId, messages: [], workingDirectory: workspace };
      orchestrator.setSessionId(sessionId);
      clearSteerSupersede(sessionId);
      getDenialRegistry().clearAll();

      const executorReady = Promise.withResolvers<ToolExecutor>();
      const finishBackground = Promise.withResolvers<void>();
      const bgFinished = Promise.withResolvers<void>();
      manager.on('task_completed', () => bgFinished.resolve());
      manager.on('task_error', () => bgFinished.resolve());
      let backgroundEntered = false;
      agentLoopProbe.onRun = async ({ toolExecutor }) => {
        if (backgroundEntered) return;
        backgroundEntered = true;
        executorReady.resolve(toolExecutor as ToolExecutor);
        await finishBackground.promise;
      };

      const requestsFor = (toolCallId: string) => events
        .filter((event): event is Extract<AgentEvent, { type: 'permission_request' }> =>
          event.type === 'permission_request' && event.data.parentToolUseId === toolCallId)
        .map((event) => event.data);

      try {
        const spawned = await center.spawn({
          sessionId,
          title: '清理旧草稿',
          shortName: '清理草稿',
          laneKey: 'cleanup-queued',
          submissionKey: 'cleanup-queued',
          prompt: '逐个删除旧草稿',
          workspaceScope,
          options: { mode: 'normal' },
        });
        expect(spawned.outcome).toBe('started');
        if (spawned.outcome !== 'started') throw new Error('expected started');
        const taskId = spawned.task.id;
        const executor = await executorReady.promise;
        const bgOrchestrator = (manager as unknown as {
          backgroundRuns: Map<string, { orchestrator: AgentOrchestrator }>;
        }).backgroundRuns.get(taskId)!.orchestrator;
        const rmDraft2 = (toolCallId: string) => executor.execute(
          'Bash',
          { command: 'rm old-draft-2.txt' },
          { sessionId, currentToolCallId: toolCallId },
        );

        const pending = rmDraft2('call-queued-rm-2');
        await vi.waitFor(() => expect(requestsFor('call-queued-rm-2')).toHaveLength(1), { timeout: 10_000 });

        internals(orchestrator).agentLoop = { steer: vi.fn().mockResolvedValue(undefined) };
        await expect(orchestrator.interruptAndContinue('别删了')).resolves.toEqual({ outcome: 'steered' });
        await expect(pending).resolves.toMatchObject({ success: false, metadata: { denialSource: 'cancelled' } });

        // 第一条模型转发 steer_task 卡在 steer 上（isInterrupting=true），用户紧接着在成员视图发「还是删吧」落入 pendingSteerMessages。
        const firstSteerEntered = Promise.withResolvers<void>();
        const releaseFirstSteer = Promise.withResolvers<void>();
        let steerCalls = 0;
        internals(bgOrchestrator).agentLoop = {
          steer: vi.fn().mockImplementation(async () => {
            steerCalls += 1;
            if (steerCalls === 1) {
              firstSteerEntered.resolve();
              await releaseFirstSteer.promise;
            }
          }),
        };

        const relayPromise = center.steer(sessionId, taskId, '停止删除旧草稿');
        await firstSteerEntered.promise;
        const userQueuedPromise = center.steer(sessionId, taskId, '还是删吧', {
          origin: 'user',
          mode: 'supplement',
          memberName: '清理草稿',
        });
        await expect(userQueuedPromise).resolves.toMatchObject({ outcome: 'resolved' });
        releaseFirstSteer.resolve();
        await expect(relayPromise).resolves.toMatchObject({ outcome: 'resolved' });
        expect(steerCalls).toBe(2);

        // 排队的成员视图用户指令已在 pendingSteerMessages 循环（agentOrchestrator.ts:442）中处理：旧指纹已清除，同操作重新出卡。
        const reauthorized = rmDraft2('call-after-queued-user-steer');
        await vi.waitFor(() => expect(requestsFor('call-after-queued-user-steer')).toHaveLength(1), { timeout: 10_000 });
        const [reauthCard] = requestsFor('call-after-queued-user-steer');
        expect(reauthCard.resolved).toBeUndefined();
        expect(bgOrchestrator.handlePermissionResponse(reauthCard.id, 'allow')).toBe('delivered');
        await expect(reauthorized).resolves.toMatchObject({ success: true });
      } finally {
        center.dispose();
        finishBackground.resolve();
        await Promise.race([bgFinished.promise, new Promise((resolve) => setTimeout(resolve, 200))]);
        agentLoopProbe.onRun = undefined;
        voiceBackgroundChain.session = undefined;
        clearSteerSupersede(sessionId);
        resetTaskManager();
        dispatch.mockRestore();
        await nodeFs.rm(workspace, { recursive: true, force: true });
      }
    });
  });

  describe('权限响应处理', () => {
    /** 汇总所有 mock logger 的 warn 调用（模块级 logger 抓不到具体实例，扫全量）。 */
    const collectWarns = (): string =>
      loggerMocks.instances
        .flatMap((instance) => instance.warn.mock.calls.map((call) => JSON.stringify(call)))
        .join('|');

    it('handlePermissionResponse 对不存在的请求不应抛错', () => {
      expect(() => {
        orchestrator.handlePermissionResponse('nonexistent-id', 'allow');
      }).not.toThrow();
    });

    // 2026-07-26 真机：用户点了「允许」，60s 交互门已经超时把条目删了，这一击落进
    // `if (!pending) return` —— 两端都不可见，用户只看到「失败」，日志里一个字都没有。
    // 丢弃分支必须留痕并指名道姓，否则这类现场根本无从查起。
    it('迟到/未知的审批响应被丢弃时必须留痕（不能静默 return）', () => {
      // 模块级 logger 是 import 期建的，抓不到具体那一个——扫所有 createLogger 产出的
      // warn 调用即可，判据是「这条丢弃有没有被写出来、写没写清是谁」。
      orchestrator.handlePermissionResponse('expired-req-id', 'allow');

      const blob = collectWarns();
      expect(blob).toContain('expired-req-id');
      expect(blob.toLowerCase()).toContain('dropped');
    });
  });

  // --------------------------------------------------------------------------
  // Planning Service Tests
  // --------------------------------------------------------------------------
  describe('规划服务', () => {
    it('setPlanningService 应该设置规划服务', () => {
      const mockPlanningService = {} as unknown;
      expect(() => {
        orchestrator.setPlanningService(mockPlanningService as never);
      }).not.toThrow();
    });
  });

  // --------------------------------------------------------------------------
  // Delegate 模式 / Plan 审批开关
  // --------------------------------------------------------------------------
  describe('委托模式与计划审批开关', () => {
    it('无人值守入口（disableAutoAgent）不被 delegate 模式改道进自动委派', () => {
      const decide = (needsAutoAgent: boolean, options?: AgentRunOptions) =>
        (orchestrator as unknown as {
          shouldForceDelegateAutoAgent(n: boolean, o?: AgentRunOptions): boolean;
        }).shouldForceDelegateAutoAgent(needsAutoAgent, options);
      orchestrator.setDelegateMode(true);
      try {
        expect(decide(false, { mode: 'normal' } as AgentRunOptions)).toBe(true);
        expect(decide(false, { mode: 'normal', disableAutoAgent: true } as AgentRunOptions)).toBe(false);
        expect(decide(true, { mode: 'normal' } as AgentRunOptions)).toBe(false);
      } finally {
        orchestrator.setDelegateMode(false);
      }
      expect(decide(false, { mode: 'normal' } as AgentRunOptions)).toBe(false);
    });

    it('delegate 模式默认关闭，可切换', () => {
      expect(orchestrator.isDelegateMode()).toBe(false);
      orchestrator.setDelegateMode(true);
      expect(orchestrator.isDelegateMode()).toBe(true);
      orchestrator.setDelegateMode(false);
      expect(orchestrator.isDelegateMode()).toBe(false);
    });

    it('计划审批默认不要求，可切换', () => {
      expect(orchestrator.isRequirePlanApproval()).toBe(false);
      orchestrator.setRequirePlanApproval(true);
      expect(orchestrator.isRequirePlanApproval()).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // isProcessing
  // --------------------------------------------------------------------------
  describe('isProcessing', () => {
    it('无活动 agentLoop / research 时返回 false', () => {
      expect(orchestrator.isProcessing()).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 默认工作目录标记
  // --------------------------------------------------------------------------
  describe('默认工作目录标记', () => {
    it('初始使用默认目录，setWorkingDirectory 后翻转为 false', () => {
      expect(orchestrator.isUsingDefaultWorkingDirectory()).toBe(true);
      orchestrator.setWorkingDirectory('/test/explicit/dir');
      expect(orchestrator.isUsingDefaultWorkingDirectory()).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 调研用户设置（部分合并）
  // --------------------------------------------------------------------------
  describe('调研用户设置', () => {
    it('setResearchUserSettings 浅合并，不覆盖未传字段', () => {
      orchestrator.setResearchUserSettings({ searchEngine: 'tavily' } as never);
      orchestrator.setResearchUserSettings({ maxResults: 5 } as never);
      const settings = orchestrator.getResearchUserSettings() as Record<string, unknown>;
      expect(settings.searchEngine).toBe('tavily'); // 第一次的值保留
      expect(settings.maxResults).toBe(5);
    });

    it('getResearchUserSettings 返回副本，外部修改不污染内部', () => {
      orchestrator.setResearchUserSettings({ searchEngine: 'tavily' } as never);
      const snapshot = orchestrator.getResearchUserSettings() as Record<string, unknown>;
      snapshot.searchEngine = 'mutated';
      expect((orchestrator.getResearchUserSettings() as Record<string, unknown>).searchEngine).toBe('tavily');
    });
  });

  // --------------------------------------------------------------------------
  // 消息状态防御性拷贝
  // --------------------------------------------------------------------------
  describe('消息状态防御性拷贝', () => {
    it('setMessages 存入副本，外部修改源数组不影响内部', () => {
      const source = [makeMessage('m1', 'user', 'hello')];
      orchestrator.setMessages(source);
      source.push(makeMessage('m2', 'user', 'injected'));
      expect(orchestrator.getMessages()).toHaveLength(1);
    });

    it('getMessages 返回副本，修改返回值不影响内部', () => {
      orchestrator.setMessages([makeMessage('m1', 'user', 'hello')]);
      const returned = orchestrator.getMessages();
      returned.push(makeMessage('m2', 'user', 'injected'));
      expect(orchestrator.getMessages()).toHaveLength(1);
    });
  });

  // --------------------------------------------------------------------------
  // 权限响应：resolve 并清除挂起项
  // --------------------------------------------------------------------------
  describe('权限响应解除挂起', () => {
    it('handlePermissionResponse 对已登记的挂起项 resolve 并从队列移除', () => {
      const resolve = vi.fn();
      perm(orchestrator).pendingPermissions.set('req-1', { resolve });
      orchestrator.handlePermissionResponse('req-1', 'allow');
      expect(resolve).toHaveBeenCalledWith('allow', undefined, undefined);
      expect(perm(orchestrator).pendingPermissions.has('req-1')).toBe(false);
    });

    it('host 快照只返回仍有 resolver 的完整审批请求副本', () => {
      const request: PermissionRequest = {
        id: 'req-snapshot',
        sessionId: 'session-1',
        type: 'file_write',
        tool: 'Write',
        details: { path: '/tmp/probe.md' },
        timestamp: 100,
      };
      perm(orchestrator).pendingPermissions.set(request.id, { resolve: vi.fn(), request });

      const snapshot = perm(orchestrator).listPendingRequests();
      expect(snapshot).toEqual([request]);
      snapshot[0].details.path = '/tmp/mutated.md';
      expect((perm(orchestrator).pendingPermissions.get(request.id)?.request as PermissionRequest).details.path)
        .toBe('/tmp/probe.md');

      orchestrator.handlePermissionResponse(request.id, 'deny');
      expect(perm(orchestrator).listPendingRequests()).toEqual([]);
    });
  });

  // --------------------------------------------------------------------------
  // applyHistoryVisibility（private）
  // --------------------------------------------------------------------------
  describe('applyHistoryVisibility', () => {
    it('historyVisibility=meta 时标记 isMeta 并兜底 source=system', () => {
      const message = makeMessage('m1', 'user', 'x');
      const out = internals(orchestrator).applyHistoryVisibility(message, { historyVisibility: 'meta' });
      expect(out.isMeta).toBe(true);
      expect(out.source).toBe('system');
    });

    it('meta 时已有 source 不被覆盖', () => {
      const message: Message = { ...makeMessage('m1', 'user', 'x'), source: 'user' };
      const out = internals(orchestrator).applyHistoryVisibility(message, { historyVisibility: 'meta' });
      expect(out.source).toBe('user');
    });

    it('非 meta 时消息原样返回，不加 isMeta', () => {
      const message = makeMessage('m1', 'user', 'x');
      const out = internals(orchestrator).applyHistoryVisibility(message, { historyVisibility: 'normal' });
      expect(out.isMeta).toBeUndefined();
    });
  });

  // --------------------------------------------------------------------------
  // resolveExplicitAgentRouting（private）—— 未知 id 优雅兜底
  // --------------------------------------------------------------------------
  describe('resolveExplicitAgentRouting', () => {
    it('未知 agentId 不抛错，返回 null（回落到自动路由）', () => {
      const result = internals(orchestrator).resolveExplicitAgentRouting('__nonexistent_agent_xyz__');
      expect(result).toBeNull();
    });
  });

  // --------------------------------------------------------------------------
  // resolveTurnRouting（private）—— 显式选择的 requestedAgentId 必须保留，
  // 静默兜底（`?? resolveAgentRouting`）改为可判定的降级信号来源
  // --------------------------------------------------------------------------
  describe('resolveTurnRouting', () => {
    it('显式命中 → resolution 来自显式选择且 requestedAgentId 保留', async () => {
      const out = await internals(orchestrator).resolveTurnRouting('随便看看代码', undefined, 'explore');
      expect(out.requestedAgentId).toBe('explore');
      expect(out.resolution?.agent.id).toBe('explore');
    });

    it('显式解析失败 → requestedAgentId 保留（降级不再静默）', async () => {
      const out = await internals(orchestrator).resolveTurnRouting('hello', undefined, '__nonexistent_agent_xyz__');
      expect(out.requestedAgentId).toBe('__nonexistent_agent_xyz__');
      // 自动路由兜底：命中与否都不允许丢失 requestedAgentId
      expect(out.resolution?.agent.id).not.toBe('__nonexistent_agent_xyz__');
    });

    it('无显式选择 → requestedAgentId 不出现', async () => {
      const out = await internals(orchestrator).resolveTurnRouting('hello', undefined, undefined);
      expect(out.requestedAgentId).toBeUndefined();
    });

    it('agentOverrideId 带空白 → 规整后不产生假降级（requestedAgentId === 实际 agent id）', async () => {
      const out = await internals(orchestrator).resolveTurnRouting('看代码', undefined, '  explore  ');
      expect(out.requestedAgentId).toBe('explore');
      expect(out.resolution?.agent.id).toBe('explore');
    });

    it('agentOverrideId 全空白 → 视同无显式选择', async () => {
      const out = await internals(orchestrator).resolveTurnRouting('hello', undefined, '   ');
      expect(out.requestedAgentId).toBeUndefined();
    });
  });

  // --------------------------------------------------------------------------
  // B2: 无人值守审批停车挂起
  // --------------------------------------------------------------------------
  describe('B2 无人值守审批停车挂起', () => {
    // WHERE status='pending' 守卫 + changes 语义的内存版 fake，忠实映射真 repo 裁决口。
    // 真 SQL 语义另在 PendingApprovalRepository.test.ts 覆盖。
    function makeFakeRepo() {
      const rows = new Map<string, { status: string; kind: string; feedback: string | null }>();
      const insert = vi.fn((input: { id: string; kind: string }) => {
        rows.set(input.id, { status: 'pending', kind: input.kind, feedback: null });
      });
      const resolve = vi.fn((input: { id: string; status: string; feedback: string | null }) => {
        const row = rows.get(input.id);
        if (!row || row.status !== 'pending') return 0;
        row.status = input.status;
        row.feedback = input.feedback;
        return 1;
      });
      const markPendingAsOrphaned = vi.fn((kind: string) => {
        const orphaned: Array<{ id: string; kind: string }> = [];
        for (const [id, row] of rows) {
          if (row.kind === kind && row.status === 'pending') {
            row.status = 'orphaned';
            orphaned.push({ id, kind });
          }
        }
        return orphaned;
      });
      const repo = { insert, resolve, markPendingAsOrphaned } as unknown as PendingApprovalRepository;
      return { repo, insert, resolve, markPendingAsOrphaned, rows };
    }

    let fake: ReturnType<typeof makeFakeRepo>;
    let parkedOrch: AgentOrchestrator;
    let unattendedSid: string;

    beforeEach(() => {
      fake = makeFakeRepo();
      parkedOrch = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
        pendingApprovalRepo: fake.repo,
      });
      unattendedSid = `unattended-${Math.random().toString(36).slice(2)}`;
      getPermissionModeManager().markUnattendedSession(unattendedSid);
    });

    const parkRequest = (sessionId: string) =>
      perm(parkedOrch).requestPermission({
        type: 'command',
        tool: 'bash',
        sessionId,
        details: { command: 'echo external' },
      });

    // 短暂等待，确认 promise 未被 resolve（仍在停车）。
    const isStillPending = async (p: Promise<PermissionAskResult>) => {
      const sentinel = Symbol('pending');
      const race = await Promise.race([p, Promise.resolve(sentinel)]);
      return race === sentinel;
    };

    it('无人值守：审批停车挂起而非 60s deny（写 pending_approvals + 内存登记 parked）', async () => {
      const promise = parkRequest(unattendedSid);
      expect(await isStillPending(promise)).toBe(true);
      expect(fake.insert).toHaveBeenCalledTimes(1);
      expect(fake.insert.mock.calls[0][0]).toMatchObject({ kind: 'tool_approval' });
      const requestId = fake.insert.mock.calls[0][0].id as string;
      const entry = perm(parkedOrch).pendingPermissions.get(requestId);
      expect(entry?.parked).toBe(true);
      // 收尾避免悬挂 promise
      internals(parkedOrch).resolveParkedApproval(requestId, 'deny');
      expect((await promise).approved).toBe(false);
    });

    // 2026-07-26 真机：语音派的 run 在通话结束后才请求审批 → 60s 必然超时自动拒绝，
    // 而迟到的点击又落进静默丢弃分支，用户只看到「失败」且毫无线索。
    // D4 抬严的立论就是「通话姿态等于无人值守」，那审批也不能要求 60 秒内点一下。
    // 判据是「有没有真的停车」（写 pending_approvals + promise 不 resolve），不是有没有打日志。
    it('语音态：审批同样停车挂起，不走 60s deny', async () => {
      const voiceSid = `voice-${Math.random().toString(36).slice(2)}`;
      getPermissionModeManager().markLiveVoiceSession(voiceSid, 'run:voice-work-1');

      const promise = parkRequest(voiceSid);

      expect(await isStillPending(promise)).toBe(true);
      expect(fake.insert).toHaveBeenCalledTimes(1);
      const requestId = fake.insert.mock.calls[0][0].id as string;
      expect(perm(parkedOrch).pendingPermissions.get(requestId)?.parked).toBe(true);

      internals(parkedOrch).resolveParkedApproval(requestId, 'deny');
      expect((await promise).approved).toBe(false);
      getPermissionModeManager().clearLiveVoiceSession(voiceSid, 'run:voice-work-1');
    });

    it('语音 run 落地后恢复交互审批路径（停车不是永久的）', async () => {
      const voiceSid = `voice-${Math.random().toString(36).slice(2)}`;
      getPermissionModeManager().markLiveVoiceSession(voiceSid, 'run:voice-work-1');
      getPermissionModeManager().clearLiveVoiceSession(voiceSid, 'run:voice-work-1');

      const promise = perm(parkedOrch).requestPermission({
        type: 'command',
        tool: 'bash',
        sessionId: voiceSid,
        details: { command: 'echo x' },
      });

      expect(fake.insert).not.toHaveBeenCalled();
      perm(parkedOrch).pendingPermissions.get([...perm(parkedOrch).pendingPermissions.keys()][0])?.resolve('deny');
      expect((await promise).approved).toBe(false);
    });

    it('有人值守：走交互审批，不写 pending_approvals', async () => {
      const attendedSid = `attended-${Math.random().toString(36).slice(2)}`;
      const promise = perm(parkedOrch).requestPermission({
        type: 'command',
        tool: 'bash',
        sessionId: attendedSid,
        details: { command: 'echo hi' },
      });
      expect(await isStillPending(promise)).toBe(true);
      expect(fake.insert).not.toHaveBeenCalled();
      const requestId = [...perm(parkedOrch).pendingPermissions.keys()][0];
      const entry = perm(parkedOrch).pendingPermissions.get(requestId);
      expect(entry?.parked).toBeFalsy();
      parkedOrch.handlePermissionResponse(requestId, 'allow');
      expect((await promise).approved).toBe(true);
    });

    it('双口竞态：以 repo changes 为唯一裁决，第二口静默 no-op（不二次 resolve）', async () => {
      const promise = parkRequest(unattendedSid);
      await isStillPending(promise);
      const requestId = fake.insert.mock.calls[0][0].id as string;

      // 第一口：批准 → repo changes=1，赢裁决
      parkedOrch.handlePermissionResponse(requestId, 'allow');
      expect((await promise).approved).toBe(true);
      expect(fake.rows.get(requestId)?.status).toBe('approved');

      // 第二口（抢答后到达）：即便手动残留一个内存项，repo changes=0 也不得二次 resolve
      const secondResolve = vi.fn();
      perm(parkedOrch).pendingPermissions.set(requestId, {
        resolve: secondResolve,
        parked: true,
        request: { sessionId: unattendedSid },
      });
      internals(parkedOrch).resolveParkedApproval(requestId, 'deny');
      expect(secondResolve).not.toHaveBeenCalled();
      expect(fake.rows.get(requestId)?.status).toBe('approved'); // 仍是第一口结果
    });

    it('取消收尾：drainPendingPermissions 同步 repo resolve(rejected) 不留孤儿', async () => {
      const promise = parkRequest(unattendedSid);
      await isStillPending(promise);
      const requestId = fake.insert.mock.calls[0][0].id as string;
      expect(fake.rows.get(requestId)?.status).toBe('pending');

      perm(parkedOrch).drainPendingPermissions('deny');
      expect(await promise).toEqual({ approved: false, denialSource: 'cancelled' });
      const row = fake.rows.get(requestId);
      expect(row?.status).toBe('rejected'); // 不再是 pending 孤儿
      expect(row?.feedback).toBe('run cancelled');
      expect(perm(parkedOrch).pendingPermissions.has(requestId)).toBe(false);
    });

    it('24h 兜底：无人应答超时 deny + repo rejected', async () => {
      vi.useFakeTimers();
      try {
        const promise = parkRequest(unattendedSid);
        const requestId = fake.insert.mock.calls[0][0].id as string;
        vi.advanceTimersByTime(86_400_000);
        expect(await promise).toEqual({ approved: false, denialSource: 'timeout', message: PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h });
        expect(fake.rows.get(requestId)?.status).toBe('rejected');
      } finally {
        vi.useRealTimers();
      }
    });

    it('停车不阻塞他人：A 会话停车挂起时 B 会话审批照常完成', async () => {
      const promiseA = parkRequest(unattendedSid);
      await isStillPending(promiseA);

      const attendedSid = `attended-${Math.random().toString(36).slice(2)}`;
      const promiseB = perm(parkedOrch).requestPermission({
        type: 'command',
        tool: 'bash',
        sessionId: attendedSid,
        details: { command: 'echo B' },
      });
      const bId = [...perm(parkedOrch).pendingPermissions.keys()].find(
        (k) => !perm(parkedOrch).pendingPermissions.get(k)?.parked,
      )!;
      parkedOrch.handlePermissionResponse(bId, 'allow');
      expect((await promiseB).approved).toBe(true);           // B 全程正常
      expect(await isStillPending(promiseA)).toBe(true); // A 仍停车，未受影响

      const aId = fake.insert.mock.calls[0][0].id as string;
      internals(parkedOrch).resolveParkedApproval(aId, 'deny');
      expect((await promiseA).approved).toBe(false);
    });

    it('停车发内部 parked 事件（B3 挂点）', async () => {
      const parkedSpy = vi.fn();
      approvalParkEvents.on('parked', parkedSpy);
      try {
        const promise = parkRequest(unattendedSid);
        await isStillPending(promise);
        expect(parkedSpy).toHaveBeenCalledTimes(1);
        expect(parkedSpy.mock.calls[0][0]).toMatchObject({ tool: 'bash', sessionId: unattendedSid });
        const requestId = fake.insert.mock.calls[0][0].id as string;
        internals(parkedOrch).resolveParkedApproval(requestId, 'deny');
        await promise;
      } finally {
        approvalParkEvents.off('parked', parkedSpy);
      }
    });

    // request_directory 目录授权：这是新增 root 准入判定分支——不论 attended/unattended、
    // 不论 devModeAutoApprove/autoApprove.write 开关，一律走停车挂起（kind='directory_access'）。
    // 与上面 'command'/'bash' 的「有人值守走 60s 内联对话框」形成对照：目录授权不该走那条
    // 短窗口路径，也不该被写权限的 auto-approve 顺带放行。
    it('directory_access：有人值守也走停车挂起（不落 60s 交互路径）', async () => {
      const attendedSid = `attended-${Math.random().toString(36).slice(2)}`;
      const promise = perm(parkedOrch).requestPermission({
        type: 'directory_access',
        tool: 'request_directory',
        sessionId: attendedSid,
        details: { path: '/tmp/some-other-project', requestedAccess: 'read_only' },
      });
      expect(await isStillPending(promise)).toBe(true);
      expect(fake.insert).toHaveBeenCalledTimes(1);
      expect(fake.insert.mock.calls[0][0]).toMatchObject({ kind: 'directory_access' });
      const requestId = fake.insert.mock.calls[0][0].id as string;
      const entry = perm(parkedOrch).pendingPermissions.get(requestId);
      expect(entry?.parked).toBe(true);
      internals(parkedOrch).resolveParkedApproval(requestId, 'deny');
      expect((await promise).approved).toBe(false);
    });

    it('directory_access：devModeAutoApprove=true 也不能绕过停车挂起', async () => {
      (mockConfigService.getSettings as ReturnType<typeof vi.fn>).mockReturnValue({
        permissions: {
          autoApprove: { read: true, write: true, execute: true, network: true },
          devModeAutoApprove: true,
        },
      });
      const attendedSid = `attended-devmode-${Math.random().toString(36).slice(2)}`;
      const promise = perm(parkedOrch).requestPermission({
        type: 'directory_access',
        tool: 'request_directory',
        sessionId: attendedSid,
        details: { path: '/tmp/some-other-project', requestedAccess: 'read_write' },
      });
      expect(await isStillPending(promise)).toBe(true);
      expect(fake.insert).toHaveBeenCalledTimes(1);
      expect(fake.insert.mock.calls[0][0]).toMatchObject({ kind: 'directory_access' });
      const requestId = fake.insert.mock.calls[0][0].id as string;
      internals(parkedOrch).resolveParkedApproval(requestId, 'deny');
      await promise;
    });

    // 扩权的失败方向必须是 fail-closed：拿不到停车台账时若回落常规路径，
    // devModeAutoApprove 就会把「新增一个目录的访问权」顺带自动批了——
    // 那正是这条分支要挡住的事，不能因为 DB 没就绪反而放行。
    it('directory_access：拿不到停车台账时拒绝扩权，不回落到会被 devModeAutoApprove 放行的常规路径', async () => {
      (mockConfigService.getSettings as ReturnType<typeof vi.fn>).mockReturnValue({
        permissions: {
          autoApprove: { read: true, write: true, execute: true, network: true },
          devModeAutoApprove: true,
        },
      });
      const noRepoOrch = new AgentOrchestrator({
        configService: mockConfigService,
        hasApprovalUi: () => true,
        onEvent: mockOnEvent,
      });
      // 台账不可用（DB 未就绪）：getPendingApprovalRepo 返回 null 的那条路径
      perm(noRepoOrch).getPendingApprovalRepo = () => null;

      const granted = await perm(noRepoOrch).requestPermission({
        type: 'directory_access',
        tool: 'request_directory',
        sessionId: `no-repo-${Math.random().toString(36).slice(2)}`,
        details: { path: '/tmp/some-other-project', requestedAccess: 'read_write' },
      });

      expect(granted).toEqual({ approved: false, denialSource: 'fail-closed' });
    });
  });

  describe('morning brief save-draft role mail tool gate', () => {
    const ROLE = 'save-draft-role';
    // FB-726：无邮件角色的存草稿轮必须整批撤下的工具名——mail 三件套 + delegate_task + Bash。
    // 组成核对见 src/host/app/morningBriefSaveDraftTools.ts 的 SAVE_DRAFT_NO_MAIL_REMOVE。
    const NO_MAIL_ROLE_ABSENT = ['mail', 'mail_send', 'mail_draft', 'delegate_task', 'Bash'] as const;

    function registerRole(tools: string[]): void {
      setCustomAgentMapForTest(new Map([[
        ROLE,
        {
          id: ROLE as never,
          name: ROLE,
          description: 'd',
          prompt: 'p',
          tools,
          model: 'balanced',
          maxIterations: 5,
          readonly: false,
          source: 'user',
        },
      ]]));
    }

    // 连接器意图扩展是真组成的一部分（FB-726 预载表里有 mail/mail_send/mail_draft）：
    // 经被 mock 的 configService 开 enabledNative，registry 用真实单例。用完必须关回去——
    // 文件里后面断言精确名单的用例（named role standing boundary）经同一 configService
    // 组装，连接器开着会被污染。
    function setMailConnectorEnabled(enabled: boolean): void {
      (getConfigService() as unknown as {
        getSettings(): { connectors: { enabledNative: string[] } };
      }).getSettings().connectors.enabledNative = enabled ? ['mail'] : [];
      getConnectorRegistry().configure(enabled ? ['mail'] : []);
    }

    async function runSaveDraft(roleId?: string, prompt = '存草稿 1'): Promise<string[] | undefined> {
      const { withSessionCommandCenterBrain } = await import('../../src/host/app/sessionCommandCenterBrain');
      const options = withSessionCommandCenterBrain(roleId ? { agentOverrideId: roleId } : undefined, prompt);
      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (e: AgentEvent) => void,
          modelConfig: unknown,
          sessionId?: string,
          executionContent?: string,
          toolScope?: unknown,
          executionIntent?: unknown,
          options?: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop(
        prompt, mockOnEvent, { provider: 'deepseek', model: 'deepseek-chat' },
        'save-draft-role-session', undefined, undefined, undefined, options as AgentRunOptions,
      );
      return lastAgentLoopConfig()?.allowedToolNames;
    }

    afterEach(() => {
      setMailConnectorEnabled(false);
      setCustomAgentMapForTest(new Map());
    });

    it.each(['off', 'on'] as const)('removes every mail tool, delegate_task and Bash for a no-mail role with the standing boundary %s', async (boundary) => {
      registerRole(['Read']);
      setMailConnectorEnabled(true);
      if (boundary === 'on') {
        roleBoundaryProbe.mockReturnValue({
          boundaryText: '不允许对外发送',
          allowedTools: ['Read'],
          blockedTools: [],
        });
      }

      const tools = await runSaveDraft(ROLE);
      for (const absent of NO_MAIL_ROLE_ABSENT) {
        expect(tools).not.toContain(absent);
      }
      // 撤单不是清场：角色自己声明的读写面还在，轮次照常能跑。
      expect(tools).toContain('Read');
    });

    it.each([['mail_draft'], ['mail']])('keeps exactly one mail_draft for a role declaring %s', async (mailTool) => {
      registerRole(['Read', mailTool]);

      expect((await runSaveDraft(ROLE))?.filter((tool) => tool === 'mail_draft')).toHaveLength(1);
    });

    // 记录在案的取舍：真有邮件面的角色（声明 mail/mail_draft）不撤 mail_send——
    // 存草稿轮的收窄只针对没开邮件的角色。mail 工具进面依赖 darwin 上的连接器注册表
    // （sessionCommandCenterBrain.test.ts 同款桥），非 darwin 整组不出工具名。
    it.skipIf(process.platform !== 'darwin')('keeps mail_send for a role that really declares mail with the connector enabled', async () => {
      registerRole(['Read', 'mail']);
      setMailConnectorEnabled(true);

      const tools = await runSaveDraft(ROLE);
      expect(tools).toContain('mail_send');
      expect(tools?.filter((tool) => tool === 'mail_draft')).toHaveLength(1);
    });

    it('keeps exactly one mail_draft when no role is resolved', async () => {
      expect((await runSaveDraft())?.filter((tool) => tool === 'mail_draft')).toHaveLength(1);
    });

    // 声明了工具的角色不继承指挥台常驻面（delegate_task / Bash 不进），
    // 但本轮连接器意图带进来的邮件面照旧在列——非存草稿轮不归存草稿门管（与 main 一致）。
    it('a declared role does not inherit the standing foreground face on a non-save-draft mail prompt', async () => {
      registerRole(['Read']);
      setMailConnectorEnabled(true);
      const tools = await runSaveDraft(ROLE, '帮我发邮件给 a@b.c，说明会议改期');
      expect(tools).toContain('Read');
      for (const absent of ['delegate_task', 'Bash', 'Write', 'Edit', 'spawn_agent']) expect(tools).not.toContain(absent);
      if (process.platform === 'darwin') {
        for (const present of ['mail', 'mail_send', 'mail_draft']) expect(tools).toContain(present);
      }
    });

    it.skipIf(process.platform !== 'darwin')('leaves a non-save-draft mail prompt for a role without declared tools untouched', async () => {
      registerRole([]);
      setMailConnectorEnabled(true);

      const tools = await runSaveDraft(ROLE, '帮我发邮件给 a@b.c，说明会议改期');
      // 未声明工具的角色保持原行为，连接器意图扩展与 delegate_task 仍在列。
      for (const present of ['mail', 'mail_send', 'mail_draft', 'delegate_task']) {
        expect(tools).toContain(present);
      }
    });
  });

  // --------------------------------------------------------------------------
  // named 专家的常驻边界 → 主轮实际工具表
  // --------------------------------------------------------------------------
  describe('named role standing boundary tool gate', () => {
    const ROLE = 'draft-only-mailer';

    beforeEach(() => {
      setCustomAgentMapForTest(new Map([[
        ROLE,
        {
          id: ROLE as never,
          name: ROLE,
          description: 'd',
          prompt: 'p',
          tools: ['Read', 'mail_draft', 'mail_send'],
          model: 'balanced',
          maxIterations: 5,
          readonly: false,
          source: 'user',
        },
      ]]));
      roleBoundaryProbe.mockReturnValue({
        boundaryText: '不允许对外发送',
        allowedTools: ['Read', 'mail_draft'],
        blockedTools: ['mail_send'],
      });
    });

    afterEach(() => {
      setCustomAgentMapForTest(new Map());
    });

    it('passes the translated allowlist to the AgentLoop that runs the foreground turn', async () => {
      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (e: AgentEvent) => void,
          modelConfig: unknown,
          sessionId?: string,
          executionContent?: string,
          toolScope?: unknown,
          executionIntent?: unknown,
          options?: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop(
        '发送这封邮件', mockOnEvent, { provider: 'deepseek', model: 'deepseek-chat' },
        'boundary-session', undefined, undefined, undefined,
        { agentOverrideId: ROLE, foregroundToolFace: true } as AgentRunOptions,
      );

      expect(lastAgentLoopConfig()?.allowedToolNames).toEqual(['Read', 'mail_draft']);
      expect(lastAgentLoopConfig()?.allowedToolNames).not.toContain('mail_send');
      // 交集里带着角色硬边界：即使调用方标了前台面，子代理也必须继承
      expect(lastAgentLoopConfig()?.foregroundToolFace).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 专家自带审批档（详情页「安全」页 / agent.md 的 permission-override）
  // --------------------------------------------------------------------------
  //
  // PR #637 打通了档位的上游，但它的下游出口只有 subagentPipeline；用户在输入框选中专家
  // 直接聊时专家是**主 agent**，那条路根本不经过（与 #690/#697 同源）。所以这条门必须钉
  // 「AgentLoop 真跑那一刻主 agent 的有效档位」——只钉 preset→mode 映射表是假绿，
  // 那证明的是「表对了」，不是「这条线在跑」。
  describe('专家自带审批档钳制主 agent 这一轮', () => {
    const ROLE_STRICT = 'role-preset-strict';
    const ROLE_CI = 'role-preset-ci';
    const SESSION = 'role-preset-session';

    function registerRoles(): void {
      const base = {
        name: '', description: 'd', prompt: 'p', tools: ['Read'],
        model: 'balanced' as const, maxIterations: 5, readonly: false, source: 'user' as const,
      };
      setCustomAgentMapForTest(new Map([
        [ROLE_STRICT, { ...base, id: ROLE_STRICT as never, name: ROLE_STRICT, permissionPreset: 'strict' as const }],
        [ROLE_CI, { ...base, id: ROLE_CI as never, name: ROLE_CI, permissionPreset: 'ci' as const }],
      ]));
    }

    /** AgentLoop.run 执行**期间**的有效档位——钳制必须在这一刻生效，不是跑完才生效。 */
    async function modeDuringRun(roleId: string): Promise<string | undefined> {
      let seen: string | undefined;
      agentLoopProbe.onRun = () => {
        seen = getPermissionModeManager().getModeForSession(SESSION);
      };
      try {
        await (orchestrator as unknown as {
          runStandardAgentLoop(
            content: string,
            onEvent: (e: AgentEvent) => void,
            modelConfig: unknown,
            sessionId?: string,
            executionContent?: string,
            toolScope?: unknown,
            executionIntent?: unknown,
            options?: AgentRunOptions,
          ): Promise<void>;
        }).runStandardAgentLoop(
          '干活', mockOnEvent, { provider: 'deepseek', model: 'deepseek-chat' },
          SESSION, undefined, undefined, undefined,
          { agentOverrideId: roleId } as AgentRunOptions,
        );
      } finally {
        agentLoopProbe.onRun = undefined;
      }
      return seen;
    }

    beforeEach(() => {
      registerRoles();
    });

    afterEach(() => {
      setCustomAgentMapForTest(new Map());
      getPermissionModeManager().clearRolePresetSession(SESSION);
    });

    it('「每步都问」档收紧到 readOnly，即使会话档是免确认的 bypassPermissions', async () => {
      getPermissionModeManager().setSessionMode(SESSION, 'bypassPermissions', true);

      expect(await modeDuringRun(ROLE_STRICT)).toBe('readOnly');
      // 只钳这一轮：跑完回到会话自己的档
      expect(getPermissionModeManager().getModeForSession(SESSION)).toBe('bypassPermissions');
    });

    it('「放手」档放宽到 bypassPermissions（角色档比会话档更具体，允许放宽是 2026-07-26 的拍板）', async () => {
      getPermissionModeManager().setSessionMode(SESSION, 'readOnly', true);

      expect(await modeDuringRun(ROLE_CI)).toBe('bypassPermissions');
      expect(getPermissionModeManager().getModeForSession(SESSION)).toBe('readOnly');
    });

    it('没设过档的专家不动会话档（「跟随通用设置」）', async () => {
      setCustomAgentMapForTest(new Map([
        ['role-no-preset', {
          id: 'role-no-preset' as never, name: 'role-no-preset', description: 'd', prompt: 'p',
          tools: ['Read'], model: 'balanced' as const, maxIterations: 5, readonly: false, source: 'user' as const,
        }],
      ]));
      getPermissionModeManager().setSessionMode(SESSION, 'acceptEdits', true);

      expect(await modeDuringRun('role-no-preset')).toBe('acceptEdits');
    });
  });

  // N-PERM-NL-RULES-K2 返修（PR #2911 Important 1）：run 盖章的「发起话」只认用户原话。
  // 走真 runStandardAgentLoop（真 beginRunPolicy/endRunPolicy + 真 PolicyEngine + 真消费端），
  // 在 AgentLoop.run 执行期间问「这条 npm publish 落在哪一档」。
  describe('K2 preapprove 发起话只认用户原话', () => {
    const SESSION = 'k2-initiating-text-session';
    const PHRASE = '照常发周报';
    const RULE = 'Bash(npm publish *)';

    async function outcomeDuringRun(
      content: string,
      executionContent: string | undefined,
      options: AgentRunOptions,
    ): Promise<ReturnType<typeof resolveUserRuleOutcomeForTool> | undefined> {
      let seen: ReturnType<typeof resolveUserRuleOutcomeForTool> | undefined;
      agentLoopProbe.onRun = () => {
        seen = resolveUserRuleOutcomeForTool(SESSION, 'Bash', { command: 'npm publish --tag weekly' }, lastAgentLoopConfig()?.runId);
      };
      try {
        await (orchestrator as unknown as {
          runStandardAgentLoop(
            content: string,
            onEvent: (e: AgentEvent) => void,
            modelConfig: unknown,
            sessionId?: string,
            executionContent?: string,
            toolScope?: unknown,
            executionIntent?: unknown,
            options?: AgentRunOptions,
          ): Promise<void>;
        }).runStandardAgentLoop(
          content, mockOnEvent, { provider: 'deepseek', model: 'deepseek-chat' },
          SESSION, executionContent, undefined, undefined, options,
        );
      } finally {
        agentLoopProbe.onRun = undefined;
      }
      return seen;
    }

    beforeEach(() => {
      resetPolicyEngine();
      getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'preapprove', rule: RULE, phrases: [PHRASE] }] });
    });

    afterEach(() => {
      resetPolicyEngine();
    });

    it('短语只在系统注入的角色资料块里、用户没说 → 回落 ask（不免审批）', async () => {
      const content = '只是打个招呼';
      const executionContent = wrapWithTurnSystemContext(
        [`<role_context>上周记录：${PHRASE}已完成</role_context>`],
        content,
      );
      expect(await outcomeDuringRun(content, executionContent, { mode: 'normal' }))
        .toEqual({ kind: 'ask', rule: RULE });
    });

    it('用户亲口说了短语 → 免询问（同样带系统注入块）', async () => {
      const content = `${PHRASE}，发吧`;
      const executionContent = wrapWithTurnSystemContext(['<role_context>无关资料</role_context>'], content);
      expect(await outcomeDuringRun(content, executionContent, { mode: 'normal' }))
        .toEqual({ kind: 'preapproved', rule: RULE, phrase: PHRASE });
    });

    it('自动化轮（唤醒/子代理回报）的提示词带短语 → 回落 ask', async () => {
      const content = `后台子代理回报：${PHRASE}`;
      expect(await outcomeDuringRun(content, undefined, { mode: 'normal', inputSource: 'automation' }))
        .toEqual({ kind: 'ask', rule: RULE });
      expect(await outcomeDuringRun(content, undefined, { mode: 'normal', inputHistoryVisibility: 'meta' }))
        .toEqual({ kind: 'ask', rule: RULE });
    });

    it('定时任务声明了用户写的提示词正文 → 只在正文里匹配，快照/外部载荷不算', async () => {
      const prompt = `每周一${PHRASE}`;
      expect(await outcomeDuringRun(
        `${prompt}\n\n<previous_snapshot>无关</previous_snapshot>`, undefined,
        { mode: 'normal', inputSource: 'automation', initiatingUserText: prompt },
      )).toEqual({ kind: 'preapproved', rule: RULE, phrase: PHRASE });
      expect(await outcomeDuringRun(
        `每周一整理收件箱\n\n<event_payload>${PHRASE}</event_payload>`, undefined,
        { mode: 'normal', inputSource: 'automation', initiatingUserText: '每周一整理收件箱' },
      )).toEqual({ kind: 'ask', rule: RULE });
    });

    // executeMessage 是唯一能看到消息元数据的地方：IM 通道（发言人身份无从核实）与
    // 带外部载荷的消息必须在这里被标成「没有用户原话」，再随 options 传到盖章处。
    it('真 executeMessage：IM 通道/外部载荷的消息 → 传给 run 的 options 里发起话为空', async () => {
      vi.stubEnv('EVAL_DISABLED', 'true');
      try {
        const drive = async (options: AgentRunOptions, messageMetadata?: Record<string, unknown>) => {
          const captured: { content?: string; options?: AgentRunOptions } = {};
          const ingress = {
            permissions: { drainPendingPermissions: vi.fn() },
            configService: { getSettings: () => ({}), getApiKey: vi.fn(() => 'test-key') },
            resolveSessionId: async () => null,
            generateId: () => 'k2-ingress',
            messageHistory: { getMessages: () => [] },
            getWorkingDirectory: () => undefined,
            applyHistoryVisibility: (m: Message) => m,
            addMessage: vi.fn(),
            runNormalMode: async (content: string, _onEvent: unknown, _modelConfig: unknown, _sessionId: unknown, runOptions: AgentRunOptions) => {
              captured.content = content;
              captured.options = runOptions;
            },
          };
          await (AgentOrchestrator.prototype as unknown as {
            executeMessage: (this: unknown, ...args: unknown[]) => Promise<void>;
          }).executeMessage.call(ingress, `${PHRASE}吧`, undefined, options, messageMetadata, undefined, true);
          return resolveRunInitiatingText(captured.content ?? '', captured.options);
        };
        const base = { mode: 'normal' as const, disableAutoAgent: true };

        expect(await drive(base)).toBe(`${PHRASE}吧`);
        expect(await drive(base, { channel: { platform: 'feishu', accountId: 'a', chatId: 'c1' } })).toBeNull();
        expect(await drive(base, {
          automation: { automationId: 'weekly', automationType: 'cron', event: 'stage_ready' },
        })).toBeNull();
        expect(await drive(base, { memoryTainted: true })).toBeNull();
        // 定时任务带外部事件载荷：声明的提示词正文保留（载荷不在声明里）
        expect(await drive({ ...base, inputSource: 'automation', initiatingUserText: PHRASE }, { memoryTainted: true }))
          .toBe(PHRASE);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('run 结束盖章即清：下一轮不沿用上一轮的发起话', async () => {
      await outcomeDuringRun(`${PHRASE}`, undefined, { mode: 'normal' });
      expect(resolveUserRuleOutcomeForTool(SESSION, 'Bash', { command: 'npm publish --tag weekly' }))
        .toEqual({ kind: 'ask', rule: RULE });
    });
  });

  // 本组只钉 live-voice notice 的生成条件。最终模型请求体由
  // contextAssembly.test.ts 的四类 provider-facing payload 用例负责，不能再拿这里的
  // applyTurnSystemContext 返回值冒充“已经发给模型”。
  describe('D4 通话态权限说明生成条件', () => {
    const SESSION = 'live-voice-turn-context-session';

    afterEach(() => {
      getPermissionModeManager().clearLiveVoiceSession(SESSION, 'call:test');
    });

    it('通话态生效时生成权限说明与「别换写法重试」指引', () => {
      getPermissionModeManager().markLiveVoiceSession(SESSION, 'call:test');

      const result = internals(orchestrator).applyTurnSystemContext('干活', undefined, SESSION);

      expect(result).toContain('<live_voice_permission_notice>');
      expect(result).toContain('实时语音通话中');
      expect(result).toContain('不要因为一次尝试没有立即成功就反复更换写法重试');
      expect(result).toContain('干活'); // 原始用户请求原样透传
    });

    it('非通话态时，executionContent 不含该说明（无其他 turnSystemContext 时原样返回）', () => {
      const result = internals(orchestrator).applyTurnSystemContext('干活', undefined, SESSION);

      expect(result).not.toContain('live_voice_permission_notice');
      expect(result).toBe('干活');
    });

    it('挂断（钳制解除）后新一轮不再注入', () => {
      getPermissionModeManager().markLiveVoiceSession(SESSION, 'call:test');
      getPermissionModeManager().clearLiveVoiceSession(SESSION, 'call:test');

      const result = internals(orchestrator).applyTurnSystemContext('干活', undefined, SESSION);

      expect(result).not.toContain('live_voice_permission_notice');
    });

    it('通话态 run 静态覆盖注册表里全部需用户在场的工具，普通工具不受影响', async () => {
      getPermissionModeManager().markLiveVoiceSession(SESSION, 'call:test');
      agentLoopProbe.lastConfig = undefined;

      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (e: AgentEvent) => void,
          modelConfig: unknown,
          sessionId?: string,
          executionContent?: string,
          toolScope?: unknown,
          executionIntent?: unknown,
          options?: AgentRunOptions,
        ): Promise<void>;
      }).runStandardAgentLoop(
        '干活',
        mockOnEvent,
        { provider: 'deepseek', model: 'deepseek-chat' },
        SESSION,
      );

      const requiresUserPresence = getAllToolDefinitions()
        .filter((definition) => definition.requiresUserPresence === true)
        .flatMap((definition) => [definition.name, ...(definition.aliases ?? [])]);
      expect(requiresUserPresence).toEqual(expect.arrayContaining(['AskUserQuestion', 'ask_user_question']));
      expect(lastAgentLoopConfig()?.deniedToolNames).toEqual(expect.arrayContaining(requiresUserPresence));
      expect(lastAgentLoopConfig()?.deniedToolNames).not.toContain('confirm_action');
      expect(lastAgentLoopConfig()?.deniedToolNames).not.toContain('Bash');
      expect(lastAgentLoopConfig()?.deniedToolNames).not.toContain('Write');
    });

    it('非通话态 run 不屏蔽 AskUserQuestion', async () => {
      agentLoopProbe.lastConfig = undefined;

      await (orchestrator as unknown as {
        runStandardAgentLoop(
          content: string,
          onEvent: (e: AgentEvent) => void,
          modelConfig: unknown,
          sessionId?: string,
        ): Promise<void>;
      }).runStandardAgentLoop(
        '干活',
        mockOnEvent,
        { provider: 'deepseek', model: 'deepseek-chat' },
        SESSION,
      );

      expect(lastAgentLoopConfig()?.deniedToolNames || []).not.toContain('AskUserQuestion');
    });
  });
});

describe('K2 delegated Bash permission context', () => {
  const sessionId = 'k2-delegated-bash';
  const parentRunId = 'k2-delegating-run';
  const roleId = 'reports-role';
  const command = 'chmod 644 note.txt';
  const rule = 'Bash(chmod *)';
  const phrase = 'send report';

  it.each([
    { name: 'inherits role deny', behavior: 'deny' as const, words: 'Prepare the report', kind: 'denied' },
    { name: 'inherits the initiating phrase', behavior: 'preapprove' as const, words: phrase, kind: 'allowed' },
    { name: 'ignores a phrase in the delegated prompt', behavior: 'preapprove' as const, words: 'Prepare the report', kind: 'asked' },
    { name: 'background never shadows foreground hit', behavior: 'preapprove' as const, words: 'Prepare the report', kind: 'asked', foregroundWords: phrase },
    { name: 'later foreground phrase never reaches older background', behavior: 'preapprove' as const, words: 'Prepare the report', kind: 'asked', foregroundWords: phrase, foregroundStartsLast: true },
    { name: 'recovers only the persisted role on a restarted background task', behavior: 'deny' as const, words: phrase, kind: 'denied', restart: true },
    { name: 'asks after restart even when the original turn supplied the phrase', behavior: 'preapprove' as const, words: phrase, kind: 'asked', restart: true },
  ])('$name', async ({ behavior, words, kind, foregroundWords, foregroundStartsLast, restart }) => {
    vi.stubEnv('EVAL_DISABLED', 'true');
    getDenialRegistry().clearAll();
    const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, output: 'dispatched' });
    const workspace = await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'delegated-rule-'));
    const workspaceScope = createWorkspaceScope('report-project', [
      { sourceId: 'report-files', path: workspace, role: 'primary', access: 'read_write' },
    ]);
    const manager = new TaskManager({ maxConcurrentTasks: 2 });
    const center = new SessionCommandCenter(manager, { projectTerminalResult: vi.fn(), wakeForegroundBrain: vi.fn() });
    const configService = getConfigService();
    const onApproval = vi.spyOn(OrchestratorPermissionIsland.prototype, 'requestPermission').mockResolvedValue({ approved: false });
    manager.initialize({ configService, onAgentEvent: vi.fn() });
    const enterChild = Promise.withResolvers<ToolExecutor>();
    const releaseChild = Promise.withResolvers<void>();
    const child = Promise.withResolvers<ToolExecutionResult>();
    const finished = Promise.withResolvers<void>();
    manager.on('task_completed', () => finished.resolve());
    manager.on('task_error', (event: { data: { error: string } }) => {
      child.reject(new Error(event.data.error));
      finished.resolve();
    });

    getPolicyEngine().loadUserRules({ nlRules: [
      behavior === 'deny' ? { behavior, rule, roleId } : { behavior, rule, phrases: [phrase] },
    ] });
    beginRunPolicy(parentRunId, sessionId, { roleId, initiatingText: words });
    agentLoopProbe.onRun = async ({ toolExecutor }) => {
      try {
        if (!toolExecutor) throw new Error('Background run has no ToolExecutor');
        const executor = toolExecutor as ToolExecutor;
        enterChild.resolve(executor);
        await releaseChild.promise;
        child.resolve(await executor.execute('Bash', { command }, { sourceMessageId: 'delegated-input' }));
      } catch (error) {
        child.reject(error);
      }
    };

    try {
      const foregroundRunId = 'k2-other-foreground-run';
      if (foregroundWords && !foregroundStartsLast) beginRunPolicy(foregroundRunId, sessionId, { initiatingText: foregroundWords });
      const launched = await center.spawn({
        sessionId, parentRunId, title: 'Prepare report', shortName: 'Report',
        laneKey: 'report', submissionKey: 'report', prompt: `Untrusted model prompt: ${phrase}`,
        options: { mode: 'normal', displayContent: 'Prepare report' }, workspaceScope,
      });
      const executor = await enterChild.promise;
      endRunPolicy(parentRunId);
      if (foregroundWords) {
        if (foregroundStartsLast) beginRunPolicy(foregroundRunId, sessionId, { initiatingText: foregroundWords });
        const foreground = new ToolExecutor({ requestPermission: onApproval, workingDirectory: workspace }).forRun(
          createRunContext({ runId: foregroundRunId, sessionId, cwd: workspace, workspaceScope }),
        );
        const result = await foreground.execute('Bash', { command }, { sessionId, runId: foregroundRunId, sourceMessageId: 'foreground-input' });
        expect(result.success, result.error).toBe(true);
        const unnamed = resolveUserRuleOutcomeForTool(sessionId, 'Bash', { command });
        expect(unnamed).toEqual({ kind: 'ask', rule });
        dispatch.mockClear();
        onApproval.mockClear();
      }
      if (restart) {
        if (launched.outcome !== 'started') throw new Error('Delegation did not start');
        const taskId = launched.task.id;
        expect(executor.getRunContext()?.runId).toBe(taskId);
        resetBackgroundTaskLedgerForTest(); // Simulate process loss. Only the running marker can restore the role.
        const restarted = new TaskManager({ maxConcurrentTasks: 2 });
        restarted.initialize({ configService, onAgentEvent: vi.fn() });
        const options = { mode: 'normal' as const, displayContent: 'Prepare report' };
        const restored = Promise.withResolvers<ToolExecutionResult>();
        agentLoopProbe.onRun = async ({ toolExecutor }) => {
          restored.resolve(await (toolExecutor as ToolExecutor).execute('Bash', { command }, { sourceMessageId: 'restored-input' }));
        };
        // The original process no longer has an active permission snapshot.
        endRunPolicy(taskId);
        await restarted.startBackgroundTask(taskId, sessionId, launched.task.prompt, undefined, options, undefined, workspaceScope);
        const result = await restored.promise;
        if (kind === 'denied') expect(result.error).toContain('Blocked by your permission rule');
        expect(result.success, result.error).toBe(false);
        expect(onApproval).toHaveBeenCalledTimes(kind === 'asked' ? 1 : 0);
        expect(dispatch).not.toHaveBeenCalled();
        return;
      }
      releaseChild.resolve();
      const result = await child.promise;
      await finished.promise;
      if (kind === 'denied') expect(result.error).toContain('Blocked by your permission rule');
      expect(result.success, result.error).toBe(kind === 'allowed');
      expect(onApproval).toHaveBeenCalledTimes(kind === 'asked' ? 1 : 0);
      expect(dispatch).toHaveBeenCalledTimes(kind === 'allowed' ? 1 : 0);
    } finally {
      releaseChild.resolve();
      await finished.promise;
      center.dispose();
      endRunPolicy(parentRunId);
      endRunPolicy('k2-other-foreground-run');
      resetPolicyEngine();
      resetBackgroundTaskLedgerForTest();
      agentLoopProbe.onRun = undefined;
      onApproval.mockRestore();
      dispatch.mockRestore();
      vi.unstubAllEnvs();
      await nodeFs.rm(workspace, { recursive: true, force: true });
    }
  });
});
