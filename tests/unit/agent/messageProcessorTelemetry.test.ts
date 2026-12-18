import { describe, expect, it, vi } from 'vitest';
import { recordMessageProcessorModelCallTelemetry } from '../../../src/host/agent/runtime/messageProcessorTelemetry';

describe('recordMessageProcessorModelCallTelemetry', () => {
  it('forwards provider prompt-cache usage to telemetry', () => {
    const onModelCall = vi.fn();
    const ctx = {
      telemetryAdapter: { onModelCall },
      turn: { currentTurnId: 'turn-cache' },
      messages: [],
      modelConfig: { provider: 'anthropic', model: 'claude-test', temperature: 0, maxTokens: 1024 },
      stats: {},
    };

    recordMessageProcessorModelCallTelemetry(ctx as never, {
      type: 'text',
      content: 'done',
      usage: {
        inputTokens: 120,
        outputTokens: 24,
        cacheReadTokens: 4096,
        cacheCreationTokens: 512,
      },
    } as never, 1, 10);

    expect(onModelCall).toHaveBeenCalledWith('turn-cache', expect.objectContaining({
      cacheReadTokens: 4096,
      cacheCreationTokens: 512,
    }));
  });

  it('keeps a zero plain-input count when the whole prompt was cached or written to the cache', () => {
    const onModelCall = vi.fn();
    const ctx = {
      telemetryAdapter: { onModelCall },
      turn: { currentTurnId: 'turn-write' },
      messages: [{ role: 'user', content: 'a long enough message to estimate' }],
      modelConfig: { provider: 'openai', model: 'gpt-6.2-sol' },
      stats: {},
    };
    recordMessageProcessorModelCallTelemetry(ctx as never, {
      type: 'text', content: 'done', usage: { inputTokens: 0, outputTokens: 24, cacheCreationTokens: 12_000 },
    } as never, 1, 10);
    expect(onModelCall).toHaveBeenCalledWith('turn-write', expect.objectContaining({ inputTokens: 0, cacheCreationTokens: 12_000 }));
  });
});
