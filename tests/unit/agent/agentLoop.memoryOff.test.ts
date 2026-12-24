// N-TASK-MEMORY-OFF 写侧收口：memoryMode='off' ⇒ ctx.persistLongTermMemory=false。
// 真实 AgentLoop 构造（mock 掉运行时模块），断言 ctx 上的落值——这是「开关开了
// 接线也真的走到」的证据（A3 疫苗）。下游效果（false ⇒ recordSessionEnd /
// writeDurableFacts / runSessionEndLearning 全不跑）由 memoryIsolation.test.ts 钉。
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

vi.mock('../../../src/host/agent/runtime/conversationRuntime', () => ({
  ConversationRuntime: class {
    constructor(_ctx: RuntimeContext) {}
    setModules(): void {}
    async run(): Promise<void> {}
    wasInterrupted(): boolean { return false; }
  },
}));
vi.mock('../../../src/host/agent/runtime/toolExecutionEngine', () => ({
  ToolExecutionEngine: class { setModules(): void {} resetRepairGate(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({
  ContextAssembly: class { setModules(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/runFinalizer', () => ({
  RunFinalizer: class { setModules(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/learningPipeline', () => ({
  LearningPipeline: class {},
}));
vi.mock('../../../src/host/agent/runtime/runtimeStatePersistence', () => ({
  loadPersistedRuntimeState: vi.fn(() => null),
}));
vi.mock('../../../src/host/agent/runtime/scaffoldProfile', () => ({
  resolveScaffoldProfileForModel: vi.fn(() => ({ tier: 'standard', auditNudgeIntervalMultiplier: 1 })),
}));
vi.mock('../../../src/host/agent/runtime/turnCostPersistence', () => ({
  createTurnCostEventHandler: vi.fn(({ onEvent }: { onEvent: (event: unknown) => void }) => onEvent),
}));
vi.mock('../../../src/host/agent/persistentRoleResolution', () => ({
  resolvePersistentRoleId: vi.fn(async () => undefined),
}));
vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => null),
}));
vi.mock('../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: vi.fn(),
}));
vi.mock('../../../src/host/services/roleAssets/roleProactivity', () => ({
  recordRoleParticipation: vi.fn(),
}));
vi.mock('../../../src/host/agent/capabilityGapTurnRecorder', () => ({
  recordCapabilityGapTurn: vi.fn(async () => undefined),
}));
vi.mock('../../../src/host/services/cloud/featureFlagService', () => ({
  getMaxIterations: vi.fn(() => 1),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../src/host/services/skills/comboRecorder', () => ({
  getComboRecorder: () => ({ startRecording: vi.fn(), markTurn: vi.fn() }),
}));
vi.mock('../../../src/host/context/autoCompressor', () => ({
  getAutoCompressor: vi.fn(() => ({})),
}));
vi.mock('../../../src/host/telemetry/telemetryAdapter', () => ({
  createTelemetryAdapter: vi.fn(() => ({})),
}));
vi.mock('../../../src/host/agent/metricsCollector', () => ({
  composeTelemetryAdapters: vi.fn((adapter: unknown) => adapter),
}));

import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { resolvePersistentRoleId } from '../../../src/host/agent/persistentRoleResolution';
import { buildRoleContextBlock } from '../../../src/host/services/roleAssets/roleAssetService';
import { runRoleWriteBack } from '../../../src/host/services/roleAssets/roleWriteBack';
import { recordRoleParticipation } from '../../../src/host/services/roleAssets/roleProactivity';
import type { ModelConfig } from '../../../src/shared/contract';
import type { ProjectMemoryPolicy } from '../../../src/shared/contract/project';

function createLoop(overrides: {
  memoryMode?: 'off' | 'auto';
  projectMemoryPolicy?: ProjectMemoryPolicy;
  persistLongTermMemory?: boolean;
  messages?: Array<{ id: string; role: 'user' | 'assistant'; content: string; timestamp: number }>;
}) {
  return new AgentLoop({
    modelConfig: { provider: 'openai', model: 'gpt-6.1-sol', apiKey: 'k' } as ModelConfig,
    toolExecutor: {} as never,
    messages: overrides.messages ?? [],
    onEvent: vi.fn(),
    workingDirectory: '/workspace',
    sessionId: `session-memory-off-${Math.random().toString(36).slice(2)}`,
    enableHooks: false,
    ...(overrides.memoryMode === undefined ? {} : { memoryMode: overrides.memoryMode }),
    ...(overrides.projectMemoryPolicy === undefined ? {} : { projectMemoryPolicy: overrides.projectMemoryPolicy }),
    ...(overrides.persistLongTermMemory === undefined ? {} : { persistLongTermMemory: overrides.persistLongTermMemory }),
  });
}

function loopCtx(overrides: {
  memoryMode?: 'off' | 'auto';
  projectMemoryPolicy?: ProjectMemoryPolicy;
  persistLongTermMemory?: boolean;
}): RuntimeContext {
  return (createLoop(overrides) as unknown as { ctx: RuntimeContext }).ctx;
}

describe('memoryMode=off 的写侧闸（agentLoop 收口）', () => {
  it('memoryMode=off ⇒ persistLongTermMemory 落 false', () => {
    expect(loopCtx({ memoryMode: 'off' }).persistLongTermMemory).toBe(false);
  });

  it('memoryMode=off 压倒显式 persistLongTermMemory=true（用户承诺不因配置开倒车）', () => {
    expect(loopCtx({ memoryMode: 'off', persistLongTermMemory: true }).persistLongTermMemory).toBe(false);
  });

  it('projectMemoryPolicy=isolated 强制等价 memoryMode=off（读写与近期对话全关）', () => {
    const ctx = loopCtx({ memoryMode: 'auto', projectMemoryPolicy: 'isolated', persistLongTermMemory: true });
    expect(ctx.memoryMode).toBe('off');
    expect(ctx.projectMemoryPolicy).toBe('isolated');
    expect(ctx.persistLongTermMemory).toBe(false);
    expect(ctx.includeRecentConversations).toBe(false);
  });

  it('缺省档不误伤：不传 memoryMode ⇒ 记忆写侧保持默认开', () => {
    expect(loopCtx({}).persistLongTermMemory).toBe(true);
  });

  it("memoryMode='auto' 不改变显式关闭（评测隔离档仍有效）", () => {
    expect(loopCtx({ memoryMode: 'auto', persistLongTermMemory: false }).persistLongTermMemory).toBe(false);
  });

  it('ctx.memoryMode 原样透传（读侧注入跳过与工具 denylist 都看它）', () => {
    expect(loopCtx({ memoryMode: 'off' }).memoryMode).toBe('off');
  });
});

describe('persistentRole 注入与回写遵循 memoryMode=off / persistLongTermMemory=false', () => {
  it('memoryMode=off 时 injectPersistentRoleContext 不读取角色资产且 schedulePersistentRoleWriteBack 不回写', async () => {
    vi.clearAllMocks();
    vi.mocked(resolvePersistentRoleId).mockResolvedValue('analyst');
    vi.mocked(buildRoleContextBlock).mockResolvedValue('<role_assets role="analyst">secret</role_assets>');

    const loop = createLoop({
      memoryMode: 'off',
      messages: [{ id: 'a1', role: 'assistant', content: 'Final answer', timestamp: 2 }],
    });
    const internal = loop as unknown as {
      ctx: RuntimeContext;
      injectPersistentRoleContext: (msg: string) => Promise<string>;
      schedulePersistentRoleWriteBack: (prompt: string, before: Set<string>) => void;
    };
    internal.ctx.persistentRoleId = 'analyst';

    const result = await internal.injectPersistentRoleContext('Hello');
    expect(result).toBe('Hello');
    expect(buildRoleContextBlock).not.toHaveBeenCalled();

    internal.schedulePersistentRoleWriteBack('Hello', new Set());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runRoleWriteBack).not.toHaveBeenCalled();
    expect(recordRoleParticipation).not.toHaveBeenCalled();
  });

  it('persistLongTermMemory=false 时 schedulePersistentRoleWriteBack 不触发角色记忆回写', async () => {
    vi.clearAllMocks();
    const loop = createLoop({
      memoryMode: 'auto',
      persistLongTermMemory: false,
      messages: [{ id: 'a1', role: 'assistant', content: 'Final answer', timestamp: 2 }],
    });
    const internal = loop as unknown as {
      ctx: RuntimeContext;
      schedulePersistentRoleWriteBack: (prompt: string, before: Set<string>) => void;
    };
    internal.ctx.persistentRoleId = 'analyst';

    internal.schedulePersistentRoleWriteBack('Hello', new Set());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runRoleWriteBack).not.toHaveBeenCalled();
    expect(recordRoleParticipation).not.toHaveBeenCalled();
  });

  it('memoryMode=auto 且 persistLongTermMemory=true 时持久化角色上下文与回写照常工作', async () => {
    vi.clearAllMocks();
    vi.mocked(buildRoleContextBlock).mockResolvedValue('<role_assets role="analyst">ctx</role_assets>');
    const loop = createLoop({
      memoryMode: 'auto',
      persistLongTermMemory: true,
      messages: [{ id: 'a1', role: 'assistant', content: 'Final answer', timestamp: 2 }],
    });
    const internal = loop as unknown as {
      ctx: RuntimeContext;
      injectPersistentRoleContext: (msg: string) => Promise<string>;
      schedulePersistentRoleWriteBack: (prompt: string, before: Set<string>) => void;
    };
    internal.ctx.persistentRoleId = 'analyst';

    const injected = await internal.injectPersistentRoleContext('Hello');
    expect(injected).toContain('<role_assets role="analyst">ctx</role_assets>');
    expect(buildRoleContextBlock).toHaveBeenCalledWith('analyst', '/workspace');

    internal.schedulePersistentRoleWriteBack('Hello', new Set());
    await vi.waitFor(() => {
      expect(runRoleWriteBack).toHaveBeenCalledTimes(1);
      expect(recordRoleParticipation).toHaveBeenCalledTimes(1);
    });
  });
});
