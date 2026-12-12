import { expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { handleUnavailableToolCalls } from '../../../src/host/agent/runtime/messageProcessorUnavailableTools';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

it.each(['unavailable', 'strict_skill', 'artifact_repair'])('reports the actual tool boundary for %s', async (reason) => {
  const messages: Message[] = [];
  const ctx = {
    sessionId: 'test-admission',
    messages,
    turn: {
      skillToolBoundary: reason === 'strict_skill'
        ? { strict: true, skillName: 'test', allowedTools: ['Read'] } : undefined,
    },
    artifact: {
      repairGuard: reason === 'artifact_repair' ? { targetFile: 'deck.pptx', attempts: 1 } : undefined,
      recordNoProgressTurn: () => 1,
    },
    modelConfig: {}, turnQualityState: {}, contextHealth: {}, stats: {}, control: {},
    onEvent: vi.fn(),
  } as unknown as RuntimeContext;
  const contextAssembly = {
    generateId: () => String(messages.length),
    addAndPersistMessage: async (message: Message) => { messages.push(message); },
    injectSystemMessage: vi.fn(),
    pushPersistentSystemContext: vi.fn(),
  };
  const call: ToolCall = { id: 'blocked', name: 'absent_tool', arguments: {} };
  await handleUnavailableToolCalls(
    { ctx, contextAssembly: contextAssembly as never, emitArtifactRepairStopError: vi.fn() },
    { type: 'tool_use', content: '', toolCalls: [call] },
    [call], [call], new Set(['Read']),
  );
  const result = messages.find(message => message.role === 'tool')?.toolResults?.[0];
  expect(result?.metadata).toMatchObject({ narrowedBy: reason, skipped: false, bounced: true });
  if (reason === 'artifact_repair') {
    expect(result?.error).toContain('Tool absent_tool is not available in the current repair step.');
  } else {
    expect(result?.error).toContain('Tool absent_tool is not available in this turn.');
    expect(result?.error).not.toContain('repair step');
  }
});
