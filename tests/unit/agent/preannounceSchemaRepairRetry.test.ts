// Schema repair of delegate_task must reuse the one preview already shown for this
// user submission. The first rejection comes from ToolExecutionEngine.executeSingleTool
// (production validateToolArgs + the real delegate_task schema). The retry is the same
// inference() entry, and only runs when hasOnlySoftValidationFailures says so.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import { inference } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { hasOnlySoftValidationFailures } from '../../../src/host/agent/runtime/messageProcessorHelpers';
import { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { BACKGROUND_TASK_PREANNOUNCE } from '../../../src/shared/constants/backgroundTaskPreannounce';
import type { AgentEvent, Message } from '../../../src/shared/contract';

const { mockGetApiKey, mockGetSettings } = vi.hoisted(() => ({
  mockGetApiKey: vi.fn(() => 'mock-key'),
  mockGetSettings: vi.fn(() => ({ models: { providers: {} }, ui: { language: 'zh' as 'zh' | 'en' } })),
}));

vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: mockGetApiKey, getSettings: mockGetSettings }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({ startGenerationInSpan: vi.fn(), endGeneration: vi.fn() }),
  getSessionManager: () => ({ addMessageToSession: vi.fn(() => Promise.resolve()) }),
}));

vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), browser: vi.fn(), tool: vi.fn() },
}));

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/tools/dispatch/toolDefinitions')>();
  return {
    ...actual,
    getAllToolDefinitions: () => {
      const delegate = actual.getToolDefinitionWithCloudMeta('delegate_task');
      if (!delegate) throw new Error('delegate_task schema missing from protocol registry');
      return [delegate];
    },
    getCoreToolDefinitions: () => [],
    getLoadedDeferredToolDefinitions: () => [],
    withDesignCanvasTools: <T,>(tools: T) => tools,
    withoutGenericMediaToolsInDesign: <T,>(tools: T) => tools,
    withEventReplyTools: <T,>(tools: T) => tools,
  };
});

vi.mock('../../../src/host/session/streamSnapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/session/streamSnapshot')>();
  return { ...actual, createSnapshotHandler: vi.fn().mockReturnValue(vi.fn()) };
});

vi.mock('../../../src/host/context/tokenOptimizer', () => ({
  estimateModelMessageTokens: vi.fn().mockReturnValue(12),
  estimateTokens: vi.fn().mockReturnValue(5),
}));

vi.mock('../../../src/host/model/modelRouter', () => ({
  ContextLengthExceededError: class ContextLengthExceededError extends Error {
    requestedTokens = 0;
    maxTokens = 0;
    provider = 'mock';
  },
}));

vi.mock('../../../src/host/prompts/builder', () => ({
  needsArtifactTaskBrief: vi.fn(() => false),
}));

vi.mock('../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: vi.fn(),
}));

const USER_REQUEST = '整理三份笔记';
const NEXT_REQUEST = '汇总会议';
const NAMED = BACKGROUND_TASK_PREANNOUNCE.zh.named.replace('{title}', USER_REQUEST);
const NEXT_NAMED = BACKGROUND_TASK_PREANNOUNCE.zh.named.replace('{title}', NEXT_REQUEST);

function buildCtx(): ContextAssemblyCtx {
  const onEvent = vi.fn();
  const modelRouter = {
    inference: vi.fn(),
    detectRequiredCapabilities: vi.fn().mockReturnValue([]),
    getModelInfo: vi.fn().mockReturnValue({ supportsVision: true, supportsTool: true, capabilities: ['general'] }),
    getFallbackConfig: vi.fn().mockReturnValue(null),
    getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
  };
  const runtime = {
    enableToolDeferredLoading: false,
    allowedToolNames: ['delegate_task'],
    historyVisibility: 'visible',
    toolExecutor: { getExecutionTopology: () => 'main' },
    stats: RunStatsState.forTest({ traceId: 'trace-preannounce' } as never),
    turn: TurnState.forTest({ currentIterationSpanId: 'span-1', currentTurnId: 'turn-1', effortLevel: 'medium' }),
    sessionId: 'session-preannounce',
    runId: 'run-preannounce',
    workingDirectory: '/tmp',
    modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'mock-key', temperature: 0, maxTokens: 4096 },
    modelRouter,
    onEvent,
    control: ControlState.forTest(),
    contextHealth: ContextHealthState.forTest(),
    messages: [] as Message[],
    artifact: ArtifactState.forTest(),
    persistMessage: vi.fn(async () => undefined),
  };
  return {
    runtime,
    compressionRecovery: { _autoCompactPaused: false, _summaryFailureStreak: 0, _summaryCooldownUntil: 0 },
    inferenceRecovery: {
      _artifactNonStreamingRetried: false,
      _artifactRepairCompactWriteRetried: false,
      _networkRetried: false,
      consecutiveStreamBreakRounds: 0,
    },
    taskProgress: { emitTaskProgress: vi.fn() },
    recordTokenUsage: vi.fn(),
    inference: vi.fn(),
    buildModelMessages: vi.fn().mockResolvedValue([{ role: 'user', content: USER_REQUEST }]),
    checkAndAutoCompress: vi.fn(),
    generateId: vi.fn(() => 'asst-1'),
    recordContextEventsForMessage: vi.fn(),
  } as unknown as ContextAssemblyCtx;
}

function contentDeltas(ctx: ContextAssemblyCtx): string[] {
  return vi.mocked(ctx.runtime.onEvent).mock.calls
    .map(([event]) => event as AgentEvent)
    .filter((event) => event.type === 'message_delta')
    .map((event) => (event.data as { path?: string; text?: string }))
    .filter((data) => data.path === 'content')
    .map((data) => data.text ?? '');
}

function toolStarts(ctx: ContextAssemblyCtx): AgentEvent[] {
  return vi.mocked(ctx.runtime.onEvent).mock.calls
    .map(([event]) => event as AgentEvent)
    .filter((event) => event.type === 'stream_tool_call_start');
}

describe('delegate_task schema repair reuses one preannounce', () => {
  const prevEngine = process.env.CODE_AGENT_MODEL_ENGINE;

  beforeAll(() => {
    const registry = getProtocolRegistry();
    expect(registry.has('delegate_task')).toBe(true);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetApiKey.mockReturnValue('mock-key');
    mockGetSettings.mockReturnValue({ models: { providers: {} }, ui: { language: 'zh' } });
    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
  });

  afterEach(() => {
    if (prevEngine === undefined) delete process.env.CODE_AGENT_MODEL_ENGINE;
    else process.env.CODE_AGENT_MODEL_ENGINE = prevEngine;
  });

  it('keeps a single preview when the first delegate_task fails validation and the model repairs it', async () => {
    const ctx = buildCtx();
    const missingArguments = {
      title: USER_REQUEST,
      short_name: '笔记',
      submission_key: 'sub-1',
      prompt: USER_REQUEST,
    };
    const repairedArguments = { ...missingArguments, lane_key: 'weekly-notes' };
    let attempt = 0;
    ctx.runtime.modelRouter.inference = vi.fn((_messages, _tools, _config, onStream) => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve(onStream?.({
          type: 'tool_call_start',
          toolCall: { index: 0, id: 'call-missing', name: 'delegate_task' },
        })).then(() => ({
          type: 'tool_use' as const,
          content: '',
          toolCalls: [{ id: 'call-missing', name: 'delegate_task', arguments: missingArguments }],
        }));
      }
      return Promise.resolve(onStream?.({
        type: 'tool_call_start',
        toolCall: { index: 0, id: 'call-fixed', name: 'delegate_task' },
      })).then(() => ({
        type: 'tool_use' as const,
        content: '',
        toolCalls: [{ id: 'call-fixed', name: 'delegate_task', arguments: repairedArguments }],
      }));
    });

    const firstResponse = await inference(ctx);
    const stored: Message = {
      id: 'asst-1',
      role: 'assistant',
      content: firstResponse.content ?? '',
      timestamp: 1,
      metadata: firstResponse.backgroundTaskPreannounce
        ? { backgroundTaskPreannounce: { ...firstResponse.backgroundTaskPreannounce } }
        : undefined,
    };
    ctx.runtime.messages.push(stored);

    const engine = new ToolExecutionEngine(ctx.runtime as never);
    engine.setModules(
      { injectSystemMessage: vi.fn(), pushPersistentSystemContext: vi.fn(), getCurrentAttachments: vi.fn().mockReturnValue([]) } as never,
      { emitTaskProgress: vi.fn() } as never,
      { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false) } as never,
    );
    const firstResult = await engine.executeSingleTool(firstResponse.toolCalls![0], 0, 1);
    expect(firstResult.success).toBe(false);
    expect(firstResult.metadata?.validationFailed).toBe(true);
    expect(JSON.stringify(firstResult.metadata?.validationIssues)).toContain('lane_key');
    expect(hasOnlySoftValidationFailures([firstResult])).toBe(true);
    ctx.runtime.messages.push({
      id: 'tool-1',
      role: 'tool',
      content: firstResult.error ?? '',
      timestamp: 2,
      toolResults: [firstResult],
    });

    ctx.runtime.turn.beginTurn('turn-2', 'span-2');
    const secondResponse = await inference(ctx);
    expect(contentDeltas(ctx)).toEqual([NAMED]);
    expect(ctx.runtime.turn.submissionCommandCenterPreannounce).toBe(NAMED);
    expect(ctx.runtime.turn.submissionCommandCenterPreannouncePublished).toBe(true);
    expect(toolStarts(ctx)).toHaveLength(2);
    expect(stored.metadata?.backgroundTaskPreannounce?.toolCallId).toBe('call-fixed');
    expect(stored.content).toBe(NAMED);
    expect(secondResponse.content ?? '').not.toContain(NAMED);
    expect(secondResponse.backgroundTaskPreannounce).toBeUndefined();
    expect(ctx.runtime.messages.filter((message) => message.role === 'assistant' && message.content.includes(NAMED))).toHaveLength(1);
    expect(vi.mocked(ctx.runtime.persistMessage!).mock.calls.map(([message]) => message?.metadata?.backgroundTaskPreannounce?.toolCallId)).toEqual(['call-fixed']);

    ctx.runtime.turn.beginRun(NEXT_REQUEST);
    ctx.runtime.messages.splice(0, ctx.runtime.messages.length, {
      id: 'user-2', role: 'user', content: NEXT_REQUEST, timestamp: 2,
    });
    ctx.buildModelMessages = vi.fn().mockResolvedValue([{ role: 'user', content: NEXT_REQUEST }]);
    ctx.runtime.modelRouter.inference = vi.fn((_messages, _tools, _config, onStream) => (
      Promise.resolve(onStream?.({
        type: 'tool_call_start',
        toolCall: { index: 0, id: 'call-next', name: 'delegate_task' },
      })).then(() => ({
        type: 'tool_use' as const,
        content: '',
        toolCalls: [{ id: 'call-next', name: 'delegate_task', arguments: { ...repairedArguments, title: NEXT_REQUEST, prompt: NEXT_REQUEST } }],
      }))
    ));
    const thirdResponse = await inference(ctx);
    expect(thirdResponse.content).toContain(NEXT_NAMED);
    expect(contentDeltas(ctx).filter((text) => text === NEXT_NAMED)).toEqual([NEXT_NAMED]);

    await new ConversationRuntime(ctx.runtime as never).cancel('user');
    const cancelled = vi.mocked(ctx.runtime.persistMessage!).mock.calls.at(-1)?.[0];
    expect(cancelled?.content).toBe('[cancelled]');
    expect(cancelled?.content).not.toContain(NEXT_NAMED);
    expect(cancelled?.content).not.toContain('汇总');
    expect(ctx.runtime.turn.toolsUsedInTurn).not.toContain('delegate_task');
  });

  const validArguments = {
    title: USER_REQUEST,
    short_name: '笔记',
    submission_key: 'sub-1',
    prompt: USER_REQUEST,
    lane_key: 'weekly-notes',
  };

  function armTool(ctx: ContextAssemblyCtx, id: string, name: string, args: Record<string, unknown>) {
    ctx.runtime.modelRouter.inference = vi.fn((_messages, _tools, _config, onStream) => (
      Promise.resolve(onStream?.({
        type: 'tool_call_start',
        toolCall: { index: 0, id, name },
      })).then(() => ({
        type: 'tool_use' as const,
        content: '',
        toolCalls: [{ id, name, arguments: args }],
      }))
    ));
  }

  async function publishFirstPreview(ctx: ContextAssemblyCtx, callId: string): Promise<Message> {
    armTool(ctx, callId, 'delegate_task', validArguments);
    const firstResponse = await inference(ctx);
    const stored: Message = {
      id: 'asst-1',
      role: 'assistant',
      content: firstResponse.content ?? '',
      timestamp: 1,
      metadata: firstResponse.backgroundTaskPreannounce
        ? { backgroundTaskPreannounce: { ...firstResponse.backgroundTaskPreannounce } }
        : undefined,
    };
    ctx.runtime.messages.push(stored);
    return stored;
  }

  it('keeps the published preview when the same submission delegates again', async () => {
    const ctx = buildCtx();
    const stored = await publishFirstPreview(ctx, 'call-first');
    ctx.runtime.messages.push({
      id: 'tool-ok',
      role: 'tool',
      content: 'started',
      timestamp: 2,
      toolResults: [{ toolCallId: 'call-first', success: true, output: 'started' }],
    });

    ctx.runtime.turn.beginTurn('turn-2', 'span-2');
    armTool(ctx, 'call-again', 'delegate_task', { ...validArguments, submission_key: 'sub-2' });
    const secondResponse = await inference(ctx);

    expect(contentDeltas(ctx)).toEqual([NAMED, NAMED]);
    expect(stored.metadata?.backgroundTaskPreannounce).toEqual({
      text: NAMED,
      title: USER_REQUEST,
      toolCallId: 'call-first',
    });
    expect(stored.content).toBe(NAMED);
    expect(secondResponse.backgroundTaskPreannounce).toEqual({
      text: NAMED,
      title: USER_REQUEST,
      toolCallId: 'call-again',
    });
    expect(secondResponse.content).toBe(NAMED);
    expect(vi.mocked(ctx.runtime.persistMessage!).mock.calls).toEqual([]);
  });

  it('keeps the published preview when the user interjects after a validation failure', async () => {
    const ctx = buildCtx();
    armTool(ctx, 'call-missing', 'delegate_task', {
      title: USER_REQUEST,
      short_name: '笔记',
      submission_key: 'sub-1',
      prompt: USER_REQUEST,
    });
    const firstResponse = await inference(ctx);
    const stored: Message = {
      id: 'asst-1',
      role: 'assistant',
      content: firstResponse.content ?? '',
      timestamp: 1,
      metadata: firstResponse.backgroundTaskPreannounce
        ? { backgroundTaskPreannounce: { ...firstResponse.backgroundTaskPreannounce } }
        : undefined,
    };
    ctx.runtime.messages.push(stored);
    const engine = new ToolExecutionEngine(ctx.runtime as never);
    engine.setModules(
      { injectSystemMessage: vi.fn(), pushPersistentSystemContext: vi.fn(), getCurrentAttachments: vi.fn().mockReturnValue([]) } as never,
      { emitTaskProgress: vi.fn() } as never,
      { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false) } as never,
    );
    const failed = await engine.executeSingleTool(firstResponse.toolCalls![0], 0, 1);
    expect(failed.metadata?.validationFailed).toBe(true);
    ctx.runtime.messages.push({
      id: 'tool-failed',
      role: 'tool',
      content: failed.error ?? '',
      timestamp: 2,
      toolResults: [failed],
    });
    ctx.runtime.messages.push({
      id: 'user-steer',
      role: 'user',
      content: NEXT_REQUEST,
      timestamp: 3,
      metadata: { runtimeSteer: true },
    });
    ctx.buildModelMessages = vi.fn().mockResolvedValue([{ role: 'user', content: NEXT_REQUEST }]);

    ctx.runtime.turn.beginTurn('turn-2', 'span-2');
    armTool(ctx, 'call-steer', 'delegate_task', { ...validArguments, title: NEXT_REQUEST, prompt: NEXT_REQUEST });
    const secondResponse = await inference(ctx);

    expect(contentDeltas(ctx)).toEqual([NAMED, NEXT_NAMED]);
    expect(stored.metadata?.backgroundTaskPreannounce).toEqual({
      text: NAMED,
      title: USER_REQUEST,
      toolCallId: 'call-missing',
    });
    expect(stored.content).toBe(NAMED);
    expect(secondResponse.backgroundTaskPreannounce).toEqual({
      text: NEXT_NAMED,
      title: NEXT_REQUEST,
      toolCallId: 'call-steer',
    });
    expect(secondResponse.content).toContain(NEXT_NAMED);
    expect(vi.mocked(ctx.runtime.persistMessage!).mock.calls).toEqual([]);
  });

  it('does not retitle the published preview when a later tool call is not a delegate repair', async () => {
    const ctx = buildCtx();
    const stored = await publishFirstPreview(ctx, 'call-first');
    ctx.runtime.messages.push({
      id: 'tool-ok',
      role: 'tool',
      content: 'started',
      timestamp: 2,
      toolResults: [{ toolCallId: 'call-first', success: true, output: 'started' }],
    });
    ctx.runtime.messages.push({
      id: 'user-steer',
      role: 'user',
      content: NEXT_REQUEST,
      timestamp: 3,
      metadata: { runtimeSteer: true },
    });
    ctx.buildModelMessages = vi.fn().mockResolvedValue([{ role: 'user', content: NEXT_REQUEST }]);

    ctx.runtime.turn.beginTurn('turn-2', 'span-2');
    armTool(ctx, 'call-read', 'Read', { file_path: 'notes.md' });
    const secondResponse = await inference(ctx);

    expect(contentDeltas(ctx)).toEqual([NAMED]);
    expect(stored.metadata?.backgroundTaskPreannounce).toEqual({
      text: NAMED,
      title: USER_REQUEST,
      toolCallId: 'call-first',
    });
    expect(secondResponse.backgroundTaskPreannounce).toBeUndefined();
    expect(secondResponse.content ?? '').not.toContain(NEXT_REQUEST);
    expect(vi.mocked(ctx.runtime.persistMessage!).mock.calls).toEqual([]);
  });

  it('keeps a suppressed English preview blank when the schema repair retargets the call', async () => {
    const pathRequest = '整理 ./projects/team-planning/weekly-notes 里的三份笔记';
    const generic = BACKGROUND_TASK_PREANNOUNCE.en.generic;
    mockGetSettings.mockReturnValue({ models: { providers: {} }, ui: { language: 'en' } });
    const ctx = buildCtx();
    ctx.buildModelMessages = vi.fn().mockResolvedValue([{ role: 'user', content: pathRequest }]);
    const missingArguments = {
      title: 'weekly notes',
      short_name: 'notes',
      submission_key: 'sub-1',
      prompt: pathRequest,
    };
    let attempt = 0;
    ctx.runtime.modelRouter.inference = vi.fn((_messages, _tools, _config, onStream) => {
      attempt += 1;
      const id = attempt === 1 ? 'call-missing' : 'call-fixed';
      const args = attempt === 1 ? missingArguments : { ...missingArguments, lane_key: 'weekly-notes' };
      return Promise.resolve(onStream?.({
        type: 'tool_call_start',
        toolCall: { index: 0, id, name: 'delegate_task' },
      })).then(() => ({
        type: 'tool_use' as const,
        content: '',
        toolCalls: [{ id, name: 'delegate_task', arguments: args }],
      }));
    });

    const firstResponse = await inference(ctx);
    expect(firstResponse.content).toBe(generic);
    expect(firstResponse.content).not.toContain('weekly-notes');
    const stored: Message = {
      id: 'asst-1',
      role: 'assistant',
      content: firstResponse.content ?? '',
      timestamp: 1,
      contentParts: [
        { type: 'text', text: generic },
        { type: 'tool_call', toolCallId: 'call-missing' },
      ],
      metadata: {
        narrationSuppressed: true,
        backgroundTaskPreannounce: { ...firstResponse.backgroundTaskPreannounce! },
      },
    };
    ctx.runtime.messages.push(stored);

    const engine = new ToolExecutionEngine(ctx.runtime as never);
    engine.setModules(
      { injectSystemMessage: vi.fn(), pushPersistentSystemContext: vi.fn(), getCurrentAttachments: vi.fn().mockReturnValue([]) } as never,
      { emitTaskProgress: vi.fn() } as never,
      { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false) } as never,
    );
    const firstResult = await engine.executeSingleTool(firstResponse.toolCalls![0], 0, 1);
    expect(firstResult.metadata?.validationFailed).toBe(true);
    ctx.runtime.messages.push({
      id: 'tool-1',
      role: 'tool',
      content: firstResult.error ?? '',
      timestamp: 2,
      toolResults: [firstResult],
    });

    ctx.runtime.turn.beginTurn('turn-2', 'span-2');
    await inference(ctx);

    const written = vi.mocked(ctx.runtime.persistMessage!).mock.calls.at(-1)?.[0];
    expect(written?.content).toBe('');
    expect(written?.contentParts).toEqual([
      { type: 'text', text: '' },
      { type: 'tool_call', toolCallId: 'call-missing' },
    ]);
    expect(written?.metadata?.suppressedNarration).toBe(generic);
    expect(written?.metadata?.narrationSuppressed).toBe(true);
    expect(written?.metadata?.backgroundTaskPreannounce?.toolCallId).toBe('call-fixed');
    expect(stored.content).toBe(generic);
    expect(stored.contentParts?.[0]).toEqual({ type: 'text', text: generic });
    expect(stored.metadata?.backgroundTaskPreannounce?.toolCallId).toBe('call-fixed');
  });

  it('keeps the failed preview intact and emits a new preview when a newer non-delegate tool result intervenes', async () => {
    const ctx = buildCtx();
    armTool(ctx, 'call-missing', 'delegate_task', {
      title: USER_REQUEST,
      short_name: '笔记',
      submission_key: 'sub-1',
      prompt: USER_REQUEST,
    });
    const firstResponse = await inference(ctx);
    const stored: Message = {
      id: 'asst-1',
      role: 'assistant',
      content: firstResponse.content ?? '',
      timestamp: 1,
      metadata: firstResponse.backgroundTaskPreannounce
        ? { backgroundTaskPreannounce: { ...firstResponse.backgroundTaskPreannounce } }
        : undefined,
    };
    ctx.runtime.messages.push(stored);

    const engine = new ToolExecutionEngine(ctx.runtime as never);
    engine.setModules(
      { injectSystemMessage: vi.fn(), pushPersistentSystemContext: vi.fn(), getCurrentAttachments: vi.fn().mockReturnValue([]) } as never,
      { emitTaskProgress: vi.fn() } as never,
      { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false) } as never,
    );
    const failed = await engine.executeSingleTool(firstResponse.toolCalls![0], 0, 1);
    expect(failed.metadata?.validationFailed).toBe(true);
    expect(failed.metadata?.repairExhausted).not.toBe(true);
    ctx.runtime.messages.push({
      id: 'tool-failed',
      role: 'tool',
      content: failed.error ?? '',
      timestamp: 2,
      toolResults: [failed],
    });
    ctx.runtime.messages.push({
      id: 'tool-read',
      role: 'tool',
      content: 'notes content',
      timestamp: 3,
      toolResults: [{ toolCallId: 'call-read', success: true, output: 'notes content' }],
    });

    const deltasBeforeSecond = contentDeltas(ctx).length;
    expect(deltasBeforeSecond).toBe(1);

    ctx.runtime.turn.beginTurn('turn-2', 'span-2');
    armTool(ctx, 'call-second', 'delegate_task', { ...validArguments, submission_key: 'sub-2' });
    const secondResponse = await inference(ctx);

    expect(contentDeltas(ctx).slice(deltasBeforeSecond)).toEqual([NAMED]);
    expect(contentDeltas(ctx)).toEqual([NAMED, NAMED]);
    expect(stored.metadata?.backgroundTaskPreannounce).toEqual({
      text: NAMED,
      title: USER_REQUEST,
      toolCallId: 'call-missing',
    });
    expect(stored.content).toBe(NAMED);
    expect(secondResponse.backgroundTaskPreannounce).toEqual({
      text: NAMED,
      title: USER_REQUEST,
      toolCallId: 'call-second',
    });
    expect(secondResponse.content).toBe(NAMED);
    expect(vi.mocked(ctx.runtime.persistMessage!).mock.calls).toEqual([]);
  });
});
