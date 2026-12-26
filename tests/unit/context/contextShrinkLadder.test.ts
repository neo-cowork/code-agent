import { describe, expect, it } from 'vitest';
import { CompressionPipeline, type PipelineConfig } from '../../../src/host/context/compressionPipeline';
import { CompressionState } from '../../../src/host/context/compressionState';
import type { ProjectableMessage } from '../../../src/host/context/projectionEngine';

const config: PipelineConfig = {
  maxTokens: 10_000,
  currentTurnIndex: 4,
  isMainThread: true,
  cacheHot: false,
  idleMinutes: 0,
  enableSnip: false,
  enableMicrocompact: false,
  enableContextCollapse: false,
};

const message = (id: string, role: string, content = id): ProjectableMessage => ({ id, role, content });
const toolCall = (id: string) => ({ id, name: 'Shell', arguments: { command: 'pwd' } });

function history(): ProjectableMessage[] {
  return [
    message('system', 'system'),
    message('oldest', 'user', 'oldest '.repeat(500)),
    message('middle', 'user', 'middle '.repeat(500)),
    { ...message('call', 'assistant'), toolCalls: [toolCall('completed')] },
    { ...message('result', 'tool', 'observation '.repeat(900)), toolCallId: 'completed' },
    message('reply', 'assistant', 'response '.repeat(500)),
    message('recent', 'user', 'recent '.repeat(500)),
    message('active', 'user'),
    { ...message('active-call', 'assistant'), toolCalls: [toolCall('new'), toolCall('pending')] },
    { ...message('fresh', 'tool', 'fresh '.repeat(300)), toolCallId: 'new' },
  ];
}

describe('context shrink ladder after normal compression', () => {
  it('truncates an old observation at Tier 1 and preserves the call and fresh pair', async () => {
    const pipeline = new CompressionPipeline();
    const state = new CompressionState();
    const transcript = history();
    const before = await pipeline.evaluate(transcript.map((item) => ({ ...item })), state, config);
    const after = pipeline.handleOverflow(state, before.apiView, { targetTokens: 3000 });

    expect(after.tiers).toEqual(['truncate']);
    expect(after.totalTokens).toBeLessThan(before.totalTokens);
    expect(after.shouldPause).toBe(false);
    expect(after.apiView.find((item) => item.id === 'result')).toMatchObject({
      toolCallId: 'completed',
      content: expect.stringContaining('observation'),
    });
    expect(after.apiView.find((item) => item.id === 'result')?.content.length)
      .toBeLessThan(transcript[4].content.length);
    expect(after.apiView).toContainEqual(transcript[3]);
    expect(after.apiView.slice(-3)).toEqual(transcript.slice(-3));
  });

  it('compacts the middle atomically then drops oldest turns to the strict target', async () => {
    const pipeline = new CompressionPipeline();
    const state = new CompressionState();
    const transcript = history();
    const { apiView } = await pipeline.evaluate(transcript.map((item) => ({ ...item })), state, config);
    const tier1 = pipeline.handleOverflow(state, apiView, { targetTokens: 700, depth: 1 });
    const tier2 = pipeline.handleOverflow(state, apiView, { targetTokens: 700, depth: 2 });
    const tier3 = pipeline.handleOverflow(state, apiView, { targetTokens: 700 });

    expect(tier2.tiers).toEqual(['truncate', 'compact']);
    expect(tier2.totalTokens).toBeLessThan(tier1.totalTokens);
    expect(tier2.apiView.map((item) => item.id)).toEqual(['system', 'oldest', 'middle', 'recent', 'active', 'active-call', 'fresh']);
    expect(tier2.apiView[1]).toEqual(transcript[1]);
    expect(tier2.apiView[2].content).toContain('[Earlier turn excerpt]');
    expect(tier3.tiers).toEqual(['truncate', 'compact', 'drop']);
    expect(tier3.totalTokens).toBeLessThanOrEqual(700);
    expect(tier3.shouldPause).toBe(false);
    expect(tier3.apiView).toEqual([transcript[0], ...transcript.slice(-3)]);
    expect(apiView.map((item) => item.id)).toEqual(transcript.map((item) => item.id));
  });

  it('protects evidence, user interventions, and cross-turn exchanges even when no tier can fit', async () => {
    const pipeline = new CompressionPipeline();
    const state = new CompressionState();
    const transcript = history();
    const evidence = { ...transcript[4], preserveObservation: true, evidenceKind: 'file_read' };
    transcript[4] = evidence;
    const crossCall = { ...message('cross-call', 'assistant'), toolCalls: [toolCall('cross')] };
    const crossResult = { ...message('cross-result', 'tool'), toolCallId: 'cross' };
    transcript.splice(2, 0, crossCall);
    transcript.splice(4, 0, crossResult);
    const { apiView } = await pipeline.evaluate(transcript.map((item) => ({ ...item })), state, {
      ...config,
      protectedToolResultPredicate: (item) => item.preserveObservation === true,
    });
    const result = pipeline.handleOverflow(state, apiView, {
      targetTokens: 5,
      protectedMessageIds: new Set(['recent']),
    });

    expect(result.tiers).toEqual(['truncate', 'compact', 'drop']);
    expect(result.shouldPause).toBe(true);
    const required = new Set(['system', 'cross-call', 'middle', 'cross-result', 'call', 'result',
      'recent', 'active', 'active-call', 'fresh']);
    expect(result.apiView.filter((item) => required.has(item.id)))
      .toEqual(transcript.filter((item) => required.has(item.id)));
    expect(state.getCommitsByLayer('overflow-recovery').map((commit) => commit.metadata?.tier))
      .toEqual(result.tiers);
  });

  it('removes completed exchanges in a long active user turn while preserving pending calls', async () => {
    const pipeline = new CompressionPipeline();
    const state = new CompressionState();
    const transcript = history().filter((item) => !['oldest', 'middle', 'recent'].includes(item.id));
    const active = transcript.splice(transcript.findIndex((item) => item.id === 'active'), 1)[0];
    transcript.splice(1, 0, active);
    const { apiView } = await pipeline.evaluate(transcript.map((item) => ({ ...item })), state, config);
    const result = pipeline.handleOverflow(state, apiView, { targetTokens: 450 });

    expect(result.tiers).toEqual(['truncate', 'compact', 'drop']);
    expect(result.shouldPause).toBe(false);
    expect(result.totalTokens).toBeLessThanOrEqual(450);
    expect(result.apiView).toEqual([transcript[0], active, ...transcript.slice(-2)]);
  });
});
