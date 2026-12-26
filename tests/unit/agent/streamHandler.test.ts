import { describe, expect, it, vi } from 'vitest';
import { StreamHandler } from '../../../src/host/agent/runtime/streamHandler';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import {
  createRunTraceContext,
  getActiveRunTraceContext,
  withRunTraceContext,
} from '../../../src/host/telemetry/runTraceContext';

const loggerInfo = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: loggerInfo,
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

describe('StreamHandler', () => {
  it('accumulates input and output token counters for runtime accounting', () => {
    const ctx = {
      modelConfig: { provider: 'test-provider', model: 'test-model' },
      onEvent: vi.fn(),
      stats: RunStatsState.forTest({ totalTokensUsed: 0, totalInputTokens: 0, totalOutputTokens: 0 } as never),
    };
    const handler = new StreamHandler(ctx as any, {} as any, {} as any);

    handler.emitModelResponse({
      type: 'text',
      content: 'done',
      usage: { inputTokens: 20, outputTokens: 7, cacheReadTokens: 5, cacheCreationTokens: 100 },
    } as any, 42);

    expect(ctx.stats.totalInputTokens).toBe(120);
    expect(ctx.stats.totalOutputTokens).toBe(7);
    expect(ctx.stats.totalTokensUsed).toBe(127);
    expect(ctx.onEvent).toHaveBeenCalledWith({
      type: 'model_response',
      data: expect.objectContaining({
        inputTokens: 20,
        outputTokens: 7,
        cacheReadTokens: 5,
        cacheCreationTokens: 100,
      }),
    });
  });

  it('keeps runtime diagnostics out of the reasoning stream and writes them to the log', () => {
    const ctx = {
      modelConfig: { provider: 'test-provider', model: 'test-model' },
      onEvent: vi.fn(),
      historyVisibility: 'meta',
      stats: RunStatsState.forTest({
        pendingRuntimeDiagnostics: ['并行判断降级：fallback: GROQ_API_KEY not configured (confidence 0%)'],
        traceId: 'trace-1',
      } as never),
      turn: TurnState.forTest({ messageDeltaSeq: 99, toolsUsedInTurn: ['old-tool'] }),
      goalTracker: { getGoalCheckpoint: vi.fn().mockReturnValue(null) },
    };
    const runFinalizer = { emitTaskProgress: vi.fn(), emitTaskStats: vi.fn() };
    const handler = new StreamHandler(ctx as any, { injectSystemMessage: vi.fn() } as any, runFinalizer as any);

    handler.setupIteration(1, 'check', { startSpan: vi.fn() } as any);

    expect(ctx.onEvent).toHaveBeenCalledWith({
      type: 'turn_start',
      data: expect.objectContaining({ turnId: expect.any(String), iteration: 1, isMeta: true }),
    });
    const leaked = ctx.onEvent.mock.calls.filter(([event]) =>
      event.type === 'stream_reasoning'
      && (event.data.content.includes('[runtime]') || event.data.content.includes('API_KEY')));
    expect(leaked).toEqual([]);
    expect(loggerInfo).toHaveBeenCalledWith(expect.stringContaining('[RuntimeDiagnostic] 并行判断降级：fallback: GROQ_API_KEY not configured'));
  });

  it('enters a turn-scoped child context when the iteration begins', async () => {
    const run = createRunTraceContext({
      runId: 'run-stream',
      sessionId: 'session-stream',
      attempt: 1,
      ownerEpoch: 1,
      engine: 'native',
      workspace: '/tmp/stream',
      processInstanceId: 'process-stream',
    });
    const ctx = {
      runTraceContext: run,
      modelConfig: { provider: 'test-provider', model: 'test-model' },
      onEvent: vi.fn(),
      stats: RunStatsState.forTest({ traceId: run.traceId } as never),
      turn: TurnState.forTest(),
      goalTracker: { getGoalCheckpoint: vi.fn().mockReturnValue(null) },
    };
    const handler = new StreamHandler(
      ctx as any,
      { injectSystemMessage: vi.fn() } as any,
      { emitTaskProgress: vi.fn(), emitTaskStats: vi.fn() } as any,
    );

    await withRunTraceContext(run, async () => {
      const turn = handler.setupIteration(1, 'check', { startSpan: vi.fn() } as any);
      expect(turn).toMatchObject({
        traceId: run.traceId,
        sessionId: 'session-stream',
        turnId: ctx.turn.currentTurnId,
        toolCallId: null,
      });
      expect(getActiveRunTraceContext()).toEqual(turn);
    });
    expect(getActiveRunTraceContext()).toBeUndefined();
  });
});
