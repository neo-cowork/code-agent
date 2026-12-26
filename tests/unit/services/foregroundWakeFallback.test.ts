import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import { createForegroundWake, type ForegroundWakeDependencies } from '../../../src/host/services/commandCenter/foregroundWake';
import type { SessionCommandTask } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { buildSessionTaskResultMessage } from '../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { WAKE_NOOP_TOOL_NAME } from '../../../src/shared/constants/agent';

const summary = '场地是松厅，入场码是 4812。';

function setup(display = summary, request = '查询场地和入场码') {
  const task = {
    id: 'lookup', sessionId: 'chat', parentTurnId: 'turn', title: request, shortName: '查询',
    createdAt: 1, prompt: request, status: 'completed', resultDisplayText: display,
    resultText: 'model-only text', rawDetail: 'private details',
  } as SessionCommandTask;
  const messages: Message[] = [
    { role: 'user', id: 'user', content: request, timestamp: 1 },
    buildSessionTaskResultMessage(task, 'completed', task.resultText),
    buildSessionTaskResultMessage({ id: 'other', shortName: '其他' }, 'completed', '其他结果'),
  ];
  let observe: (sessionId: string, event: AgentEvent) => void;
  const sendMessage = vi.fn();
  const deliverForegroundReply = vi.fn(async (_sessionId: string, message: Message) => { messages.push(message); });
  const manager = {
    getSessionState: () => ({ status: 'idle' }), getWaitingQueue: () => [], hasActivePrimaryRun: () => false,
    getOrCreateCurrentOrchestrator: () => ({ isProcessing: () => false, sendMessage }),
    setSessionContext: vi.fn(), setWorkingDirectory: vi.fn(), deliverForegroundReply,
    on: vi.fn(), onRunIdle: vi.fn(),
    observeAgentEvents: (callback: typeof observe) => { observe = callback; return vi.fn(); },
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const recordWakeFailureNote = vi.fn();
  const wake = createForegroundWake({
    getTaskManager: () => manager as unknown as ReturnType<ForegroundWakeDependencies['getTaskManager']>,
    loadSession: async () => ({
      id: 'chat', title: request, type: 'chat', workingDirectory: import.meta.dirname,
      createdAt: 1, updatedAt: 2, modelConfig: { provider: 'openai', model: 'test' },
      messages, messageCount: messages.length, todos: [],
    }),
    hasQueuedUserInput: () => false, isVoiceSession: () => false, logger, recordWakeFailureNote,
    recordWakeDeferredNote: vi.fn(), setTimeout: vi.fn(), clearTimeout: vi.fn(),
  });
  const reply = (content: string, tool?: string) => observe('chat', {
    type: 'message', data: { id: 'reply', role: 'assistant', timestamp: 3, content,
      ...(tool ? { toolCalls: [{ id: 'call', name: tool, arguments: {} }] } : {}) },
  });
  const run = (status: 'completed' | 'failed' = 'completed') => wake({ ...task, status }, status);
  return { run, reply, sendMessage, deliverForegroundReply, recordWakeFailureNote, logger };
}

describe('completed foreground wake', () => {
  it('delivers the card summary once after a silent turn', async () => {
    const { run, deliverForegroundReply, logger } = setup();
    await run();
    await run();
    expect(deliverForegroundReply).toHaveBeenCalledTimes(1);
    expect(deliverForegroundReply).toHaveBeenCalledWith('chat', {
      id: 'session-wake-result-lookup', role: 'assistant', content: summary,
      timestamp: expect.any(Number), metadata: { correlation: { turnId: 'turn' } },
    });
    expect(logger.info).toHaveBeenCalledWith('Foreground wake delivered card summary', { sessionId: 'chat', taskId: 'lookup' });
  });

  it('still delivers the result when the model tries to end a completed wake with wake_noop', async () => {
    const { run, sendMessage, reply, deliverForegroundReply } = setup();
    sendMessage.mockImplementationOnce(() => reply('', WAKE_NOOP_TOOL_NAME));
    await run();
    expect(sendMessage.mock.calls[0][2].allowedToolNames).not.toContain(WAKE_NOOP_TOOL_NAME);
    expect(deliverForegroundReply).toHaveBeenCalledTimes(1);
    expect(deliverForegroundReply.mock.calls[0][1]).toMatchObject({ role: 'assistant', content: summary });
  });

  it('lets a failed wake with nothing sent finish silently through wake_noop', async () => {
    const { run, sendMessage, reply, deliverForegroundReply } = setup();
    sendMessage.mockImplementationOnce(() => reply('', WAKE_NOOP_TOOL_NAME));
    await run('failed');
    expect(sendMessage.mock.calls[0][2].allowedToolNames).toContain(WAKE_NOOP_TOOL_NAME);
    expect(deliverForegroundReply).not.toHaveBeenCalled();
  });

  it.each([undefined, 'AskUserQuestion', 'ask_user_question'])('leaves a visible report or question alone (%s)', async (tool) => {
    const { run, sendMessage, reply, deliverForegroundReply } = setup();
    sendMessage.mockImplementationOnce(() => reply(tool ? '' : summary, tool));
    await run();
    expect(deliverForegroundReply).not.toHaveBeenCalled();
  });

  it('leaves a delegated continuation alone', async () => {
    const { run, sendMessage, reply, deliverForegroundReply } = setup(summary, '请做一页 16:9 的中文投屏页 reading.pptx。');
    sendMessage.mockImplementationOnce(() => reply('', 'delegate_task'));
    await run();
    expect(sendMessage.mock.calls[0][2].allowedToolNames).toContain('delegate_task');
    expect(deliverForegroundReply).not.toHaveBeenCalled();
  });

  it('keeps only the failure note on a turn error', async () => {
    const { run, sendMessage, deliverForegroundReply, recordWakeFailureNote } = setup();
    sendMessage.mockRejectedValueOnce(new Error('model unavailable'));
    recordWakeFailureNote.mockResolvedValue(undefined);
    await run();
    expect(recordWakeFailureNote).toHaveBeenCalledTimes(1);
    expect(deliverForegroundReply).not.toHaveBeenCalled();
  });

  it('logs a missing card summary without exposing private text', async () => {
    const { run, deliverForegroundReply, logger } = setup('   ');
    await run();
    expect(deliverForegroundReply).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Foreground wake fallback skipped', {
      sessionId: 'chat', taskId: 'lookup', reason: 'missing_card_summary',
    });
  });
});
