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
});
