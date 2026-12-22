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

const workspaceScope = createWorkspaceScope(sessionId, [{
  sourceId: 'root', path: '/tmp/download-test', role: 'primary', access: 'read_write',
}]);
const detail = '你拒绝了这一步，任务已停止。';

async function seedDeclinedTask() {
  const center = getSessionCommandCenter();
  const spawned = await center.spawn({
    sessionId, workspaceScope, title: 'Download', shortName: 'Fetch', prompt: download,
    laneKey: 'download', submissionKey: 'original',
  });
  if (spawned.outcome !== 'started') throw new Error(spawned.outcome);
  manager.emit('task_cancelled', {
    type: 'task_cancelled', sessionId, data: { taskId: spawned.task.id, detail },
  });
  await vi.waitFor(() => expect(center.list(sessionId)[0]).toMatchObject({ status: 'cancelled' }));
  manager.startBackgroundTask.mockClear();
}

async function settle(
  commands: string[],
  prior?: { turnId: string; traceId?: string },
  prompt = '请简要说明我刚才拒绝的下载发生了什么',
  lookup = 'task_status',
) {
  const turn = TurnState.forTest({} as never);
  turn.beginRun(prompt);
  turn.beginTurn('follow-up', 'iteration');
  const messages: Message[] = [
    { id: 'question', role: 'user', content: prompt, timestamp: 1 },
  ];
  if (prior) {
    const output = lookup === 'task_status' ? detail : 'notes.txt';
    messages.push({
      id: 'lookup', role: 'assistant', content: '', timestamp: 2,
      toolCalls: [{ id: 'lookup-call', name: lookup, arguments: {} }],
    }, {
      id: 'status', role: 'tool', content: output, timestamp: 3,
      metadata: { correlation: prior },
      toolResults: [{ toolCallId: 'lookup-call', success: true, output, duration: 1 }],
    });
  }
  const ctx = {
    sessionId, turn, messages, foregroundToolFace: true, maxToolCallRetries: 2,
    workspaceScope,
    allowedToolNames: getTextForegroundToolNamesForPrompt(prompt),
    modelConfig: { provider: 'test', model: 'test' }, contextHealth: {}, stats: { traceId: 'this-request' },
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

  it.each([
    { turnId: 'follow-up' },
    { turnId: 'lookup-round', traceId: 'this-request' },
  ])('keeps the ls check in the conversation after task_status ($turnId)', async (prior) => {
    await seedDeclinedTask();
    const { result, guard, injectSystemMessage, tasks, messages } = await settle([check], prior);
    expect(result).toBe('continue');
    expect(tasks).toMatchObject([{ submissionKey: 'original', status: 'cancelled' }]);
    expect(manager.startBackgroundTask).not.toHaveBeenCalled();
    expect(guard.toolCallRetryCount).toBe(1);
    expect(injectSystemMessage).toHaveBeenCalledExactlyOnceWith(
      ['<tool-run-policy>', FOREGROUND_READ_ONLY_CHECK_GUIDANCE, '</tool-run-policy>'].join('\n'),
      'tool-policy-guard',
    );
    expect(messages.at(-1)?.toolResults?.[0].error).toBe('TOOL_DISABLED_FOR_RUN');
  });

  it.each([
    { ended: false, prior: undefined },
    { ended: true, prior: undefined },
    { ended: false, prior: { turnId: 'follow-up' } },
    { ended: true, prior: { turnId: 'old-round', traceId: 'old-request' } },
  ])('hands off ls without both records (ended=$ended, prior=$prior)', async ({ ended, prior }) => {
    if (ended) await seedDeclinedTask();
    const { result, tasks, injectSystemMessage } = await settle([check], prior);
    expect(result).toBe('break');
    expect(tasks.at(-1)?.status).toBe('running');
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(injectSystemMessage).not.toHaveBeenCalled();
  });

  it.each([[download], [check, download]])('hands off a batch containing curl (%s)', async (...commands) => {
    await seedDeclinedTask();
    const { result, tasks, injectSystemMessage } = await settle(commands, { turnId: 'follow-up' });
    expect(result).toBe('break');
    expect(tasks.map((task) => task.status)).toEqual(['cancelled', 'running']);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(injectSystemMessage).not.toHaveBeenCalled();
  });

  it('hands off an explicit read after an unrelated lookup despite an old cancellation', async () => {
    await seedDeclinedTask();
    expect(isKnownSafeCommand('cat notes.txt')).toBe(true);
    const { result, tasks } = await settle(['cat notes.txt'], { turnId: 'follow-up' }, 'Run cat notes.txt', 'Glob');
    expect(result).toBe('break');
    expect(tasks.map((task) => task.status)).toEqual(['cancelled', 'running']);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
  });

  it('does not classify deletion as a check', () => {
    expect(isKnownSafeCommand('rm example-org.html')).toBe(false);
  });
});
