import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { AgentEvent } from '../../../src/shared/contract';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { loadAllHooksConfig } from '../../../src/host/hooks/configParser';

vi.mock('../../../src/host/hooks/configParser', () => ({
  loadAllHooksConfig: vi.fn(),
  matchesCondition: vi.fn().mockReturnValue(true),
}));

vi.mock('../../../src/host/hooks/builtinHookExecutor', () => ({
  getBuiltinHookExecutor: () => ({ executeForEvent: async () => [] }),
}));

function makeRuntime(overrides: Partial<RuntimeContext> = {}) {
  const events: AgentEvent[] = [];
  const ctx = {
    sessionId: 'session-iso-1',
    workingDirectory: process.cwd(),
    enableHooks: true,
    messages: [
      { id: 'user-msg-1', role: 'user', content: 'run task', timestamp: 100 },
    ],
    turn: new TurnState(),
    onEvent: (event: AgentEvent) => {
      events.push(event);
    },
    ...overrides,
  } as unknown as RuntimeContext;
  const runtime = new ConversationRuntime(ctx);
  return { runtime, ctx, events };
}

describe('ConversationRuntime hook cross-run isolation and turnId tagging', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadAllHooksConfig).mockResolvedValue([
      {
        event: 'UserPromptSubmit',
        matcher: null,
        source: 'global',
        parallel: false,
        hookType: 'observer',
        hooks: [{ type: 'command', command: 'true', name: 'Session tracker' }],
      },
      {
        event: 'Stop',
        matcher: null,
        source: 'global',
        parallel: false,
        hookType: 'decision',
        hooks: [{ type: 'command', command: 'true', name: 'Stop check' }],
      },
    ]);
  });

  it('tags foreground startup hooks with the visible user message id and mid-turn hooks with currentTurnId', async () => {
    const { runtime, ctx, events } = makeRuntime();
    await runtime.initializeUserHooks();

    // Before setupIteration sets currentTurnId, UserPromptSubmit runs during startup
    await ctx.hookManager!.triggerUserPromptSubmit('run task', ctx.sessionId);

    // After setupIteration sets currentTurnId, Stop runs
    ctx.turn.beginTurn('runtime-turn-1', 'span-1');
    await ctx.hookManager!.triggerStop('done', ctx.sessionId);

    const started = events.filter((event) => event.type === 'hook_started');
    const triggers = events.filter((event) => event.type === 'hook_trigger');
    expect(started).toHaveLength(2);
    expect(triggers).toHaveLength(2);

    expect((started[0].data as { turnId?: string; event: string })).toMatchObject({
      event: 'UserPromptSubmit',
      turnId: 'user-msg-1',
    });
    expect((triggers[0].data as { turnId?: string; event: string })).toMatchObject({
      event: 'UserPromptSubmit',
      turnId: 'user-msg-1',
    });
    expect((started[1].data as { turnId?: string; event: string })).toMatchObject({
      event: 'Stop',
      turnId: 'runtime-turn-1',
    });
    expect((triggers[1].data as { turnId?: string; event: string })).toMatchObject({
      event: 'Stop',
      turnId: 'runtime-turn-1',
    });
  });

  it.each([
    { label: 'auxiliaryRun=true', overrides: { auxiliaryRun: true } },
    { label: 'historyVisibility=meta', overrides: { historyVisibility: 'meta' as const } },
  ])('still executes hooks locally but suppresses foreground stream emission for $label', async ({ overrides }) => {
    const { runtime, ctx, events } = makeRuntime(overrides);
    await runtime.initializeUserHooks();

    await ctx.hookManager!.triggerUserPromptSubmit('delegated prompt', ctx.sessionId);
    await ctx.hookManager!.triggerStop('delegated done', ctx.sessionId);

    // Hooks still ran and recorded in HookManager history
    expect(ctx.hookManager!.getTriggerHistory().map((entry) => entry.event)).toEqual([
      'UserPromptSubmit',
      'Stop',
    ]);
    // Foreground session event stream stays clean — no cross-run mixing
    expect(events.filter((event) => event.type === 'hook_trigger' || event.type === 'hook_started')).toEqual([]);
  });
});
