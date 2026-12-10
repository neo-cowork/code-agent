import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import {
  CompressionPipeline,
  setCompressionPipelineOverride,
} from '../../../src/host/context/compressionPipeline';
import type { Message } from '../../../src/shared/contract';

vi.mock('../../../src/host/prompts/projectSystemPrompt', () => ({
  loadProjectSystemPrompt: () => ({
    custom: null,
    append: null,
    fullReplace: 'Test system prompt',
    sources: {},
  }),
}));

vi.mock('../../../src/host/model/modelLimits', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/model/modelLimits')>(),
  resolveContextWindow: () => 4096,
}));

vi.mock('../../../src/host/agent/checkpointWriterService', () => ({
  getCheckpointWriterService: () => ({ maybeTriggerPeriodic: vi.fn() }),
}));

function makeRuntime(agentId: string | undefined, auxiliaryRun = false): RuntimeContext {
  return {
    sessionId: randomUUID(),
    agentId,
    auxiliaryRun,
    workingDirectory: '',
    messages: [{ id: 'user', role: 'user', content: 'Summarize the report.', timestamp: Date.now() }],
    modelConfig: { provider: 'mock', model: 'test-model' },
    turn: TurnState.forTest(),
    artifact: ArtifactState.forTest(),
    hookMessageBuffer: { flush: () => null },
    contextHealth: ContextHealthState.forTest(),
    compressionPipeline: new CompressionPipeline(),
    autoCompressor: { getConfig: () => ({}) },
    messageHistoryCompressor: { shouldProactivelyCompress: () => false },
    turnTrace: { record: vi.fn() },
  } as unknown as RuntimeContext;
}

function contentOf(
  messages: Awaited<ReturnType<ContextAssembly['buildModelMessages']>>,
  originMessageId: string,
): unknown {
  const index = messages.modelMessageSourceIds.indexOf(originMessageId);
  expect(index, originMessageId).toBeGreaterThanOrEqual(0);
  return messages[index].content;
}

afterEach(() => {
  setCompressionPipelineOverride(undefined);
});

describe('buildModelMessages microcompact main-thread boundary', () => {
  it.each([
    { agentId: undefined, auxiliaryRun: false, isMainThread: true },
    { agentId: 'default', auxiliaryRun: false, isMainThread: true },
    { agentId: 'researcher', auxiliaryRun: false, isMainThread: false },
    { agentId: undefined, auxiliaryRun: true, isMainThread: false },
  ])('passes isMainThread=$isMainThread for agentId=$agentId and auxiliaryRun=$auxiliaryRun', async ({
    agentId, auxiliaryRun, isMainThread,
  }) => {
    const runtime = makeRuntime(agentId, auxiliaryRun);
    const evaluate = vi.spyOn(runtime.compressionPipeline, 'evaluate');

    await new ContextAssembly(runtime).buildModelMessages();

    expect(evaluate).toHaveBeenCalledExactlyOnceWith(
      expect.any(Array),
      expect.anything(),
      expect.objectContaining({ isMainThread }),
    );
  });

  it('commits hot-cache microcompact for a default main session', async () => {
    const runtime = makeRuntime('default');
    const timestamp = runtime.messages[0].timestamp;
    const output = '    Report    entry\n\n\n'.repeat(280);
    const toolRound: Message[] = [
      {
        id: 'call', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'report', name: 'Bash', arguments: { command: 'cat report.txt' } }],
      },
      {
        id: 'result', role: 'tool', content: output, timestamp,
        toolResults: [{ toolCallId: 'report', success: true, output }],
      },
    ];
    // Cross the pipeline's pressure threshold without exceeding the per-result budget.
    runtime.messages[0].content = 'Summarize the report. ' + 'context '.repeat(1450);
    runtime.messages.push(...toolRound);
    setCompressionPipelineOverride(true);

    const messages = await new ContextAssembly(runtime).buildModelMessages();

    expect(runtime.contextHealth.compressionState.getCommitsByLayer('microcompact')).toHaveLength(1);
    expect(messages.find((message) => message.role === 'tool')?.content)
      .toBe('Report entry\n\n'.repeat(280));
  });

  it('keeps hot-cache microcompact compressed after the 30 second compression cache expires', async () => {
    const runtime = makeRuntime('default');
    const timestamp = runtime.messages[0].timestamp;
    const output = '    Report    entry\n\n\n'.repeat(280);
    const compactedOutput = 'Report entry\n\n'.repeat(280);
    runtime.messages[0].content = 'Summarize the report. ' + 'context '.repeat(1450);
    runtime.messages.push(
      {
        id: 'call', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'report', name: 'Bash', arguments: { command: 'cat report.txt' } }],
      },
      {
        id: 'result', role: 'tool', content: output, timestamp,
        toolResults: [{ toolCallId: 'report', success: true, output }],
      },
    );
    setCompressionPipelineOverride(true);
    const assembly = new ContextAssembly(runtime);
    const evaluate = vi.spyOn(runtime.compressionPipeline, 'evaluate');

    const first = await assembly.buildModelMessages();

    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(contentOf(first, 'result')).toBe(compactedOutput);
    expect(runtime.contextHealth.compressionState.getCommitsByLayer('microcompact')).toHaveLength(1);

    const afterCacheExpiry = vi.spyOn(Date, 'now').mockImplementation(() => timestamp + 40_000);
    let second: Awaited<ReturnType<ContextAssembly['buildModelMessages']>>;
    try {
      second = await assembly.buildModelMessages();
    } finally {
      afterCacheExpiry.mockRestore();
    }

    expect(evaluate).toHaveBeenCalledTimes(2);
    const secondTranscript = evaluate.mock.calls[1][0] as Array<{ id: string; content: string }>;
    expect(secondTranscript.find((entry) => entry.id === 'result::tool-result::report')?.content)
      .toBe(output);
    expect(contentOf(second, 'result')).toBe(compactedOutput);
    expect(runtime.contextHealth.compressionState.getCommitsByLayer('microcompact')).toHaveLength(1);
    expect(runtime.messages.find((message) => message.id === 'result')?.toolResults?.[0].output)
      .toBe(output);
  });

  it('commits cold-cache microcompact for a default main session after five idle minutes', async () => {
    const runtime = makeRuntime('default');
    const timestamp = Date.now() - 6 * 60_000;
    const padded = '    Report    entry\n\n\n'; // 5 tokens a repetition
    // 400 tokens: over the idle threshold (300) but under the cached one (500), so only the
    // time-based branch can compact it; also under the L1 per-result budget (1,000).
    const oldOutput = padded.repeat(80);
    // 1,600 tokens: past the L1 per-result budget, so only its protected status keeps it intact.
    const keptOutput = padded.repeat(320);
    const recentPaste = '    Pasted    notes\n\n\n'.repeat(100);
    const recentOutput = padded.repeat(20);
    // Projected usage is 2,764 / 4,096 tokens (67%): past the 60% microcompact line, under the
    // 75% context-collapse line. Three user turns keep every message inside the five turns
    // snip preserves.
    runtime.messages = [
      { id: 'user-report', role: 'user', content: 'Summarize the report.', timestamp },
      {
        id: 'call-report', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'report', name: 'Bash', arguments: { command: 'cat report.txt' } }],
      },
      {
        id: 'result-report', role: 'tool', content: oldOutput, timestamp,
        toolResults: [{ toolCallId: 'report', success: true, output: oldOutput }],
      },
      {
        id: 'call-kept', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'kept', name: 'Bash', arguments: { command: 'cat notes.txt' } }],
      },
      {
        id: 'result-kept', role: 'tool', content: keptOutput, timestamp,
        toolResults: [{ toolCallId: 'kept', success: true, output: keptOutput, metadata: { preserveObservation: true } }],
      },
      // Most recent six
      { id: 'user-paste', role: 'user', content: recentPaste, timestamp },
      { id: 'reply-report', role: 'assistant', content: 'Report summarized.', timestamp },
      { id: 'user-appendix', role: 'user', content: 'Now the appendix.', timestamp },
      {
        id: 'call-appendix', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'appendix', name: 'Bash', arguments: { command: 'cat appendix.txt' } }],
      },
      {
        id: 'result-appendix', role: 'tool', content: recentOutput, timestamp,
        toolResults: [{ toolCallId: 'appendix', success: true, output: recentOutput }],
      },
      { id: 'reply-appendix', role: 'assistant', content: 'Appendix summarized.', timestamp },
    ];
    setCompressionPipelineOverride(true);
    const evaluate = vi.spyOn(runtime.compressionPipeline, 'evaluate');

    const messages = await new ContextAssembly(runtime).buildModelMessages();

    expect(evaluate).toHaveBeenCalledExactlyOnceWith(
      expect.any(Array),
      expect.anything(),
      expect.objectContaining({ isMainThread: true, cacheHot: false }),
    );
    expect(evaluate.mock.calls[0][2].idleMinutes).toBeGreaterThanOrEqual(5);
    const { compressionState } = runtime.contextHealth;
    expect(compressionState.getCommitsByLayer('microcompact')).toEqual([
      expect.objectContaining({
        operation: 'compact',
        targetMessageIds: ['result-report::tool-result::report'],
      }),
    ]);
    // L0/L1/L2 record a commit of their own whenever they rewrite a message.
    expect(compressionState.getCommitLog()).toHaveLength(1);
    expect(contentOf(messages, 'result-report')).toBe('Report entry\n\n'.repeat(80));
    for (const [originMessageId, content] of [
      ['result-kept', keptOutput],
      ['user-paste', recentPaste],
      ['reply-report', 'Report summarized.'],
      ['user-appendix', 'Now the appendix.'],
      ['call-appendix', ''],
      ['result-appendix', recentOutput],
      ['reply-appendix', 'Appendix summarized.'],
    ] as const) {
      expect(contentOf(messages, originMessageId), originMessageId).toBe(content);
    }
  });
});
