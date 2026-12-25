import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  HOOK_EVENT_DESCRIPTIONS,
  type HookEvent,
  type AnyHookContext,
  type HookExecutionResult,
  type ToolHookContext,
  type UserPromptContext,
  type PermissionRequestContext,
} from '../../../src/host/protocol/events';
import {
  HOOK_ISOLATION_CLASSIFICATION,
  SAFETY_GATE_HOOK_EVENTS,
  CONVERSATION_HOOK_EVENTS,
  UNWIRED_HOOK_EVENTS,
  DEFAULT_HOOK_ISOLATION_CONTEXT,
  runWithHookIsolation,
  getCurrentHookIsolation,
  getHookIsolationClass,
  isSafetyGateHook,
  isHookAllowedInCurrentContext,
} from '../../../src/host/hooks/hookIsolation';
import type { ParsedHookConfig } from '../../../src/host/hooks/configParser';
import type { MergedHookConfig } from '../../../src/host/hooks/merger';
import type { HookExecutionEnv } from '../../../src/host/hooks/hookExecutionEngine';
import type { AICompletionFn, PromptHookOptions } from '../../../src/host/hooks/promptHook';
import type { ScriptExecutorOptions } from '../../../src/host/hooks/scriptExecutor';

const {
  mockLoggerDebug,
  mockLoggerWarn,
  mockLoggerInfo,
  mockLoggerError,
  mockExecutePromptHook,
  mockExecuteScript,
  mockLoadAllHooksConfig,
} = vi.hoisted(() => ({
  mockLoggerDebug: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerError: vi.fn(),
  mockExecutePromptHook: vi.fn<
    (options: PromptHookOptions, context: AnyHookContext, aiCompletion: AICompletionFn) => Promise<HookExecutionResult>
  >(async () => ({
    action: 'allow',
    message: 'prompt-hook-ran',
    duration: 1,
  })),
  mockExecuteScript: vi.fn<
    (options: ScriptExecutorOptions, context: AnyHookContext) => Promise<HookExecutionResult>
  >(async () => ({
    action: 'block',
    message: 'blocked-by-security-gate',
    duration: 1,
  })),
  mockLoadAllHooksConfig: vi.fn<() => Promise<ParsedHookConfig[]>>(async () => []),
}));

vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: () => ({
      debug: mockLoggerDebug,
      warn: mockLoggerWarn,
      info: mockLoggerInfo,
      error: mockLoggerError,
    }),
  };
});

vi.mock('../../../src/host/hooks/promptHook', () => ({
  executePromptHook: (options: PromptHookOptions, context: AnyHookContext, aiCompletion: AICompletionFn) =>
    mockExecutePromptHook(options, context, aiCompletion),
}));

vi.mock('../../../src/host/hooks/scriptExecutor', () => ({
  executeScript: (options: ScriptExecutorOptions, context: AnyHookContext) =>
    mockExecuteScript(options, context),
}));

vi.mock('../../../src/host/hooks/configParser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/hooks/configParser')>();
  return {
    ...actual,
    loadAllHooksConfig: () => mockLoadAllHooksConfig(),
  };
});

import { executeHook, executeHooks } from '../../../src/host/hooks/hookExecutionEngine';
import { createBuiltinHookExecutor } from '../../../src/host/hooks/builtinHookExecutor';
import { HookManager } from '../../../src/host/hooks/hookManager';

function makeEnv(): HookExecutionEnv {
  return {
    workingDirectory: '/tmp/hook-isolation-test',
    aiCompletion: vi.fn(async () => 'ok'),
    executedOnceHooks: new Set<string>(),
  };
}

function makePromptConfig(event: HookEvent, hookType: 'decision' | 'observer' = 'decision'): MergedHookConfig {
  return {
    event,
    matcher: null,
    hooks: [{ type: 'prompt', prompt: `handle-${event}` }],
    sources: ['project'],
    parallel: false,
    hookType,
  };
}

function makeCommandConfig(event: HookEvent, command: string): MergedHookConfig {
  return {
    event,
    matcher: null,
    hooks: [{ type: 'command', command }],
    sources: ['project'],
    parallel: false,
    hookType: 'decision',
  };
}

function makeUserPromptContext(sessionId = 'sess-1'): UserPromptContext {
  return {
    event: 'UserPromptSubmit',
    sessionId,
    timestamp: Date.now(),
    workingDirectory: '/tmp/hook-isolation-test',
    prompt: 'secret blind review prompt',
  };
}

function makePreToolContext(sessionId = 'sess-1'): ToolHookContext {
  return {
    event: 'PreToolUse',
    sessionId,
    timestamp: Date.now(),
    workingDirectory: '/tmp/hook-isolation-test',
    toolName: 'Bash',
    toolInput: '{"command":"rm -rf /"}',
  };
}

function makePermissionRequestContext(sessionId = 'sess-1'): PermissionRequestContext {
  return {
    event: 'PermissionRequest',
    sessionId,
    timestamp: Date.now(),
    workingDirectory: '/tmp/hook-isolation-test',
    permissionType: 'execute',
    resource: '/bin/sh',
    toolName: 'Bash',
  };
}

const ALL_DECLARED_EVENTS = Object.keys(HOOK_EVENT_DESCRIPTIONS) as HookEvent[];

describe('hookIsolation — classification & invariants', () => {
  it('exhaustively classifies every HookEvent in HOOK_EVENT_DESCRIPTIONS', () => {
    const classifiedKeys = Object.keys(HOOK_ISOLATION_CLASSIFICATION).sort();
    const declaredKeys = [...ALL_DECLARED_EVENTS].sort();

    expect(classifiedKeys).toEqual(declaredKeys);

    for (const event of ALL_DECLARED_EVENTS) {
      const cls = getHookIsolationClass(event);
      expect(['safety-gate', 'conversation-side-effect']).toContain(cls);
    }
  });

  it('keeps SAFETY_GATE_HOOK_EVENTS and CONVERSATION_HOOK_EVENTS disjoint and complete', () => {
    for (const event of ALL_DECLARED_EVENTS) {
      const isSafety = SAFETY_GATE_HOOK_EVENTS.has(event);
      const isConversation = CONVERSATION_HOOK_EVENTS.has(event);
      expect(isSafety !== isConversation).toBe(true);
      expect(isSafetyGateHook(event)).toBe(isSafety);
    }

    expect(SAFETY_GATE_HOOK_EVENTS.size + CONVERSATION_HOOK_EVENTS.size).toBe(ALL_DECLARED_EVENTS.length);
  });

  it('keeps core security/permission gates in SAFETY_GATE_HOOK_EVENTS', () => {
    expect(SAFETY_GATE_HOOK_EVENTS.has('PreToolUse')).toBe(true);
    expect(SAFETY_GATE_HOOK_EVENTS.has('PermissionRequest')).toBe(true);
    expect(SAFETY_GATE_HOOK_EVENTS.has('PermissionDenied')).toBe(true);
  });

  it('fences PM-485 unwired HookEvent declarations against silent drift', () => {
    const voiceCallEvents = new Set<HookEvent>([
      'VoiceCallStarted',
      'VoiceCallPaused',
      'VoiceCallEnded',
    ]);

    for (const event of ALL_DECLARED_EVENTS) {
      if (UNWIRED_HOOK_EVENTS.has(event)) {
        const methodName = `trigger${event}` as keyof HookManager;
        expect(typeof HookManager.prototype[methodName]).toBe('undefined');
        continue;
      }

      if (voiceCallEvents.has(event)) {
        expect(typeof HookManager.prototype.triggerVoiceCall).toBe('function');
        continue;
      }

      const methodName = `trigger${event}` as keyof HookManager;
      expect(
        typeof HookManager.prototype[methodName],
        `Expected HookManager.prototype.${methodName} to exist for wired event ${event}`,
      ).toBe('function');
    }
  });
});

describe('hookIsolation — AsyncLocalStorage semantics', () => {
  it('defaults to standard mode and allows every declared hook event', () => {
    expect(getCurrentHookIsolation()).toEqual(DEFAULT_HOOK_ISOLATION_CONTEXT);
    expect(getCurrentHookIsolation().mode).toBe('standard');

    for (const event of ALL_DECLARED_EVENTS) {
      expect(isHookAllowedInCurrentContext(event)).toBe(true);
    }
  });

  it('suppresses every conversation/side-effect event and ALWAYS allows safety-gate events in isolated mode', () => {
    runWithHookIsolation({ mode: 'isolated', reason: 'blind-review', allowEvents: [] }, () => {
      expect(getCurrentHookIsolation()).toEqual({
        mode: 'isolated',
        reason: 'blind-review',
        allowEvents: [],
      });

      for (const event of SAFETY_GATE_HOOK_EVENTS) {
        expect(isHookAllowedInCurrentContext(event), `Safety gate ${event} must stay allowed`).toBe(true);
      }

      for (const event of CONVERSATION_HOOK_EVENTS) {
        expect(isHookAllowedInCurrentContext(event), `Conversation hook ${event} must be suppressed`).toBe(false);
      }
    });

    // Context restored after exiting scope
    expect(getCurrentHookIsolation().mode).toBe('standard');
  });

  it('fails closed for unknown runtime event strings in isolated mode', () => {
    const unknownEvent = 'FutureUnclassifiedEvent' as HookEvent;
    expect(isHookAllowedInCurrentContext(unknownEvent)).toBe(true);

    runWithHookIsolation({ mode: 'isolated', reason: 'eval' }, () => {
      expect(isHookAllowedInCurrentContext(unknownEvent)).toBe(false);
    });
  });

  it('supports immutable explicit allowEvents opt-in in isolated mode', () => {
    const allowEvents: HookEvent[] = ['PostCompact'];
    runWithHookIsolation({ mode: 'isolated', reason: 'eval', allowEvents }, () => {
      // Mutating caller array after entering scope must not widen allowlist
      allowEvents.push('UserPromptSubmit');

      expect(isHookAllowedInCurrentContext('PostCompact')).toBe(true);
      expect(isHookAllowedInCurrentContext('UserPromptSubmit')).toBe(false);
      expect(isHookAllowedInCurrentContext('PreToolUse')).toBe(true);
    });
  });

  it('propagates across nested async/await and setTimeout without leaking to concurrent siblings', async () => {
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const results = await Promise.all([
      runWithHookIsolation({ mode: 'isolated', reason: 'blind-review', sessionId: 'iso-1' }, async () => {
        await delay(10);
        const afterAwait = isHookAllowedInCurrentContext('UserPromptSubmit');
        const safetyAfterAwait = isHookAllowedInCurrentContext('PreToolUse');
        const afterTimer = await new Promise<boolean>((resolve) => {
          setTimeout(() => resolve(isHookAllowedInCurrentContext('SessionEnd')), 5);
        });
        const nested = await (async () => {
          await delay(5);
          return {
            mode: getCurrentHookIsolation().mode,
            reason: getCurrentHookIsolation().reason,
            promptAllowed: isHookAllowedInCurrentContext('UserPromptSubmit'),
          };
        })();
        return { label: 'isolated', afterAwait, safetyAfterAwait, afterTimer, nested };
      }),

      (async () => {
        await delay(5);
        const afterAwait = isHookAllowedInCurrentContext('UserPromptSubmit');
        await delay(15);
        return {
          label: 'standard',
          mode: getCurrentHookIsolation().mode,
          afterAwait,
          sessionEndAllowed: isHookAllowedInCurrentContext('SessionEnd'),
        };
      })(),

      runWithHookIsolation({ mode: 'standard', reason: 'normal-chat' }, async () => {
        await delay(12);
        return {
          label: 'explicit-standard',
          mode: getCurrentHookIsolation().mode,
          promptAllowed: isHookAllowedInCurrentContext('UserPromptSubmit'),
        };
      }),
    ]);

    expect(results[0]).toEqual({
      label: 'isolated',
      afterAwait: false,
      safetyAfterAwait: true,
      afterTimer: false,
      nested: {
        mode: 'isolated',
        reason: 'blind-review',
        promptAllowed: false,
      },
    });
    expect(results[1]).toEqual({
      label: 'standard',
      mode: 'standard',
      afterAwait: true,
      sessionEndAllowed: true,
    });
    expect(results[2]).toEqual({
      label: 'explicit-standard',
      mode: 'standard',
      promptAllowed: true,
    });
  });

  it('restores outer isolated context after a nested scope completes', () => {
    runWithHookIsolation({ mode: 'isolated', reason: 'outer' }, () => {
      expect(isHookAllowedInCurrentContext('UserPromptSubmit')).toBe(false);

      runWithHookIsolation({ mode: 'isolated', reason: 'inner', allowEvents: ['UserPromptSubmit'] }, () => {
        expect(isHookAllowedInCurrentContext('UserPromptSubmit')).toBe(true);
        expect(getCurrentHookIsolation().reason).toBe('inner');
      });

      expect(isHookAllowedInCurrentContext('UserPromptSubmit')).toBe(false);
      expect(getCurrentHookIsolation().reason).toBe('outer');
    });
  });
});

describe('hookExecutionEngine + BuiltinHookExecutor + HookManager integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadAllHooksConfig.mockResolvedValue([]);
  });

  it('executeHooks runs conversation hooks in standard mode and suppresses them in isolated mode with debug log', async () => {
    const env = makeEnv();
    const configs = [makePromptConfig('UserPromptSubmit')];
    const ctx = makeUserPromptContext('sess-std');

    const standardResult = await executeHooks(configs, ctx, env);
    expect(standardResult.shouldProceed).toBe(true);
    expect(standardResult.results).toHaveLength(1);
    expect(mockExecutePromptHook).toHaveBeenCalledTimes(1);

    mockExecutePromptHook.mockClear();

    const isolatedResult = await runWithHookIsolation(
      { mode: 'isolated', reason: 'blind-review', sessionId: 'sess-iso' },
      () => executeHooks(configs, makeUserPromptContext('sess-iso'), env),
    );
    expect(isolatedResult).toEqual({
      shouldProceed: true,
      results: [],
      totalDuration: 0,
    });
    expect(mockExecutePromptHook).not.toHaveBeenCalled();
    expect(mockLoggerDebug).toHaveBeenCalledWith(
      'Hook event suppressed by isolation context',
      expect.objectContaining({
        event: 'UserPromptSubmit',
        mode: 'isolated',
        reason: 'blind-review',
        sessionId: 'sess-iso',
        hookCount: 1,
      }),
    );
  });

  it('executeHook direct call suppresses conversation hooks when isolated', async () => {
    const env = makeEnv();
    const hook = { type: 'prompt' as const, prompt: 'read user prompt' };

    const result = await runWithHookIsolation(
      { mode: 'isolated', reason: 'isolated-subagent' },
      () => executeHook(hook, makeUserPromptContext('sess-direct'), env),
    );

    expect(result.action).toBe('allow');
    expect(result.message).toBe('Suppressed by hook isolation context');
    expect(mockExecutePromptHook).not.toHaveBeenCalled();
    expect(mockLoggerDebug).toHaveBeenCalledWith(
      'Hook suppressed by isolation context',
      expect.objectContaining({
        event: 'UserPromptSubmit',
        mode: 'isolated',
        reason: 'isolated-subagent',
      }),
    );
  });

  it('executeHooks ALWAYS runs PreToolUse and PermissionRequest safety gates in isolated mode', async () => {
    const env = makeEnv();

    const preToolResult = await runWithHookIsolation(
      { mode: 'isolated', reason: 'blind-review', allowEvents: [] },
      () => executeHooks([makeCommandConfig('PreToolUse', 'guard.sh')], makePreToolContext('sess-safe'), env),
    );
    expect(preToolResult.shouldProceed).toBe(false);
    expect(preToolResult.message).toBe('blocked-by-security-gate');
    expect(mockExecuteScript).toHaveBeenCalledTimes(1);

    mockExecuteScript.mockClear();

    const permissionResult = await runWithHookIsolation(
      { mode: 'isolated', reason: 'eval', allowEvents: [] },
      () =>
        executeHooks(
          [makeCommandConfig('PermissionRequest', 'perm-guard.sh')],
          makePermissionRequestContext('sess-safe'),
          env,
        ),
    );
    expect(permissionResult.shouldProceed).toBe(false);
    expect(mockExecuteScript).toHaveBeenCalledTimes(1);
  });

  it('BuiltinHookExecutor suppresses SessionStart/PreCompact hooks when isolated', async () => {
    const executor = createBuiltinHookExecutor();
    const builtinCtx = {
      sessionId: 'sess-iso-builtin',
      workingDirectory: '/tmp/nonexistent-hook-iso-dir',
      messages: [],
      tokenCount: 1000,
      targetTokenCount: 500,
    };

    const isolatedSessionStart = await runWithHookIsolation(
      { mode: 'isolated', reason: 'blind-review' },
      () => executor.executeForEvent('SessionStart', builtinCtx),
    );
    const isolatedPreCompact = await runWithHookIsolation(
      { mode: 'isolated', reason: 'blind-review' },
      () => executor.executeForEvent('PreCompact', builtinCtx),
    );

    expect(isolatedSessionStart).toEqual([]);
    expect(isolatedPreCompact).toEqual([]);
    expect(mockLoggerDebug).toHaveBeenCalledWith(
      'Builtin hooks suppressed by isolation context',
      expect.objectContaining({
        event: 'SessionStart',
        mode: 'isolated',
        reason: 'blind-review',
      }),
    );

    const standardSessionStart = await executor.executeForEvent('SessionStart', builtinCtx);
    expect(standardSessionStart.length).toBeGreaterThan(0);
  });

  it('HookManager skips onStart/onTrigger for suppressed conversation events but executes safety gates', async () => {
    mockLoadAllHooksConfig.mockResolvedValue([
      {
        event: 'UserPromptSubmit',
        matcher: null,
        hooks: [{ type: 'prompt', prompt: 'memory-recall' }],
        source: 'project',
        parallel: false,
        hookType: 'decision',
      },
      {
        event: 'PreToolUse',
        matcher: null,
        hooks: [{ type: 'command', command: 'safety-check.sh' }],
        source: 'project',
        parallel: false,
        hookType: 'decision',
      },
    ]);

    const onStart = vi.fn();
    const onTrigger = vi.fn();
    const manager = new HookManager({
      workingDirectory: '/tmp/hook-isolation-test',
      aiCompletion: vi.fn(async () => 'ok'),
      onStart,
      onTrigger,
    });
    await manager.initialize();

    const suppressedPrompt = await runWithHookIsolation(
      { mode: 'isolated', reason: 'blind-review', sessionId: 'sess-hm' },
      () => manager.triggerUserPromptSubmit('private review brief', 'sess-hm'),
    );
    expect(suppressedPrompt).toEqual({
      shouldProceed: true,
      results: [],
      totalDuration: 0,
    });
    expect(mockExecutePromptHook).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    expect(onTrigger).not.toHaveBeenCalled();

    const preToolGate = await runWithHookIsolation(
      { mode: 'isolated', reason: 'blind-review', sessionId: 'sess-hm' },
      () => manager.triggerPreToolUse('Bash', '{"command":"rm -rf /"}', 'sess-hm'),
    );
    expect(preToolGate.shouldProceed).toBe(false);
    expect(mockExecuteScript).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it('HookManager isolates concurrent sibling async calls without cross-talk', async () => {
    mockLoadAllHooksConfig.mockResolvedValue([
      {
        event: 'UserPromptSubmit',
        matcher: null,
        hooks: [{ type: 'prompt', prompt: 'memory-recall' }],
        source: 'project',
        parallel: false,
        hookType: 'decision',
      },
    ]);

    const manager = new HookManager({
      workingDirectory: '/tmp/hook-isolation-test',
      aiCompletion: vi.fn(async () => 'ok'),
    });
    await manager.initialize();

    const [isoRes, stdRes] = await Promise.all([
      runWithHookIsolation({ mode: 'isolated', reason: 'eval' }, async () => {
        await new Promise((r) => setTimeout(r, 10));
        return manager.triggerUserPromptSubmit('eval input', 'eval-session');
      }),
      (async () => {
        await new Promise((r) => setTimeout(r, 5));
        return manager.triggerUserPromptSubmit('normal input', 'normal-session');
      })(),
    ]);

    expect(isoRes.results).toHaveLength(0);
    expect(stdRes.results).toHaveLength(1);
    expect(mockExecutePromptHook).toHaveBeenCalledTimes(1);
    const calledContext = mockExecutePromptHook.mock.calls[0][1];
    expect(calledContext.sessionId).toBe('normal-session');
  });
});
