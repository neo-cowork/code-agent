// ============================================================================
// 只读硬阈值后只封读、放行写（N-READLOOP-FORCEFINAL-WRITE / FB-253）
//
// 夜巡 2026-09-27：连续只读 15 次后全量 forceFinal 把 Write 也封死，GDPval
// 调研题交不出 docx。本文件钉：15 次只读后 Write / 写文件型 Bash / 产物工具
// 仍执行；第 16 次 Read 被拦。反向变异（HARD_LIMIT 仍 activateForceFinal）立红。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall, ToolResult } from '../../../src/shared/contract';
import { runWithHarnessKnobs } from '../../../src/host/agent/runtime/harnessKnobs';
import { runToolStepGuardRails } from '../../../src/host/agent/runtime/toolStepGuardRails';
import { DoomLoopGuard } from '../../../src/host/agent/runtime/doomLoopGuard';
import { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import { AntiPatternDetector } from '../../../src/host/agent/antiPattern/detector';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { fileReadTracker } from '../../../src/host/tools/fileReadTracker';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { BrowserTool } from '../../../src/host/tools/vision/BrowserTool';
import { BrowserPoolBusyError, browserPool } from '../../../src/host/services/infra/browserPool';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';


const serviceMocks = vi.hoisted(() => ({
  langfuse: {
    startNestedSpan: vi.fn(),
    endSpan: vi.fn(),
  },
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: vi.fn(),
  getAuthService: vi.fn(),
  getBudgetService: vi.fn(),
  getSessionManager: vi.fn(),
  getLangfuseService: () => serviceMocks.langfuse,
  BudgetAlertLevel: {},
}));

vi.mock('../../../src/host/services/citation/citationService', () => ({
  getCitationService: () => ({
    extractAndStore: vi.fn().mockReturnValue([]),
  }),
}));

vi.mock('../../../src/host/services/git/fileWatcherService', () => ({
  getFileWatcherService: () => ({
    getRecentExternalChanges: vi.fn().mockReturnValue([]),
    markAsAgentModified: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/git/gitStatusService', () => ({
  getGitStatusService: () => ({
    onPostToolUse: vi.fn(),
  }),
}));

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    getToolAnnotationsMap: () => new Map(),
    getToolDefinitions: () => [],
  }),
}));

function makeRuntimeContext(overrides: Partial<RuntimeContext> = {}): RuntimeContext {
  const onEvent = vi.fn();
  const telemetryAdapter = {
    onTurnStart: vi.fn(),
    onModelCall: vi.fn(),
    onToolCallStart: vi.fn(),
    onToolCallEnd: vi.fn(),
    onTurnEnd: vi.fn(),
  };

  return {
    systemPrompt: '',
    modelConfig: { provider: 'openai', model: 'gpt-test' } as never,
    toolExecutor: { execute: vi.fn() } as never,
    messages: [],
    onEvent,
    modelRouter: {} as never,
    maxIterations: 10,
    workingDirectory: '/tmp/code-agent-test',
    isDefaultWorkingDirectory: false,
    sessionId: 'session-read-loop-seal',
    persistLongTermMemory: true,
    includeRecentConversations: true,
    circuitBreaker: {
      recordFailure: vi.fn().mockReturnValue(false),
      recordSuccess: vi.fn(),
      generateWarningMessage: vi.fn(),
      generateUserErrorMessage: vi.fn(),
    } as never,
    antiPatternDetector: new AntiPatternDetector(),
    goalTracker: { recordAction: vi.fn() } as never,
    nudgeManager: {
      trackModifiedFile: vi.fn(),
      checkProgressState: vi.fn(),
      checkPostForceExecute: vi.fn(),
    } as never,
    hookMessageBuffer: {} as never,
    messageHistoryCompressor: {} as never,
    autoCompressor: {} as never,
    compressionPipeline: {} as never,
    telemetryAdapter,
    turnTrace: {
      setTurn: vi.fn(),
      record: vi.fn(),
      flush: vi.fn(),
      getEvents: vi.fn().mockReturnValue([]),
    } as never,
    turn: TurnState.forTest({
      currentIterationSpanId: 'iteration-1',
      currentTurnId: 'turn-1',
      turnStartTime: Date.now(),
      effortLevel: 'medium' as never,
    }),
    autoApprovePlan: false,
    enableHooks: true,
    maxStopHookRetries: 0,
    maxToolCallRetries: 0,
    enableToolDeferredLoading: false,
    maxMode: false,
    maxModeCandidates: 1,
    maxStructuredOutputRetries: 0,
    stepByStepMode: false,
    turnQualityState: {},
    goalEvidenceState: { bounces: 0 },
    control: ControlState.forTest({} as never),
    budgetScope: 'foreground',
    consecutiveErrors: 0,
    stats: RunStatsState.forTest({
      traceId: 'trace-1',
      totalInputTokens: 0,
      totalOutputTokens: 0,
      runStartTime: Date.now(),
      totalTokensUsed: 0,
      totalToolCallCount: 0,
    } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    MAX_CONSECUTIVE_COMPACTS: 3,
    contextHealth: ContextHealthState.forTest({ persistentSystemContext: [] } as never),
    artifact: ArtifactState.forTest(),
    enableDeliveryCritic: false,
    ...overrides,
  };
}

function makeEngine(
  execute: (name: string, args: Record<string, unknown>) => Promise<ToolResult>,
  options: { priorReads?: number; backstop?: number } = {},
) {
  const detector = new AntiPatternDetector(options.backstop ? { maxConsecutiveReadCallsBackstop: options.backstop } : {});
  const priorReads = options.priorReads ?? 14;
  for (let index = 0; index < priorReads; index += 1) {
    detector.trackToolExecution('Read', true);
  }
  const ctx = makeRuntimeContext({
    toolExecutor: { execute } as never,
    antiPatternDetector: detector,
  });
  const injectSystemMessage = vi.fn();
  const engine = new ToolExecutionEngine(ctx);
  engine.setModules(
    {
      injectSystemMessage,
      pushPersistentSystemContext: vi.fn(),
      getCurrentAttachments: vi.fn().mockReturnValue([]),
    } as never,
    { emitTaskProgress: vi.fn() } as never,
    { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false), generateAutoContinuationPrompt: vi.fn() } as never,
  );
  return { ctx, engine, injectSystemMessage };
}

describe('ToolExecutionEngine read-loop seal (FB-253)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fileReadTracker.clear();
  });

  afterEach(() => {
    fileReadTracker.clear();
  });

  it('after 15 reads, Write still executes and a follow-up Read without a write stays blocked', async () => {
    const execute = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok ${String(args.file_path ?? args.command ?? '')}`,
    }));
    const { ctx, engine, injectSystemMessage } = makeEngine(execute);

    const [read15] = await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/evidence.txt' } } as ToolCall,
    ]);
    expect(read15).toMatchObject({
      success: false,
      metadata: expect.objectContaining({ readLoopSeal: true, hardLimitPreflight: true }),
    });
    expect(read15.error).toContain('未读完');
    expect(read15.error).toContain('立刻交付');
    expect(read15.error).toContain('已读部分小计');
    expect(read15.error).toContain('否则直接回复');
    expect(read15.error).not.toMatch(/Write|Edit|Bash|Grep/);
    expect(ctx.control.readLoopSealActive).toBe(true);
    expect(ctx.control.forceFinalResponseReason).toBeUndefined();
    expect(injectSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('Stop researching'),
      'file-consistency-guard',
    );
    expect(String(injectSystemMessage.mock.calls[0]?.[0])).toContain('reading was cut off before you finished');
    expect(String(injectSystemMessage.mock.calls[0]?.[0])).toContain('partial subtotal of items read');
    expect(String(injectSystemMessage.mock.calls[0]?.[0])).not.toContain('Do not call any tool');

    const [read16] = await engine.executeToolsWithHooks([
      { id: 'read-16', name: 'Read', arguments: { file_path: '/tmp/evidence.txt' } } as ToolCall,
    ]);
    expect(read16).toMatchObject({
      success: false,
      metadata: expect.objectContaining({ readLoopSeal: true }),
    });
    expect(execute.mock.calls.some((call) => call[0] === 'Read' && call[1]?.file_path === '/tmp/evidence.txt')).toBe(false);
    expect(ctx.control.forceFinalResponseReason).toBeUndefined();
  });

  it('a Bash that already ran and then trips the hard limit is marked executed (not "skipped" in the UI)', async () => {
    const execute = vi.fn(async (): Promise<ToolResult> => ({ toolCallId: '', success: true, output: 'tests passed' }));
    const { ctx, engine } = makeEngine(execute, { priorReads: 0 });
    // 预检按「非只读」放行并真实执行；执行后的只读壳计数（另一套判定）才触顶。
    ctx.antiPatternDetector.isReadOnlyShellCommand = () => false;
    ctx.antiPatternDetector.trackReadOnlyShellCommand = () => 'HARD_LIMIT';

    const [result] = await engine.executeToolsWithHooks([
      { id: 'bash-1', name: 'Bash', arguments: { command: 'npm test -- --grep foo' } } as ToolCall,
    ]);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.metadata).toMatchObject({ readLoopSeal: true, hardLimitPreflight: true, skipped: true, executed: true });
  });

  it('keeps three five-read model rounds below the round hard limit', async () => {
    const execute = vi.fn(async (name: string): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok`,
    }));
    const { ctx, engine } = makeEngine(execute, { priorReads: 0 });

    for (let round = 0; round < 3; round += 1) {
      const results = await engine.executeToolsWithHooks(
        Array.from({ length: 5 }, (_, index) => ({
          id: `parallel-${round}-${index}`,
          name: 'Read',
          arguments: { file_path: `/tmp/parallel-${round}-${index}.txt` },
        })) as ToolCall[],
      );
      expect(results.every((result) => result.success)).toBe(true);
    }

    expect(ctx.control.readLoopSealActive).toBe(false);
    expect(ctx.antiPatternDetector.getConsecutiveReadCount()).toBe(3);
    expect(ctx.antiPatternDetector.getConsecutiveReadCallCount()).toBe(15);
  });

  it('trips the raw-call backstop during eight-read rounds before round 15', async () => {
    const execute = vi.fn(async (name: string): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok`,
    }));
    const { ctx, engine } = makeEngine(execute, { priorReads: 0, backstop: 40 });

    for (let round = 0; round < 5; round += 1) {
      await engine.executeToolsWithHooks(
        Array.from({ length: 8 }, (_, index) => ({
          id: `backstop-${round}-${index}`,
          name: 'Read',
          arguments: { file_path: `/tmp/backstop-${round}-${index}.txt` },
        })) as ToolCall[],
      );
    }

    expect(ctx.antiPatternDetector.getConsecutiveReadCount()).toBe(5);
    expect(ctx.antiPatternDetector.getConsecutiveReadCallCount()).toBe(40);
    expect(ctx.control.readLoopSealActive).toBe(true);
  });

  it('a write-file Bash runs while sealed but does not lift the seal', async () => {
    const execute = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok ${String(args.file_path ?? args.command ?? '')}`,
    }));
    const { ctx, engine } = makeEngine(execute);

    await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/evidence.txt' } } as ToolCall,
    ]);
    expect(ctx.control.readLoopSealActive).toBe(true);

    const [writeBash] = await engine.executeToolsWithHooks([
      { id: 'bash-write', name: 'Bash', arguments: { command: 'python3 -c "Path(\'out.docx\').write_text(\'x\')"' } } as ToolCall,
    ]);
    // 写文件型 Bash 照常执行，但不解封（#2113 审查：Bash 解封会被 mkdir 类命令滥用）。
    expect(writeBash.success).toBe(true);
    expect(ctx.control.readLoopSealActive).toBe(true);

    const [readAfterWrite] = await engine.executeToolsWithHooks([
      { id: 'read-self-check', name: 'Read', arguments: { file_path: '/tmp/out.docx' } } as ToolCall,
    ]);
    expect(readAfterWrite.success).toBe(false);
  });

  it('after a successful Write while sealed, the next Read is allowed', async () => {
    const execute = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok ${String(args.file_path ?? args.command ?? '')}`,
    }));
    const { ctx, engine } = makeEngine(execute);

    await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/evidence.txt' } } as ToolCall,
    ]);
    expect(ctx.control.readLoopSealActive).toBe(true);

    const [write] = await engine.executeToolsWithHooks([
      { id: 'write-docx', name: 'Write', arguments: { file_path: '/tmp/deliverable.docx', content: 'memo' } } as ToolCall,
    ]);
    expect(write.success).toBe(true);
    expect(ctx.control.readLoopSealActive).toBe(false);
    expect(execute).toHaveBeenCalledWith(
      'Write',
      expect.objectContaining({ file_path: '/tmp/deliverable.docx' }),
      expect.anything(),
    );

    const [readAfterWrite] = await engine.executeToolsWithHooks([
      { id: 'read-self-check', name: 'Read', arguments: { file_path: '/tmp/deliverable.docx' } } as ToolCall,
    ]);
    expect(readAfterWrite.success).toBe(true);
    expect(execute).toHaveBeenCalledWith(
      'Read',
      expect.objectContaining({ file_path: '/tmp/deliverable.docx' }),
      expect.anything(),
    );
  });

  it('after the seal is cleared at run end, the next Read is not blocked', async () => {
    const execute = vi.fn(async (name: string): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok`,
    }));
    const { ctx, engine } = makeEngine(execute, { priorReads: 0 });
    ctx.control.activateReadLoopSeal();
    ctx.control.recordBlockedReadDuringReadLoopSeal();

    const [blocked] = await engine.executeToolsWithHooks([
      { id: 'read-sealed', name: 'Read', arguments: { file_path: '/tmp/a.ts' } } as ToolCall,
    ]);
    expect(blocked.success).toBe(false);
    expect(blocked.metadata).toEqual(expect.objectContaining({ readLoopSeal: true }));
    expect(execute).not.toHaveBeenCalled();

    ctx.control.clearReadLoopSeal();

    const [allowed] = await engine.executeToolsWithHooks([
      { id: 'read-after-run', name: 'Read', arguments: { file_path: '/tmp/a.ts' } } as ToolCall,
    ]);
    expect(allowed.success).toBe(true);
    expect(execute).toHaveBeenCalledWith(
      'Read',
      expect.objectContaining({ file_path: '/tmp/a.ts' }),
      expect.anything(),
    );
  });

  it('same-batch Read at the hard limit still lets Write/Edit run', async () => {
    const execute = vi.fn(async (name: string): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok`,
    }));
    const { ctx, engine } = makeEngine(execute);

    const results = await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/a.ts' } } as ToolCall,
      { id: 'write-1', name: 'Write', arguments: { file_path: '/tmp/out.docx', content: 'x' } } as ToolCall,
      { id: 'edit-1', name: 'Edit', arguments: { file_path: '/tmp/out.docx', edits: [{ old_text: 'x', new_text: 'y' }] } } as ToolCall,
    ]);

    expect(results[0]?.success).toBe(false);
    expect(results[1]?.success).toBe(true);
    expect(results[2]?.success).toBe(true);
    expect(execute).toHaveBeenCalledWith('Write', expect.anything(), expect.anything());
    expect(execute).toHaveBeenCalledWith('Edit', expect.anything(), expect.anything());
    expect(ctx.control.forceFinalResponseReason).toBeUndefined();
  });

  it('blocks read-only Bash and still runs write-file Bash and ppt/docx generators', async () => {
    const execute = vi.fn(async (name: string): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: `${name} ok`,
    }));
    const { engine } = makeEngine(execute);

    await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/a.ts' } } as ToolCall,
    ]);

    const results = await engine.executeToolsWithHooks([
      { id: 'bash-cat', name: 'Bash', arguments: { command: 'cat evidence.txt' } } as ToolCall,
      { id: 'bash-write', name: 'Bash', arguments: { command: 'python3 -c "Path(\'out.docx\').write_text(\'x\')"' } } as ToolCall,
      { id: 'ppt', name: 'ppt_generate', arguments: { file_path: '/tmp/out.pptx' } } as ToolCall,
      { id: 'docx', name: 'docx_generate', arguments: { file_path: '/tmp/out.docx' } } as ToolCall,
    ]);

    expect(results[0]).toMatchObject({ success: false, metadata: expect.objectContaining({ readLoopSeal: true }) });
    expect(results[1]?.success).toBe(true);
    // ppt/docx 可能因 schema 校验失败，但不得被只封读拦住（没有 readLoopSeal 元数据）。
    expect(results[2]?.metadata?.readLoopSeal).toBeUndefined();
    expect(results[3]?.metadata?.readLoopSeal).toBeUndefined();
    expect(execute).toHaveBeenCalledWith('Bash', expect.objectContaining({ command: expect.stringContaining('write_text') }), expect.anything());
    expect(execute).not.toHaveBeenCalledWith('Bash', expect.objectContaining({ command: 'cat evidence.txt' }), expect.anything());
  });

  it('does not lift the seal on non-write Bash, so extra blocked reads still escalate', async () => {
    const execute = vi.fn(async (): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: 'ok',
    }));
    const { ctx, engine } = makeEngine(execute);

    await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/a.ts' } } as ToolCall,
    ]);
    expect(ctx.control.readLoopSealActive).toBe(true);

    const [gitLog] = await engine.executeToolsWithHooks([
      { id: 'bash-git-log', name: 'Bash', arguments: { command: 'git log' } } as ToolCall,
    ]);
    expect(gitLog.success).toBe(true);
    expect(ctx.control.readLoopSealActive).toBe(true);

    for (let index = 0; index < 2; index += 1) {
      await engine.executeToolsWithHooks([
        { id: `read-extra-${index}`, name: 'Read', arguments: { file_path: `/tmp/extra-${index}.ts` } } as ToolCall,
      ]);
      expect(ctx.control.forceFinalResponseReason).toBeUndefined();
    }

    await engine.executeToolsWithHooks([
      { id: 'read-escalate', name: 'Read', arguments: { file_path: '/tmp/escalate.ts' } } as ToolCall,
    ]);
    expect(ctx.control.forceFinalResponseReason).toContain('连续只读操作达到硬阈值');
    expect(ctx.control.forceFinalResponsePrompt).toContain('Do not call any tool');
    expect(ctx.control.forceFinalResponsePrompt).toContain('reading was cut off before you finished');
    expect(ctx.control.forceFinalResponsePrompt).toContain('partial subtotal of items read');
    expect(ctx.control.forceFinalResponsePrompt).toContain('never under a heading like "Total"');
  });

  it('escalates to full forceFinal after 3 extra blocked reads', async () => {
    const execute = vi.fn(async (): Promise<ToolResult> => ({
      toolCallId: '',
      success: true,
      output: 'ok',
    }));
    const { ctx, engine } = makeEngine(execute);

    await engine.executeToolsWithHooks([
      { id: 'read-15', name: 'Read', arguments: { file_path: '/tmp/a.ts' } } as ToolCall,
    ]);
    expect(ctx.control.forceFinalResponseReason).toBeUndefined();

    for (let index = 0; index < 2; index += 1) {
      await engine.executeToolsWithHooks([
        { id: `read-extra-${index}`, name: 'Read', arguments: { file_path: `/tmp/extra-${index}.ts` } } as ToolCall,
      ]);
      expect(ctx.control.forceFinalResponseReason).toBeUndefined();
    }

    await engine.executeToolsWithHooks([
      { id: 'read-escalate', name: 'Read', arguments: { file_path: '/tmp/escalate.ts' } } as ToolCall,
    ]);
    expect(ctx.control.forceFinalResponseReason).toContain('连续只读操作达到硬阈值');
    expect(ctx.control.forceFinalResponsePrompt).toContain('Do not call any tool');
    expect(ctx.control.forceFinalResponsePrompt).toContain('reading was cut off before you finished');
    expect(ctx.control.forceFinalResponsePrompt).toContain('partial subtotal of items read');
    expect(ctx.control.forceFinalResponsePrompt).toContain('never under a heading like "Total"');
  });
});


describe('Browser capacity across tool batches', () => {
  it.each([false, true])('ends the turn after two actual failures (split batch: %s)', async (splitBatch) => {
    const acquire = vi.spyOn(browserPool, 'acquire').mockImplementation(() => {
      throw new BrowserPoolBusyError(4);
    });
    try {
      const execute = vi.fn(async (_name: string, args: Record<string, unknown>): Promise<ToolResult> => ({
        toolCallId: '',
        ...await BrowserTool.execute(args, {
          agentId: 'capacity-agent', workingDirectory: process.cwd(), requestPermission: async () => true,
        }),
      }));
      const { ctx, engine } = makeEngine(execute, { priorReads: 0 });
      const calls = ['one', 'two', 'three', 'four'].map((id) => ({
        id, name: 'Browser', arguments: { action: 'list_tabs' },
      }));
      ctx.turn.beginRun('Read the portal in the browser');
      if (splitBatch) {
        const [first] = await engine.executeToolsWithHooks(calls.slice(0, 1));
        expect(first.metadata?.code).toBe('BROWSER_POOL_BUSY');
        expect(ctx.control.forceFinalResponseReason).toBeUndefined();
        ctx.turn.beginTurn('next-model-batch', 'iteration-2');
      }
      const results = await engine.executeToolsWithHooks(splitBatch ? calls.slice(1) : calls);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(results.at(-3)).toMatchObject({
        userMessage: 'The browser is busy with other conversations. Please try again after one finishes.',
        metadata: { code: 'BROWSER_POOL_BUSY' },
      });
      for (const result of results.slice(-2)) {
        expect(result).toMatchObject({
          userMessage: 'The browser is busy with other conversations. Please try again after one finishes.',
          metadata: { skipped: true },
        });
      }
      expect(ctx.control.forceFinalResponseReason).toBe('BROWSER_POOL_BUSY');

      ctx.control.clearForceFinalResponse();
      ctx.turn.beginRun('请读取浏览器里的门户');
      const [newTurn] = await engine.executeToolsWithHooks([{ ...calls[0], id: 'new-turn' }]);
      expect(acquire).toHaveBeenCalledTimes(3);
      expect(newTurn.userMessage).toBe('浏览器正在处理其他会话。请等其中一个会话结束后再试。');
      expect(ctx.control.forceFinalResponseReason).toBeUndefined();
    } finally {
      acquire.mockRestore();
    }
  });
});

describe('read budget through step guard rails and engine preflight', () => {
  function scenario(defaultName = 'Read') {
    let output = '';
    const { ctx, engine, injectSystemMessage } = makeEngine(async () => ({
      toolCallId: '', success: true, output,
    }), { priorReads: 0 });
    const guard = new DoomLoopGuard();
    let round = 0;
    async function step(content: string, batch: number | Pick<ToolCall, 'name' | 'arguments'> = 1, mismatch = false) {
      const count = typeof batch === 'number' ? batch : 1;
      const call = typeof batch === 'number' ? undefined : batch;
      const name = call?.name ?? defaultName;
      output = content;
      round++;
      const toolCalls = Array.from({ length: count }, (_, i) => ({
        id: 'call-' + round + '-' + i, name,
        arguments: call?.arguments ?? (name === 'Grep' ? { pattern: 'query' + round } : { file_path: '/tmp/item-' + round + '-' + i }),
      })) as ToolCall[];
      const { outcome, toolAction } = await runToolStepGuardRails({
        ctx, guard, toolCalls, iterations: round, inject: injectSystemMessage,
        warden: { reviewToolStep: async () => ({ kind: 'none' }) } as never,
        runTools: async () => {
          const results = await engine.executeToolsWithHooks(toolCalls);
          const toolResults = results.map((result, i) => ({
            ...result, toolCallId: mismatch ? (count === 1 ? 'unknown' : toolCalls[0].id) : toolCalls[i].id,
          }));
          ctx.messages.push({ role: 'assistant', toolCalls } as never, { role: 'tool', toolResults } as never);
          return results;
        },
      });
      expect(outcome).toBe('proceed');
      return toolAction!;
    }
    return { step, ctx, notices: () => injectSystemMessage.mock.calls.map(([text]) => String(text)) };
  }

  const sameFile = { name: 'Read', arguments: { file_path: '/tmp/voucher.md' } };

  it.each(['zoom', 'check_permissions', 'health_report', 'check_for_update'])(
    'keeps the read streak and file digest across cua %s', async action => {
      await runWithHarnessKnobs({ 'readLoop.repeatRoundLimit': 1 }, async () => {
        const { step, ctx } = scenario();
        const detector = ctx.antiPatternDetector;
        await step('voucher', sameFile);
        expect(detector.getConsecutiveReadCount()).toBe(1);
        const observation = { name: 'mcp__cua-driver__' + action, arguments: {} };
        expect((await step('desktop', observation))[0].success).toBe(true);
        expect(detector.getConsecutiveReadCount()).toBe(2);
        expect(ctx.control.readLoopSealActive).toBe(false);
        expect((await step('voucher', sameFile))[0].success).toBe(true);
        expect(detector.getConsecutiveReadCount()).toBe(3);
        expect(detector.getConsecutiveReadCallCount()).toBe(3);
        expect(ctx.control.readLoopSealActive).toBe(true);
        expect((await step('blocked'))[0].metadata?.readLoopSeal).toBe(true);
      });
    },
  );

  it('resets the read streak and file digest after a successful cua click', async () => {
    await runWithHarnessKnobs({ 'readLoop.repeatRoundLimit': 1 }, async () => {
      const { step, ctx } = scenario();
      await step('voucher', sameFile);
      expect(ctx.antiPatternDetector.getConsecutiveReadCount()).toBe(1);
      const click = { name: 'mcp__cua-driver__click', arguments: { x: 42, y: 56 } };
      expect((await step('clicked', click))[0].success).toBe(true);
      expect(ctx.antiPatternDetector.getConsecutiveReadCount()).toBe(0);
      expect(ctx.antiPatternDetector.getConsecutiveReadCallCount()).toBe(0);
      await step('voucher', sameFile);
      expect(ctx.antiPatternDetector.getConsecutiveReadCount()).toBe(1);
      expect(ctx.control.readLoopSealActive).toBe(false);
    });
  });

  it('allows 24 serial Reads with distinct results without soft warnings', async () => {
    const { step, ctx, notices } = scenario();
    for (let i = 0; i < 24; i++) {
      expect((await step('voucher ' + i))[0].success).toBe(true);
      expect(ctx.control.readLoopSealActive).toBe(false);
    }
    expect(notices().join('')).not.toContain('critical-warning');
  });

  it.each(['order number', 'UUID'])('keeps distinct %s values across 24 Read paths', async kind => {
    const { step, ctx } = scenario();
    for (let i = 0; i < 24; i++) {
      const id = kind === 'UUID' ? 'bbe37ac2-356b-474a-b07f-' + String(i).padStart(12, '0') : String(1700000000000 + i);
      expect((await step('order ' + id))[0].success).toBe(true);
      expect(ctx.control.readLoopSealActive).toBe(false);
    }
  });

  it.each(['Read', 'Grep'])('seals after 15 repeat results despite varying %s arguments', async name => {
    const { step, ctx, notices } = scenario(name);
    await step('same');
    for (let i = 1; i <= 15; i++) {
      expect((await step('same'))[0].success).toBe(true);
      expect(ctx.control.readLoopSealActive).toBe(i === 15);
      expect(notices().join('').includes('critical-warning')).toBe(i >= 5);
    }
    expect((await step('blocked'))[0].metadata?.readLoopSeal).toBe(true);
  });

  it('warns once at 50 and seals at round 60 with fresh content', async () => {
    const { step, notices } = scenario();
    for (let i = 1; i <= 60; i++) {
      expect((await step('page ' + i))[0].success).toBe(i < 60);
      expect(notices().filter(text => text.includes('budget ends soon'))).toHaveLength(i >= 50 ? 1 : 0);
    }
    expect(notices().join('')).toContain('reading was cut off before you finished');
    expect(notices().join('')).toContain('partial subtotal');
    expect(notices().join('')).toContain('Never use a heading like "Total"');
  });

  it('blocks call 120 in parallel rounds', async () => {
    const { step, ctx } = scenario();
    for (let i = 1; i <= 12; i++) {
      const results = await step('page ' + i, 10);
      expect(results.filter(result => result.success)).toHaveLength(i === 12 ? 9 : 10);
    }
    expect(ctx.control.readLoopSealActive).toBe(true);
  });

  it('reads each scoped knob at check time', async () => {
    const a = scenario();
    await runWithHarnessKnobs({ 'readLoop.noveltyRoundLimit': 2 }, async () => {
      expect((await a.step('first'))[0].success).toBe(true);
      expect((await a.step('second'))[0].metadata?.readLoopSeal).toBe(true);
    });
    const b = scenario();
    await runWithHarnessKnobs({ 'readLoop.repeatRoundLimit': 1 }, async () => {
      await b.step('first');
      b.ctx.antiPatternDetector.markSemanticProgress('test');
      await b.step('first');
      expect(b.ctx.control.readLoopSealActive).toBe(false);
      await b.step('first');
      expect(b.ctx.control.readLoopSealActive).toBe(true);
      const missing = scenario();
      await missing.step('unmatched', 1, true);
      expect(missing.ctx.control.readLoopSealActive).toBe(true);
      const duplicate = scenario();
      await duplicate.step('one result twice', 2, true);
      expect(duplicate.ctx.control.readLoopSealActive).toBe(true);
    });
    const c = scenario();
    await runWithHarnessKnobs({ 'readLoop.readCallBackstop': 2 }, async () => {
      expect((await c.step('parallel', 2)).map(result => result.success)).toEqual([true, false]);
    });
  });
});
