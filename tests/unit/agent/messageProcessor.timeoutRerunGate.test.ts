// Production finalization path (MessageProcessor.handleTextResponse) for a click on "Re-run" that started nothing.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';

const state = vi.hoisted(() => ({
  locale: 'en' as 'zh' | 'en',
  tasks: [] as Array<Record<string, unknown>>,
  stored: [] as Array<Record<string, unknown>>,
}));
vi.mock('../../../src/host/services/infra/sessionManager', async (original) => ({
  ...await original<typeof import('../../../src/host/services/infra/sessionManager')>(),
  getSessionManager: () => ({ getMessages: async () => state.stored, addMessage: vi.fn(), addMessageToSession: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('../../../src/host/services/commandCenter/sessionCommandCenter', async (original) => ({
  ...await original<typeof import('../../../src/host/services/commandCenter/sessionCommandCenter')>(),
  getSessionCommandCenter: () => ({ list: () => state.tasks }),
}));
vi.mock('../../../src/host/services/commandCenter/sessionTaskResultLocale', () => ({ resolveSessionTaskResultLocale: () => state.locale }));

import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const CLICKED_AT = 1_000;
const stopped = { id: 'old', status: 'failed', commandLimitMs: 1_800_000, createdAt: CLICKED_AT - 500 };
// Recorded in a real run. No task was created and the backup never ran again.
const claim = "Handed off — the backup run has been restarted as a background task and I'll report back here when it finishes or stops.";

function setup(opts: { text?: string; around?: string; called?: string; foreground?: boolean; maxIterations?: number } = {}) {
  const click = { id: 'click', role: 'user', content: opts.text ?? (state.locale === 'zh' ? zh : en).chat.taskTimeoutRerunPrompt, timestamp: CLICKED_AT };
  state.stored = [click];
  const ctx = {
    sessionId: 'sess-rerun', workingDirectory: '/tmp', artifact: ArtifactState.forTest(), foregroundToolFace: opts.foreground ?? true, maxIterations: opts.maxIterations ?? 8,
    messages: [
      { ...click, content: `${opts.around ?? ''}${click.content}` },
      ...(opts.called ? [{ id: 'a1', role: 'assistant', content: '', timestamp: CLICKED_AT + 1, toolCalls: [{ id: 'tc1', name: opts.called, arguments: {} }] }] : []),
    ] as Array<Record<string, unknown>>,
    modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'h' } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 't1', currentIterationSpanId: 'i1', researchModeActive: false, toolsUsedInTurn: [], isSimpleTaskMode: false } as never),
    turnQualityState: {},
    control: ControlState.forTest({ runAbortController: { signal: { aborted: false } } } as never),
    stats: RunStatsState.forTest({ totalToolCallCount: 0 } as never),
    enableDeliveryCritic: false,
    nudgeManager: { runNudgeChecks: vi.fn(() => false), runOutputValidation: vi.fn(() => false), getModifiedFiles: vi.fn(() => new Set<string>()), getModifiedFilesSince: vi.fn(() => []) },
    onEvent: vi.fn(),
    telemetryAdapter: { onTurnEnd: vi.fn() },
  };
  const assembly = {
    stripInternalFormatMimicry: vi.fn((text: string) => text),
    generateId: vi.fn().mockReturnValue('reply'),
    addAndPersistMessage: vi.fn(async (message: Record<string, unknown>) => { ctx.messages.push(message); }),
    injectSystemMessage: vi.fn(),
    updateContextHealth: vi.fn(),
  };
  const finalizer = { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn() };
  const processor = new MessageProcessor(ctx as unknown as RuntimeContext, assembly as unknown as ContextAssembly, finalizer as unknown as RunFinalizer, {} as ToolExecutionEngine);
  const reply = (content: string, iterations = 1) => processor.handleTextResponse(
    { type: 'text', content, contentParts: [{ type: 'text', text: content }], finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } } as never, false, iterations, false, { endSpan: vi.fn() },
  );
  const sent = () => assembly.addAndPersistMessage.mock.calls.at(-1)?.[0] as { content: string; contentParts?: Array<{ text: string }> } | undefined;
  return { ctx, assembly, reply, sent };
}

describe('MessageProcessor re-run click gate', () => {
  beforeEach(() => { state.locale = 'en'; state.tasks = [stopped]; });

  it.each(['zh', 'en'] as const)('takes back a %s reply that says the task was restarted when nothing was started, and asks for the call', async (locale) => {
    state.locale = locale;
    const { ctx, assembly, reply, sent } = setup();
    expect(await reply(locale === 'zh' ? '已经重新开始了，跑完告诉你。' : claim)).toBe('continue');
    expect(assembly.injectSystemMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(locale === 'zh' ? /没有调用过 delegate_task，任务并没有重新开始.*请现在调用 delegate_task/ : /delegate_task was not called in this turn, so nothing has been started.*Call delegate_task now/),
      'no-action-guard',
    );
    expect(sent()).toBeUndefined();
    // The words may already be on screen.
    expect(ctx.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'message_delta', data: expect.objectContaining({ op: 'replace', text: '' }) }));
  });

  it.each([['zh', '后台任务还没有重新开始。'], ['en', 'The background task has not been started again yet.']] as const)(
    'opens the %s reply with the fact when the second attempt starts nothing either', async (locale, fact) => {
      state.locale = locale;
      const { assembly, reply, sent } = setup();
      expect(await reply(claim, 1)).toBe('continue');
      expect(await reply(claim, 2)).toBe('break');
      expect(assembly.injectSystemMessage).toHaveBeenCalledOnce();
      expect(sent()?.content).toBe(`${fact}\n\n${claim}`);
      expect(sent()?.contentParts?.map((part) => part.text).join('')).toBe(`${fact}\n\n${claim}`);
    });

  it('knows the click when the host has put its own text around the words of the user', async () => {
    expect(await setup({ around: '<turn_system_context>\nThe panel is open.\n</turn_system_context>\n\n' }).reply(claim)).toBe('continue');
  });

  it('states the fact at once on the last allowed step', async () => {
    const { assembly, reply, sent } = setup({ maxIterations: 1 });
    expect(await reply(claim)).toBe('break');
    expect(assembly.injectSystemMessage).not.toHaveBeenCalled();
    expect(sent()?.content).toMatch(/^The background task has not been started again yet\./);
  });

  it('still acts when that earlier re-run has hit the limit as well', async () => {
    state.tasks = [stopped, { ...stopped, id: 'again', rerunsStoppedCommand: true, createdAt: CLICKED_AT - 100 }];
    expect(await setup().reply(claim)).toBe('continue');
  });

  it.each<[string, Parameters<typeof setup>[0], Array<Record<string, unknown>>]>([
    ['the task was handed over', { called: 'delegate_task' }, [stopped]],
    ['the host handed the step over by itself', { called: 'Bash' }, [stopped, { id: 'new', status: 'running', createdAt: CLICKED_AT + 5 }]],
    ['the helper had already started the command again', {}, [{ id: 'old', status: 'running', earlierStop: { limitMs: 1_800_000, again: true }, createdAt: 1 }]],
    ['an earlier click already runs the command again', {}, [stopped, { id: 'again', status: 'running', rerunsStoppedCommand: true, createdAt: CLICKED_AT - 100 }]],
    ['nothing in this chat hit a limit', {}, [{ id: 'old', status: 'completed', createdAt: 1 }]],
    ['the user asked something else', { text: 'Is the backup still running?' }, [stopped]],
    ['the turn belongs to a helper', { foreground: false }, [stopped]],
  ])('leaves the reply alone when %s', async (_name, opts, tasks) => {
    state.tasks = tasks;
    const { assembly, reply, sent } = setup(opts);
    expect(await reply(claim)).toBe('break');
    expect(assembly.injectSystemMessage).not.toHaveBeenCalled();
    expect(sent()?.content).toBe(claim);
  });
});
