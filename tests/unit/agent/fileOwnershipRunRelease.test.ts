// A finished run releases its file claims: success, thrown failure and cancel, for a
// foreground run and an auxiliary (delegate_task-style) run, plus a child with a
// generated identity. Production entry: AgentLoop.run (real end-of-run
// cleanup) → real ToolExecutor → real Write handler; child via SubagentExecutor.execute.
// Only the model turn is stubbed (ConversationRuntime.run issues the tool calls itself).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

const probe = vi.hoisted(() => ({
  body: undefined as undefined | ((ctx: RuntimeContext, cancelled: Promise<void>) => Promise<void>),
  responses: [] as Array<Record<string, unknown> | (() => never)>,
}));

vi.mock('../../../src/host/agent/runtime/conversationRuntime', () => ({
  ConversationRuntime: class {
    private cancelRun: () => void = () => {};
    private readonly cancelled = new Promise<void>((resolve) => { this.cancelRun = resolve; });
    constructor(private readonly ctx: RuntimeContext) {}
    setModules(): void {}
    async run(): Promise<void> {
      await (probe.body as NonNullable<typeof probe.body>)(this.ctx, this.cancelled);
    }
    async cancel(): Promise<void> { this.cancelRun(); }
    wasInterrupted(): boolean { return false; }
  },
}));
vi.mock('../../../src/host/agent/runtime/toolExecutionEngine', () => ({
  ToolExecutionEngine: class { setModules(): void {} resetRepairGate(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({ ContextAssembly: class { setModules(): void {} } }));
vi.mock('../../../src/host/agent/runtime/runFinalizer', () => ({ RunFinalizer: class { setModules(): void {} } }));
vi.mock('../../../src/host/agent/runtime/learningPipeline', () => ({ LearningPipeline: class {} }));
vi.mock('../../../src/host/agent/runtime/runtimeStatePersistence', () => ({ loadPersistedRuntimeState: vi.fn(() => null) }));
vi.mock('../../../src/host/agent/runtime/scaffoldProfile', () => ({
  resolveScaffoldProfileForModel: vi.fn(() => ({ tier: 'standard', auditNudgeIntervalMultiplier: 1 })),
}));
vi.mock('../../../src/host/agent/runtime/turnCostPersistence', () => ({
  createTurnCostEventHandler: vi.fn(({ onEvent }: { onEvent: (event: unknown) => void }) => onEvent),
}));
vi.mock('../../../src/host/agent/persistentRoleResolution', () => ({ resolvePersistentRoleId: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/agent/capabilityGapTurnRecorder', () => ({ recordCapabilityGapTurn: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/services/cloud/featureFlagService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMaxIterations: vi.fn(() => 1),
}));
vi.mock('../../../src/host/services/skills/comboRecorder', () => ({
  getComboRecorder: () => ({ startRecording: vi.fn(), markTurn: vi.fn() }),
}));
vi.mock('../../../src/host/context/autoCompressor', () => ({ getAutoCompressor: vi.fn(() => ({})) }));
vi.mock('../../../src/host/telemetry/telemetryAdapter', () => ({ createTelemetryAdapter: vi.fn(() => ({})) }));
vi.mock('../../../src/host/agent/metricsCollector', () => ({ composeTelemetryAdapters: vi.fn((adapter: unknown) => adapter) }));
vi.mock('../../../src/host/model/modelRouter', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ModelRouter: class {
    inference = vi.fn(async () => {
      const response = probe.responses.shift();
      if (!response) throw new Error('Missing mocked inference response');
      return typeof response === 'function' ? response() : response;
    });
  },
}));
vi.mock('../../../src/host/model/adapters/aiSdkAdapter', () => ({
  aiSdkSupportsProvider: () => false,
  inferenceViaAiSdk: vi.fn(),
}));

import type { AgentLoopConfig } from '../../../src/host/agent/loopTypes';
import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { SubagentExecutor } from '../../../src/host/agent/subagentExecutor';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

describe('a finished run releases its file claims (real AgentLoop.run + real ToolExecutor)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-ownership-release-data-'));
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-ownership-release-ws-')));
  let n = 0;
  let sessionId: string;

  beforeAll(() => {
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    getProtocolRegistry();
  });
  afterAll(() => {
    delete process.env.CODE_AGENT_DATA_DIR;
    for (const dir of [dataDir, workspace]) fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    sessionId = `ownership-release-${++n}`;
    probe.responses.length = 0;
    resetPermissionModeManager();
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
  });

  async function write(agentId: string, runId: string, file: string, content: string) {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async () => ({ approved: true }),
    });
    executor.setAuditEnabled(false);
    const filePath = path.join(workspace, file);
    const options = { sessionId, agentId, runId, abortSignal: new AbortController().signal };
    // Overwriting needs a prior Read by the same agent (read-before-write guard); Read claims nothing.
    if (fs.existsSync(filePath)) await executor.execute('Read', { file_path: filePath }, options);
    return executor.execute('Write', { file_path: filePath, content }, options);
  }

  function newLoop(agentId: string, extra: Pick<AgentLoopConfig, 'publishContextHealth'>) {
    return new AgentLoop({
      modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'test' },
      toolExecutor: {} as never,
      messages: [{ id: `u-${++n}`, role: 'user', content: 'Write the brief', timestamp: 1 } as never],
      onEvent: vi.fn(),
      workingDirectory: workspace,
      sessionId,
      agentId,
      enableHooks: false,
      ...extra,
    });
  }

  const runKinds = {
    foreground: { agentId: 'Editor', config: {} },
    auxiliary: { agentId: 'default', config: { publishContextHealth: false } },
  } as const;
  const endings = ['success', 'thrown failure', 'cancel'] as const;
  const cases = (Object.keys(runKinds) as Array<keyof typeof runKinds>)
    .flatMap((kind) => endings.map((ending) => [kind, ending] as const));

  it.each(cases)('%s run, %s: afterwards another actor in the session can write the same file', async (kind, ending) => {
    const { agentId, config } = runKinds[kind];
    const file = `brief-${n}.md`;
    let ownWrite: Awaited<ReturnType<typeof write>> | undefined;
    let whileLive: Awaited<ReturnType<typeof write>> | undefined;
    let wrote!: () => void;
    const written = new Promise<void>((resolve) => { wrote = resolve; });
    probe.body = async (ctx, cancelled) => {
      ownWrite = await write(agentId, ctx.runId as string, file, `from ${agentId}`);
      whileLive = await write('other', 'other-run', file, 'from other');
      wrote();
      if (ending === 'thrown failure') throw new Error('model turn crashed');
      if (ending === 'cancel') await cancelled;
    };
    const loop = newLoop(agentId, config);
    const running = loop.run('Write the brief');
    await written;
    if (ending === 'cancel') await loop.cancel();
    if (ending === 'thrown failure') await expect(running).rejects.toThrow('model turn crashed');
    else await running;

    expect(ownWrite, JSON.stringify(ownWrite)).toMatchObject({ success: true });
    expect(whileLive?.metadata?.code).toBe('WRITE_OWNERSHIP_CONFLICT');
    const after = await write('other', 'other-run', file, 'from other after the run');
    expect(after, JSON.stringify(after)).toMatchObject({ success: true });
    expect(fs.readFileSync(path.join(workspace, file), 'utf8')).toBe('from other after the run');
  });

  it.each(['success', 'failure', 'cancel'])('child %s releases only its own claims before the parent run ends', async (ending) => {
    const controller = new AbortController();
    const parentFile = `parent-${n}.md`;
    const childFile = `child-${n}.md`;
    const observed: Record<string, unknown> = {};
    probe.responses.push(
      {
        type: 'tool_use', content: '',
        toolCalls: [{ id: 'child-write', name: 'Write', arguments: { file_path: path.join(workspace, childFile), content: 'from child' } }],
        usage: { inputTokens: 1, outputTokens: 1 },
      },
      ending === 'success'
        ? { type: 'text', content: 'Child done.', usage: { inputTokens: 1, outputTokens: 1 } }
        : () => {
          if (ending === 'cancel') {
            controller.abort();
            controller.signal.throwIfAborted();
          }
          throw new Error('Injected inference failure');
        },
    );
    probe.body = async (ctx) => {
      observed.parentWrite = await write('default', ctx.runId as string, parentFile, 'from parent');
      observed.child = await new SubagentExecutor().execute({
        prompt: 'Write the child file',
        config: { name: 'Skill:child', systemPrompt: 'Write the file.', availableTools: ['Write'], maxIterations: 3 },
        context: {
          sessionId,
          runId: ctx.runId,
          agentId: 'default',
          cwd: workspace,
          modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'test' },
          resolver: getToolResolver(),
          permission: { request: async () => true },
          events: { emit() { /* not under test */ } },
          abortSignal: controller.signal,
        },
      } as never).catch((error: unknown) => error);
      observed.parentAfterChild = await write('other', 'other-run', parentFile, 'from other');
      observed.originalChildFile = fs.readFileSync(path.join(workspace, childFile), 'utf8');
      observed.childWhileParentLive = await write('default', ctx.runId as string, childFile, 'from parent after child');
    };

    await newLoop('default', {}).run('Write the brief');

    expect(observed.parentWrite).toMatchObject({ success: true });
    if (ending === 'success') expect(observed.child).toMatchObject({ success: true });
    if (ending === 'failure') expect(observed.child).toMatchObject({ message: 'Injected inference failure' });
    if (ending === 'cancel') {
      expect(controller.signal.aborted).toBe(true);
      expect(observed.child).toMatchObject({ name: 'AbortError' });
    }
    expect(observed.originalChildFile).toBe('from child');
    expect((observed.parentAfterChild as { metadata?: { code?: string } }).metadata?.code).toBe('WRITE_OWNERSHIP_CONFLICT');
    expect(observed.childWhileParentLive).toMatchObject({ success: true });
    expect(await write('other', 'other-run', childFile, 'from other after the parent')).toMatchObject({ success: true });
  });
});
