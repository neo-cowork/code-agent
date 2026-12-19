// Recovery snapshots written during inference() must carry the renderer-visible
// bytes and the exact message_delta watermark those bytes reached. A raw provider
// snapshot can lead the narration hold, so persisting it verbatim would publish
// text the renderer has not yet received under a sequence it never saw.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import { inference } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { createSnapshotHandler } from '../../../src/host/session/streamSnapshot';
import type { AgentEvent } from '../../../src/shared/contract/agent';
import type { StreamCallback } from '../../../src/host/model/types';
import type { StreamSnapshot } from '../../../src/host/model/providers/sseStream';

const { persistedSnapshots } = vi.hoisted(() => ({ persistedSnapshots: [] as unknown[] }));

vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));

vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/services/infra/logger')>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: () => 'mock-key',
    getSettings: () => ({ models: { providers: {} } }),
  }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({ startGenerationInSpan: vi.fn(), endGeneration: vi.fn() }),
  getSessionManager: () => ({ addMessageToSession: vi.fn(() => Promise.resolve()) }),
}));

vi.mock('../../../src/host/mcp/logCollector.js', () => ({ logCollector: { agent: vi.fn(), browser: vi.fn() } }));

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getCoreToolDefinitions: vi.fn().mockReturnValue([]),
  getLoadedDeferredToolDefinitions: vi.fn().mockReturnValue([]),
  getAllToolDefinitions: vi.fn().mockReturnValue([]),
  withDesignCanvasTools: vi.fn((tools) => tools),
  withoutGenericMediaToolsInDesign: vi.fn((tools) => tools),
  withEventReplyTools: vi.fn((tools) => tools),
}));

vi.mock('../../../src/host/tools/workbenchToolScope', () => ({
  filterToolDefinitionsByWorkbenchScope: vi.fn((tools) => tools),
}));

vi.mock('../../../src/host/session/streamSnapshot', () => ({
  createSnapshotHandler: vi.fn(() => (snapshot: unknown) => { persistedSnapshots.push(snapshot); }),
}));

vi.mock('../../../src/host/context/tokenOptimizer', () => ({
  estimateModelMessageTokens: vi.fn().mockReturnValue(12),
  estimateTokens: vi.fn().mockReturnValue(5),
}));

vi.mock('../../../src/host/model/modelRouter', () => ({
  ContextLengthExceededError: class ContextLengthExceededError extends Error {},
}));

vi.mock('../../../src/host/prompts/builder', () => ({ needsArtifactTaskBrief: vi.fn(() => false) }));

vi.mock('../../../src/host/platform/windowBridge', () => ({ broadcastToRenderer: vi.fn() }));

function buildCtx(overrides: Partial<ContextAssemblyCtx['runtime']> = {}): ContextAssemblyCtx {
  const runtime = {
    enableToolDeferredLoading: false,
    toolScope: undefined,
    stats: RunStatsState.forTest({ traceId: 'trace-1' } as never),
    turn: TurnState.forTest({ currentIterationSpanId: 'span-1', currentTurnId: 'turn-1', effortLevel: 'medium' }),
    sessionId: 'session-1',
    workingDirectory: '/tmp',
    modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'mock-key', temperature: 0, maxTokens: 4096 },
    modelRouter: {
      inference: vi.fn(),
      detectRequiredCapabilities: vi.fn().mockReturnValue([]),
      getModelInfo: vi.fn().mockReturnValue({ supportsVision: true, supportsTool: true, capabilities: ['general'] }),
      getFallbackConfig: vi.fn().mockReturnValue(null),
      getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
    },
    onEvent: vi.fn(),
    control: ControlState.forTest(),
    contextHealth: ContextHealthState.forTest(),
    messages: [],
    artifact: ArtifactState.forTest(),
    ...overrides,
  } as any;
  return {
    runtime,
    inferenceRecovery: {
      _contextOverflowRetried: false,
      _artifactNonStreamingRetried: false,
      _artifactRepairCompactWriteRetried: false,
      _networkRetried: false,
      consecutiveStreamBreakRounds: 0,
    },
    taskProgress: { emitTaskProgress: vi.fn() } as any,
    recordTokenUsage: vi.fn(),
    inference: vi.fn(),
    buildModelMessages: vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: '正常回答这个问题' },
    ]),
    checkAndAutoCompress: vi.fn(),
    generateId: vi.fn(() => 'id-1'),
    recordContextEventsForMessage: vi.fn(),
  } as any;
}

function emittedDeltas(ctx: ContextAssemblyCtx): Array<{ text: string; deltaSeq: number }> {
  return vi.mocked(ctx.runtime.onEvent).mock.calls
    .map(([event]: [AgentEvent]) => event)
    .filter((event) => event.type === 'message_delta')
    .map((event) => event.data as { text: string; deltaSeq: number });
}

const rawSnapshot = (content: string, isFinal: boolean): StreamSnapshot => ({
  content,
  reasoning: '',
  toolCalls: [],
  estimatedTokens: 0,
  timestamp: 1_000,
  isFinal,
});

describe('inference() recovery snapshot capture', () => {
  const prevEngine = process.env.CODE_AGENT_MODEL_ENGINE;
  beforeEach(() => {
    vi.clearAllMocks();
    persistedSnapshots.length = 0;
    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
  });
  afterEach(() => {
    if (prevEngine === undefined) delete process.env.CODE_AGENT_MODEL_ENGINE;
    else process.env.CODE_AGENT_MODEL_ENGINE = prevEngine;
  });

  it('persists the emitted bytes and their deltaSeq when the provider snapshot leads held narration', async () => {
    const ctx = buildCtx({ runId: 'run-1' } as any);
    const atSnapshot: Array<{ emitted: string; lastSeq: number | undefined }> = [];
    ctx.runtime.modelRouter.inference = vi.fn(async (_m, _t, _c, onStream?: StreamCallback, _signal?: AbortSignal, options?: { onSnapshot?: (s: StreamSnapshot) => void }) => {
      await onStream?.({ type: 'text', content: '第一句已经说完。第二句还没' });
      const deltas = emittedDeltas(ctx);
      atSnapshot.push({ emitted: deltas.map((d) => d.text).join(''), lastSeq: deltas.at(-1)?.deltaSeq });
      options?.onSnapshot?.(rawSnapshot('第一句已经说完。第二句还没', false));
      await onStream?.({ type: 'text', content: '说完。' });
      return { type: 'text' as const, content: '第一句已经说完。第二句还没说完。', finishReason: 'stop' };
    });

    await inference(ctx);

    expect(vi.mocked(createSnapshotHandler)).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', runId: 'run-1', turnId: 'turn-1' }));
    const [persisted] = persistedSnapshots as Array<{ content: string; deltaSeq: number; isFinal: boolean }>;
    expect(atSnapshot).toEqual([{ emitted: '第一句已经说完。', lastSeq: 1 }]);
    expect(persisted).toMatchObject({ content: '第一句已经说完。', deltaSeq: 1, isFinal: false });
    expect(emittedDeltas(ctx).map((d) => d.text).join('')).toBe('第一句已经说完。第二句还没说完。');
  });

  it('opens no capture for a run without runId', async () => {
    const ctx = buildCtx();
    ctx.runtime.modelRouter.inference = vi.fn(async (_m, _t, _c, onStream?: StreamCallback, _signal?: AbortSignal, options?: { onSnapshot?: (s: StreamSnapshot) => void }) => {
      await onStream?.({ type: 'text', content: '答复。' });
      expect(options?.onSnapshot).toBeUndefined();
      return { type: 'text' as const, content: '答复。', finishReason: 'stop' };
    });

    await inference(ctx);

    expect(vi.mocked(createSnapshotHandler)).not.toHaveBeenCalled();
    expect(persistedSnapshots).toEqual([]);
  });
});
