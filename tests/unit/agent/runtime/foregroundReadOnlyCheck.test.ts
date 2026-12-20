import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleForegroundToolDenial, type ForegroundDenialInput } from '../../../../src/host/agent/runtime/foregroundDenialHandoff';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { getTextForegroundToolNamesForPrompt } from '../../../../src/host/app/sessionCommandCenterBrain';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { isKnownSafeCommand } from '../../../../src/host/security/commandSafety';
import { FOREGROUND_READ_ONLY_CHECK_GUIDANCE } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import type { Message } from '../../../../src/shared/contract';

const manager = Object.assign(new EventEmitter(), {
  startBackgroundTask: vi.fn().mockResolvedValue(undefined),
  observeAgentEvents: () => () => {},
});
vi.mock('../../../../src/host/task/TaskManager', async (original) => ({
  ...await original<object>(),
  getTaskManager: () => manager,
}));

const sessionId = 'declined-download';
const check = 'ls -la example-org.html 2>&1 | head -3';
const download = 'curl -o example-org.html https://example.org';

async function settle(commands: string[]) {
  const prompt = '请简要说明我刚才拒绝的下载发生了什么';
  const turn = TurnState.forTest({} as never);
  turn.beginRun(prompt);
  turn.beginTurn('follow-up', 'iteration');
  const messages: Message[] = [
    { id: 'question', role: 'user', content: prompt, timestamp: 1 },
    { id: 'status', role: 'tool', content: 'curl fetch：已停止：你拒绝了这一步，任务已停止。', timestamp: 2 },
  ];
  const ctx = {
    sessionId, turn, messages, foregroundToolFace: true, maxToolCallRetries: 2,
    workspaceScope: createWorkspaceScope(sessionId, [{
      sourceId: 'root', path: '/tmp/download-test', role: 'primary', access: 'read_write',
    }]),
    allowedToolNames: getTextForegroundToolNamesForPrompt(prompt),
    modelConfig: { provider: 'test', model: 'test' }, contextHealth: {}, stats: {},
    toolExecutor: {}, control: {}, turnQualityState: {}, onEvent: vi.fn(),
  };
  const injectSystemMessage = vi.fn();
  const contextAssembly = {
    injectSystemMessage,
    generateId: () => String(messages.length),
    addAndPersistMessage: async (message: Message) => { messages.push(message); },
  };
  const toolCalls = commands.map((command, i) => ({ id: String(i), name: 'Bash', arguments: { command } }));
  const guard = { toolCallRetryCount: 0 };
  const result = await settleForegroundToolDenial({
    ctx, contextAssembly, guard, toolCalls, planModeActive: () => false,
    response: { type: 'tool_use', content: '', toolCalls },
  } as unknown as ForegroundDenialInput);
  return { result, guard, injectSystemMessage, messages, tasks: getSessionCommandCenter().list(sessionId) };
}

describe('foreground read-only shell checks', () => {
  afterEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    vi.clearAllMocks();
  });

  it('keeps the ls check in the conversation without delegating', async () => {
    const { result, guard, injectSystemMessage, tasks, messages } = await settle([check]);
    expect(result).toBe('continue');
    expect(tasks).toHaveLength(0);
    expect(manager.startBackgroundTask).not.toHaveBeenCalled();
    expect(guard.toolCallRetryCount).toBe(1);
    expect(injectSystemMessage).toHaveBeenCalledExactlyOnceWith(
      ['<tool-run-policy>', FOREGROUND_READ_ONLY_CHECK_GUIDANCE, '</tool-run-policy>'].join('\n'),
      'tool-policy-guard',
    );
    expect(messages.at(-1)?.toolResults?.[0].error).toBe('TOOL_DISABLED_FOR_RUN');
  });

  it.each([[download], [check, download]])('hands off a batch containing curl (%s)', async (...commands) => {
    const { result, tasks, injectSystemMessage } = await settle(commands);
    expect(result).toBe('break');
    expect(tasks).toHaveLength(1);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(injectSystemMessage).not.toHaveBeenCalled();
  });

  it('does not classify deletion as a check', () => {
    expect(isKnownSafeCommand('rm example-org.html')).toBe(false);
  });
});
