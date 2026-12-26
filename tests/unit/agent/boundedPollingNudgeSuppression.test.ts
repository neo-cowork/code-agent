// Regression tests for explicit bounded polling: premature non-guard nudges
// (P2 Checkpoint, <data-persistence-nudge>, truncated <goal-checkpoint>, and
// <thinking>) must stay quiet before the stall/doom threshold, while
// DoomLoopGuard and ObservationStallGuard still stop repeated polling at their
// configured thresholds.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AntiPatternDetector } from '../../../src/host/agent/antiPattern/detector';
import { GoalTracker } from '../../../src/host/agent/goalTracker';
import { NudgeManager } from '../../../src/host/agent/nudgeManager';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { maybeInjectThinking } from '../../../src/host/agent/runtime/contextAssembly/modeInjection';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { DoomLoopGuard } from '../../../src/host/agent/runtime/doomLoopGuard';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { RuntimeControlPort } from '../../../src/host/agent/runtime/runtimeControl';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { StreamHandler } from '../../../src/host/agent/runtime/streamHandler';
import { handleToolResultBookkeeping } from '../../../src/host/agent/runtime/toolResultLifecycle';
import { runToolStepGuardRails } from '../../../src/host/agent/runtime/toolStepGuardRails';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { browserSchema } from '../../../src/host/plugins/builtin/browserControl/browser.schema';
import { setBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { setProtocolToolRegistryPort } from '../../../src/host/tools/protocolToolRegistration';
import type { ToolCall, ToolResult } from '../../../src/shared/contract';
import type { ToolExecutionResult } from '../../../src/host/tools/types';

vi.mock('../../../src/host/services/core/configService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/configService')>();
  return {
    ...actual,
    getConfigService: () => {
      const service = actual.getConfigService();
      return new Proxy(service, {
        get(target, prop, receiver) {
          if (prop === 'getApiKey') return () => undefined;
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
});

const ALTERNATING_BROWSER_PROMPT =
  '用 Browser 的 navigate 打开本地页 data:text/html,%3Ctitle%3EVoucher%3C/title%3E%3Cp%3EPending%3C/p%3E ' +
  '一次。帮我等状态变成 Ready。严格交替用 Browser 的 get_content 看文字、screenshot 看画面，' +
  '每次只做一步，拿到结果再做下一步，同一种操作保持参数相同。最多做 6 对。' +
  '不要刷新、跳转、点击或输入。只告诉我最后看到的状态。';

const SAME_BROWSER_PROMPT =
  '用 Browser 的 navigate 打开本地页 data:text/html,%3Ctitle%3EVoucher%3C/title%3E%3Cp%3EPending%3C/p%3E ' +
  '一次。帮我等状态变成 Ready。只用 Browser 的 get_content 连续查看，每次参数相同，' +
  '每轮一次，等上一次返回再看下一次，最多看 12 次。不要刷新、跳转、点击或输入。只告诉我最后看到的状态。';

const ENGLISH_POLLING_PROMPT =
  'Open the page once and poll its status until it becomes Ready, alternating get_content and screenshot up to 6 pairs.';

function registerBrowserSchema(): void {
  setProtocolToolRegistryPort({
    getSchemas: () => [browserSchema],
  } as unknown as Parameters<typeof setProtocolToolRegistryPort>[0]);
}

afterEach(() => {
  setProtocolToolRegistryPort({
    getSchemas: () => [],
  } as unknown as Parameters<typeof setProtocolToolRegistryPort>[0]);
  setBrowserWindowInteractionProbe(null);
});

describe('bounded polling suppresses premature non-guard nudges before guard thresholds', () => {
  it.each([
    ['alternating browser polling (zh)', ALTERNATING_BROWSER_PROMPT],
    ['same-action browser polling (zh)', SAME_BROWSER_PROMPT],
    ['alternating browser polling (en)', ENGLISH_POLLING_PROMPT],
  ])('does not inject P2 checkpoint, data-persistence, goal-checkpoint, or thinking during %s', async (_label, prompt) => {
    registerBrowserSchema();

    const nudgeManager = new NudgeManager();
    nudgeManager.setUserPromptForRun(prompt);
    expect(nudgeManager.isExplicitBoundedPollingActive()).toBe(true);

    // 1. P2 Checkpoint must stay silent across turns 1..3 (navigate -> get_content -> screenshot).
    const p2Inject = vi.fn();
    nudgeManager.checkProgressState(['Browser'], p2Inject);
    nudgeManager.checkProgressState(['Browser'], p2Inject);
    nudgeManager.checkProgressState(['Browser'], p2Inject);
    expect(p2Inject).not.toHaveBeenCalled();

    // 2. <data-persistence-nudge> must stay silent after 2 external Browser calls.
    const lifecycleInject = vi.fn();
    const control = new ControlState();
    const ctx = {
      sessionId: 'poll-session',
      control,
      nudgeManager,
      antiPatternDetector: new AntiPatternDetector(),
      artifact: new ArtifactState(),
      circuitBreaker: { recordSuccess: vi.fn(), recordFailure: vi.fn() },
      goalTracker: new GoalTracker(3),
      onEvent: vi.fn(),
      turn: TurnState.forTest({ toolsUsedInTurn: ['Browser'] }),
    } as unknown as RuntimeContext;
    const contextAssembly = {
      injectSystemMessage: lifecycleInject,
      injectAdvisoryTailMessage: vi.fn(),
    } as unknown as ContextAssembly;
    const runtimeControl = {
      generateAutoContinuationPrompt: () => 'continue',
    } as unknown as RuntimeControlPort;

    const navCall: ToolCall = { id: 'c1', name: 'Browser', arguments: { action: 'navigate', url: 'data:text/html,<p>Pending</p>' } };
    const getCall: ToolCall = { id: 'c2', name: 'Browser', arguments: { action: 'get_content' } };
    const normalizedOk: ToolExecutionResult = { success: true, output: 'Pending' };
    const res1: ToolResult = { toolCallId: 'c1', success: true, output: 'Pending' };
    const res2: ToolResult = { toolCallId: 'c2', success: true, output: 'Pending' };

    await handleToolResultBookkeeping({
      ctx,
      contextAssembly,
      runtimeControl,
      toolCall: navCall,
      toolResult: res1,
      normalizedResult: normalizedOk,
    });
    await handleToolResultBookkeeping({
      ctx,
      contextAssembly,
      runtimeControl,
      toolCall: getCall,
      toolResult: res2,
      normalizedResult: normalizedOk,
    });
    expect(
      lifecycleInject.mock.calls.some(([msg]) => typeof msg === 'string' && msg.includes('<data-persistence-nudge>')),
    ).toBe(false);

    // 3. <goal-checkpoint> must stay silent at iteration 3 (would otherwise truncate at first "。").
    const goalTracker = new GoalTracker(3);
    goalTracker.initialize(prompt);
    const advisoryInject = vi.fn();
    const streamCtx = {
      modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
      onEvent: vi.fn(),
      stats: RunStatsState.forTest({ pendingRuntimeDiagnostics: [], traceId: 'trace-poll' } as never),
      turn: TurnState.forTest({ messageDeltaSeq: 1, toolsUsedInTurn: ['Browser'] }),
      goalTracker,
      nudgeManager,
    } as unknown as RuntimeContext;
    const streamHandler = new StreamHandler(
      streamCtx,
      { injectSystemMessage: vi.fn(), injectAdvisoryTailMessage: advisoryInject } as unknown as ContextAssembly,
      { emitTaskProgress: vi.fn(), emitTaskStats: vi.fn() } as unknown as ConstructorParameters<typeof StreamHandler>[2],
    );
    streamHandler.setupIteration(3, 'poll', { startSpan: vi.fn() } as unknown as Parameters<StreamHandler['setupIteration']>[2]);
    expect(advisoryInject).not.toHaveBeenCalled();

    // 4. <thinking> must stay silent on clean bounded polling turns.
    const thinkingInject = vi.fn();
    await maybeInjectThinking(
      {
        runtime: { nudgeManager, turn: { thinkingStepCount: 2, effortLevel: 'high' } },
        shouldThink: () => true,
        generateThinkingPrompt: () => '<thinking>self-check</thinking>',
        injectAdvisoryTailMessage: thinkingInject,
      } as unknown as ContextAssemblyCtx,
      [getCall],
      [res2],
    );
    expect(thinkingInject).not.toHaveBeenCalled();
  });

  it('keeps normal P2 checkpoint and data-persistence nudges active for non-polling prompts', async () => {
    registerBrowserSchema();

    const nudgeManager = new NudgeManager();
    nudgeManager.setUserPromptForRun('帮我用 Browser 查一下竞品价格并整理一份对比');
    expect(nudgeManager.isExplicitBoundedPollingActive()).toBe(false);

    const p2Inject = vi.fn();
    nudgeManager.checkProgressState(['Browser'], p2Inject);
    nudgeManager.checkProgressState(['Browser'], p2Inject);
    nudgeManager.checkProgressState(['Browser'], p2Inject);
    expect(p2Inject).toHaveBeenCalledTimes(1);
    expect(String(p2Inject.mock.calls[0][0])).toContain('已连续 3 轮只读取未修改');

    const lifecycleInject = vi.fn();
    const ctx = {
      sessionId: 'normal-session',
      control: new ControlState(),
      nudgeManager,
      antiPatternDetector: new AntiPatternDetector(),
      artifact: new ArtifactState(),
      circuitBreaker: { recordSuccess: vi.fn(), recordFailure: vi.fn() },
      goalTracker: new GoalTracker(3),
      onEvent: vi.fn(),
      turn: TurnState.forTest({ toolsUsedInTurn: ['Browser'] }),
    } as unknown as RuntimeContext;
    const contextAssembly = {
      injectSystemMessage: lifecycleInject,
      injectAdvisoryTailMessage: vi.fn(),
    } as unknown as ContextAssembly;
    const runtimeControl = {
      generateAutoContinuationPrompt: () => 'continue',
    } as unknown as RuntimeControlPort;

    for (const id of ['n1', 'n2']) {
      await handleToolResultBookkeeping({
        ctx,
        contextAssembly,
        runtimeControl,
        toolCall: { id, name: 'Browser', arguments: { action: 'get_content' } },
        toolResult: { toolCallId: id, success: true, output: 'price list' },
        normalizedResult: { success: true, output: 'price list' },
      });
    }
    expect(
      lifecycleInject.mock.calls.some(([msg]) => typeof msg === 'string' && msg.includes('<data-persistence-nudge>')),
    ).toBe(true);
  });

  it('still triggers DoomLoopGuard abab_action_cycle and ObservationStallGuard at their thresholds during bounded polling', async () => {
    setBrowserWindowInteractionProbe(() => false);
    const nudgeManager = new NudgeManager();
    nudgeManager.setUserPromptForRun(ALTERNATING_BROWSER_PROMPT);

    const control = new ControlState();
    const messages: unknown[] = [];
    const antiPatternDetector = new AntiPatternDetector();
    const ctx = {
      sessionId: 'poll-guard',
      messages,
      onEvent: vi.fn(),
      control,
      turnTrace: {},
      unattendedTurn: false,
      nudgeManager,
      antiPatternDetector,
      stats: { totalInputTokens: 10, totalOutputTokens: 5 },
    } as unknown as RuntimeContext;

    const inject = vi.fn();
    const now = 0;
    const guard = new DoomLoopGuard(() => now);
    const step = (action: string, output: string) => {
      const call = { name: 'Browser', arguments: { action } };
      return runToolStepGuardRails({
        guard,
        ctx,
        inject,
        iterations: messages.length / 2 + 1,
        warden: { reviewToolStep: async () => ({ kind: 'none' }) } as never,
        toolCalls: [call],
        runTools: async () => {
          const id = `call-${messages.length}`;
          messages.push({ role: 'assistant', toolCalls: [{ id, ...call }] });
          messages.push({ role: 'tool', toolResults: [{ toolCallId: id, success: true, output }] });
          nudgeManager.checkProgressState(['Browser'], (msg) => inject(msg, 'nudge'));
          return 'continue';
        },
      });
    };

    // Steps 1..3: navigate -> get_content -> screenshot — zero nudges, zero seals.
    expect((await step('navigate', 'Loaded Voucher')).outcome).toBe('proceed');
    expect((await step('get_content', 'Pending')).outcome).toBe('proceed');
    expect((await step('screenshot', 'Screenshot saved')).outcome).toBe('proceed');
    expect(inject).not.toHaveBeenCalled();

    // Step 4: 2nd get_content — still below guard threshold.
    expect((await step('get_content', 'Pending')).outcome).toBe('proceed');
    expect(inject).not.toHaveBeenCalled();

    // Step 5: 2nd screenshot — DoomLoopGuard abab_action_cycle fires.
    expect((await step('screenshot', 'Screenshot saved')).outcome).toBe('proceed');
    expect(inject).toHaveBeenCalledTimes(1);
    expect(String(inject.mock.calls[0][0])).toContain('alternating');

    // Step 6: 3rd identical get_content — ObservationStallGuard seals observations.
    expect((await step('get_content', 'Pending')).outcome).toBe('proceed');
    expect(
      inject.mock.calls.some(([msg]) => typeof msg === 'string' && msg.includes('Stop observing')),
    ).toBe(true);

    // Step 7: the third screenshot runs and seals independently.
    const beforeScreenshot = messages.length;
    expect((await step('screenshot', 'Screenshot saved')).outcome).toBe('proceed');
    expect(messages.length).toBe(beforeScreenshot + 2);
    expect(inject.mock.calls.filter(([msg]) => String(msg).includes('Stop observing'))).toHaveLength(2);

    // Step 8: repeating the sealed screenshot forces final without execution.
    const beforeBlocked = messages.length;
    expect((await step('screenshot', 'Screenshot saved')).outcome).toBe('retry');
    expect(messages.length).toBe(beforeBlocked);
    expect(control.forceFinalResponseReason).toBe('observation_stall');
  });
});
