// A role's new-role suggestion travels inside its chat reply but belongs to the host.
// Everything a person, a saved message or a reconnecting window can read has to be free of it,
// however the provider splits the stream.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import { inference } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { RoleChatProposal } from '../../../src/host/services/roleAssets/roleChatProposal';
import type { AgentEvent } from '../../../src/shared/contract/agent';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { StreamCallback } from '../../../src/host/model/types';
import type { StreamSnapshot } from '../../../src/host/model/providers/sseStream';

const { persistedSnapshots } = vi.hoisted(() => ({ persistedSnapshots: [] as Array<{ content: string }> }));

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
  createSnapshotHandler: vi.fn(() => (snapshot: { content: string }) => { persistedSnapshots.push(snapshot); }),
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

const TITLE = '安排专人跟进供应商';
const BLOCK = '```wake_proposals\n' + JSON.stringify([{
  kind: 'create_role', title: TITLE,
  draft: { name: '供应商联络员', responsibilities: '追踪报价和交期', initialRoutine: '每周核对待回复的报价' },
}]) + '\n```';
const ANSWER = '报价已经对过。这类跟进值得交给专人。';

function buildCtx(roleChatProposal?: RoleChatProposal): ContextAssemblyCtx {
  return {
    runtime: {
      runId: 'run-1',
      roleChatProposal,
      enableToolDeferredLoading: false,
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
    },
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
    buildModelMessages: vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: '又要跟进报价了' },
    ]),
    checkAndAutoCompress: vi.fn(),
    generateId: vi.fn(() => 'id-1'),
    recordContextEventsForMessage: vi.fn(),
  } as never;
}

/** Streams the reply in pieces and takes a recovery snapshot after every one of them. */
async function run(ctx: ContextAssemblyCtx, response: ModelResponse, size: number) {
  const reply = response.content ?? '';
  ctx.runtime.modelRouter.inference = vi.fn(async (
    _m: unknown, _t: unknown, _c: unknown, onStream?: StreamCallback, _signal?: AbortSignal,
    options?: { onSnapshot?: (snapshot: StreamSnapshot) => void },
  ) => {
    for (let at = 0; at < reply.length; at += size) {
      await onStream?.({ type: 'text', content: reply.slice(at, at + size) });
      options?.onSnapshot?.({
        content: reply.slice(0, at + size), reasoning: '', toolCalls: [], estimatedTokens: 0, timestamp: 1_000, isFinal: false,
      });
    }
    return response;
  }) as never;
  const result = await inference(ctx);
  const deltas = vi.mocked(ctx.runtime.onEvent).mock.calls
    .map(([event]: [AgentEvent]) => event)
    .filter((event) => event.type === 'message_delta')
    .map((event) => (event.data as { text: string }).text).join('');
  return { result, deltas, stopped: ctx.runtime.turn.lastStreamedContent };
}

describe('a new-role suggestion inside a chat reply', () => {
  beforeEach(() => {
    persistedSnapshots.length = 0;
    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
    return () => { delete process.env.CODE_AGENT_MODEL_ENGINE; };
  });

  it.each([1, 7, 4096])('stays out of deltas, snapshots, Stop partials and the reply with %i-character chunks', async (size) => {
    const { result, deltas, stopped } = await run(
      buildCtx(new RoleChatProposal('溯真', '')),
      { type: 'text', content: `${ANSWER}\n\n${BLOCK}`, finishReason: 'stop' },
      size,
    );

    expect(result.content).toBe(ANSWER);
    expect(deltas.trim()).toBe(ANSWER);
    expect(stopped.trim()).toBe(ANSWER);
    expect(persistedSnapshots.length).toBeGreaterThan(0);
    for (const { content } of persistedSnapshots) expect(content).not.toMatch(/wake_|create_role|供应商联络员/);
  });

  it('cleans a reply that also calls a tool, part by part', async () => {
    const toolCalls = [{ id: 'c1', name: 'Read', arguments: {} }];
    const { result } = await run(buildCtx(new RoleChatProposal('溯真', '')), {
      type: 'tool_use', content: `${ANSWER}\n${BLOCK}`, toolCalls, finishReason: 'tool_calls',
      contentParts: [{ type: 'text', text: `${ANSWER}\n${BLOCK}` }, { type: 'tool_call', toolCallId: 'c1' }],
    }, 9);

    expect(result.content).toBe(ANSWER);
    expect(result.toolCalls).toEqual(toolCalls);
    expect(result.contentParts).toEqual([{ type: 'text', text: ANSWER }, { type: 'tool_call', toolCallId: 'c1' }]);
  });

  it('cleans a block cut off by the output limit, and keeps a readable line when the block was the whole reply', async () => {
    const cut = await run(buildCtx(new RoleChatProposal('溯真', '')), {
      type: 'text', content: `${ANSWER}\n${BLOCK.slice(0, 60)}`, finishReason: 'length',
    }, 5);
    expect(cut.result.content).toBe(ANSWER);

    const bare = await run(buildCtx(new RoleChatProposal('溯真', '')), { type: 'text', content: BLOCK, finishReason: 'stop' }, 5);
    expect(bare.result.content).toBe(TITLE);
  });

  it('leaves the same text alone when the run cannot offer a role', async () => {
    const content = `${ANSWER}\n\n${BLOCK}`;
    const { result, deltas } = await run(buildCtx(), { type: 'text', content, finishReason: 'stop' }, 7);
    expect(result.content).toBe(content);
    expect(deltas).toBe(content);
  });
});
