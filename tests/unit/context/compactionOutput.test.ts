import { afterEach, expect, it, vi } from 'vitest';
import { COMPACTION_SUMMARY, QUICK_LANE_NO_REASONING_EFFORT_MODELS } from '../../../src/shared/constants';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import * as stream from '../../../src/host/model/providers/sseStream';
import { HookManager } from '../../../src/host/hooks/hookManager';
import { compactMessagesWithSummary } from '../../../src/host/context/compactionService';
import { resetCompactModel } from '../../../src/host/context/compactModel';

const question = 'Based only on our chat, give one sentence about the most recent weekly review. Do not use any tools or files.';
const summary = '# Context Handoff\n## Current State\nAmber Kite reviewed the Friday rehearsal.';
const settings = DEFAULT_SETTINGS.contextCompression;

afterEach(() => {
  DEFAULT_SETTINGS.contextCompression = settings;
  resetCompactModel();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function compact(sessionId = 'amber') {
  vi.stubEnv('XIAOMI_API_KEY', 'fixture');
  DEFAULT_SETTINGS.contextCompression = {
    ...settings!,
    compactProvider: 'xiaomi',
    compactModel: QUICK_LANE_NO_REASONING_EFFORT_MODELS[0],
  };
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: `amber-${i}`,
    timestamp: i,
    role: i % 2 ? 'assistant' as const : 'user' as const,
    content: `Week ${i} Amber Kite. ` + 'Review the Friday rehearsal. '.repeat(40),
  }));
  messages[0].content = 'Create a presentation for the Amber Kite weekly reviews.';
  messages.push({
    id: 'question', timestamp: messages.length, role: 'user',
    content: wrapWithTurnSystemContext(['x'.repeat(458)], question),
  });
  return compactMessagesWithSummary({
    sessionId, source: 'auto_threshold', messages, preserveRecentCount: 4,
    skipAudit: true, hookManager: new HookManager({ workingDirectory: '.' }),
  });
}

it.each(['', 'unfinished'])('recovers from reasoning consuming the summary budget (text=%j)', async content => {
  const transport = vi.spyOn(stream, 'openAISSEStream')
    .mockResolvedValueOnce({ type: 'text', content, thinking: 'planning', finishReason: 'length', truncated: true })
    .mockResolvedValue({ type: 'text', content: summary, finishReason: 'stop', truncated: false });
  const result = await compact(content ? 'partial' : 'empty');
  expect(result.success).toBe(true);
  expect(result.summary).toBe(summary);
  expect(result.validation?.truncated).toBe(false);
  expect(transport).toHaveBeenCalledTimes(2);
  const [first, retry] = transport.mock.calls;
  expect(first[0].requestBody).toMatchObject({
    max_completion_tokens: COMPACTION_SUMMARY.MAX_TOKENS, reasoning_effort: 'none',
  });
  expect(retry[0].requestBody.max_completion_tokens).toBeGreaterThan(COMPACTION_SUMMARY.MAX_TOKENS);
  if (content) {
    expect(JSON.stringify(retry[0].requestBody.messages)).toContain('Repair instruction:');
    expect(JSON.stringify(retry[0].requestBody.messages)).toContain(content);
  } else {
    expect(retry[0].requestBody.messages).toEqual(first[0].requestBody.messages);
  }
});

it('keeps the full in-flight request when turn context precedes it', async () => {
  const transport = vi.spyOn(stream, 'openAISSEStream')
    .mockResolvedValue({ type: 'text', content: summary, finishReason: 'stop' });
  await compact();
  expect(JSON.stringify(transport.mock.calls[0][0].requestBody.messages)).toContain(question);
});

it('rejects a second exhausted response without committing a partial handoff', async () => {
  const transport = vi.spyOn(stream, 'openAISSEStream')
    .mockResolvedValueOnce({ type: 'text', content: '', thinking: 'planning', finishReason: 'length' })
    .mockResolvedValue({ type: 'text', content: 'unfinished', finishReason: 'length' });
  const result = await compact('exhausted');
  expect(result.success).toBe(false);
  expect(result.block).toBeUndefined();
  expect(result.validation?.truncated).toBe(true);
  expect(transport).toHaveBeenCalledTimes(2);
});
