import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoalModeController } from '../../../src/host/agent/goalModeController';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { DoomLoopGuard } from '../../../src/host/agent/runtime/doomLoopGuard';
import { answerDoomLoopHandback, releaseDoomLoopHandbackForSteer } from '../../../src/host/agent/runtime/doomLoopHandback';
import { runToolStepGuardRails } from '../../../src/host/agent/runtime/toolStepGuardRails';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { setBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';

const browser = (action: string, output = 'Pending', extra = {}) =>
  ({ name: 'Browser', arguments: { action, ...extra }, output, success: true });
const read = browser('get_content');
const list = { name: 'mcp__cua-driver__list_windows', arguments: {}, output: '[{"pid":17,"title":"Voucher"}]', success: true };
const state = { name: 'mcp__cua-driver__get_window_state', arguments: { pid: 17 }, output: 'AXStaticText Pending', success: true };
type Look = { name: string; arguments: Record<string, unknown>; output: string; success: boolean };

function run(interactive = false, unattendedTurn = false, goalMode?: GoalModeController) {
  setBrowserWindowInteractionProbe(() => interactive);
  const control = new ControlState();
  const onEvent = vi.fn();
  const messages: unknown[] = [];
  const ctx = { goalMode, stats: { totalInputTokens: 12, totalOutputTokens: 3 }, sessionId: 'watch', messages, onEvent, control, turnTrace: {}, unattendedTurn,
    antiPatternDetector: { isReadOnlyShellCommand: (s: string) => s === 'cat a' },
  } as unknown as RuntimeContext;
  const inject = vi.fn();
  let time = 0;
  const guard = new DoomLoopGuard(() => time);
  const executed = vi.fn();
  const step = (...calls: Look[]) => runToolStepGuardRails({
    guard, ctx, inject, iterations: messages.length / 2 + 1,
    warden: { reviewToolStep: async () => ({ kind: 'none' }) } as never,
    toolCalls: calls,
    runTools: async () => {
      if (control.forceFinalResponseReason) return 'break';
      executed();
      const toolCalls = calls.map(({ name, arguments: args }, i) => ({ name, arguments: args, id: messages.length + '-' + i }));
      messages.push({ role: 'assistant', toolCalls });
      messages.push({ role: 'tool', toolResults: calls.map(({ output, success }, i) => ({
        toolCallId: toolCalls[i].id, success, ...(success ? { output } : { error: output }),
      })) });
      return 'continue';
    },
  });
  const seals = () => inject.mock.calls.filter(([text]) => text.includes('Stop observing'));
  async function sequence(...calls: Look[]) {
    for (const c of calls) expect((await step(c)).outcome).toBe('proceed');
  }
  return { control, inject, executed, onEvent, step, sequence, seals, advance: (ms = 301_000) => { time += ms; } };
}

afterEach(() => {
  setBrowserWindowInteractionProbe(null);
  vi.useRealTimers();
});

describe('observation stall through runToolStepGuardRails', () => {
  it.each([
    ['back-to-back get_content', [read, read, read]],
    ['alternating get_content/screenshot', [read, browser('screenshot'), read, browser('screenshot'), read]],
    ['alternating cua list_windows/get_window_state', [list, state, list, state, list]],
    ['screenshot noise', [1, 2, 3].map(i => browser('screenshot', 'screenshot_' + i + '.png'))],
    ['failed results', Array(3).fill({ ...read, success: false, output: 'Unavailable' })],
    ['read-only Bash', Array(3).fill({ ...read, name: 'Bash', arguments: { command: 'cat a' } })],
  ] as [string, Look[]][])('%s seals once and blocks the whole next step', async (_, calls) => {
    const r = run();
    await r.sequence(...calls.slice(0, -1));
    expect(r.seals()).toHaveLength(0);
    await r.sequence(calls[calls.length - 1]);
    expect(r.seals()).toHaveLength(1);
    const sealingCall = calls[calls.length - 1];
    const different = sealingCall.name !== read.name || sealingCall.arguments.action !== 'get_content';
    if (different) {
      await r.sequence(read);
      expect(r.seals()).toHaveLength(1);
    }
    expect((await r.step(sealingCall, browser('click'))).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(calls.length + Number(different));
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it('Calculator C executes the One query after three empty looks and blocks the original params', async () => {
    const r = run(false, true);
    const window = { pid: 17, window_id: 42, include_screenshot: false };
    const capped = { ...state, arguments: { ...window, max_depth: 6, max_elements: 30 }, output: 'elements=0' };
    const query = { ...state, arguments: { ...window, query: 'One' }, output: 'elements=215 AXButton One' };
    await r.sequence(capped, capped);
    expect(r.seals()).toHaveLength(0);
    r.advance(78_974);
    await r.sequence(capped);
    expect(r.seals()).toHaveLength(1);
    r.advance(22_271);
    expect((await r.step(query)).outcome).toBe('proceed');
    expect(r.executed).toHaveBeenCalledTimes(4);
    expect(r.seals()).toHaveLength(1);
    expect((await r.step(capped)).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(4);
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it('forces final within two more alternating observations after get_content seals', async () => {
    const r = run();
    const shot = browser('screenshot');
    await r.sequence(read, shot, read, shot, read);
    expect(r.seals()).toHaveLength(1);
    await r.sequence(shot);
    expect(r.seals()).toHaveLength(2);
    expect((await r.step(read)).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(6);
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it('expires each seal from its own first observation', async () => {
    const r = run();
    await r.sequence(read, read, read);
    r.advance(100_000);
    await r.sequence(state, state, state);
    r.advance(201_000);
    await r.sequence(read);
    expect(r.seals()).toHaveLength(2);
    expect((await r.step(state)).outcome).toBe('retry');
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it.each([
    ['click', browser('click')], ['Browser wait', browser('wait')],
    ['Pending to Ready', browser('get_content', 'Ready')],
    ['empty result', browser('get_content', '')],
    ['mutating Bash', { ...read, name: 'Bash', arguments: { command: 'touch a' } }],
  ] as [string, Look][])('%s breaks the chain', async (_, change) => {
    const r = run();
    await r.sequence(read, read, change, read);
    expect(r.seals()).toHaveLength(0);
  });

  it('different args and first look older than five minutes do not seal', async () => {
    const r = run();
    await r.sequence(read, browser('get_content', 'Pending', { tabId: 'b' }), read);
    expect(r.seals()).toHaveLength(0);
    r.advance();
    await r.sequence(read);
    expect(r.seals()).toHaveLength(0);
  });

  it('wait unseals even after three looks', async () => {
    const r = run();
    await r.sequence(read, read, read, browser('wait'), read);
    expect(r.seals()).toHaveLength(1);
  });

  it('seals repeated file reads without asking to watch a screen, leaving delivery available', async () => {
    const r = run(true);
    const file = { name: 'Read', arguments: { file_path: 'design.html' }, output: 'same bytes', success: true };
    await r.sequence(file, file, file);
    expect(r.control.readLoopSealActive).toBe(true);
    expect(r.control.forceFinalResponseReason).toBeFalsy();
    expect(r.inject).toHaveBeenCalledWith(expect.stringContaining('missing destination'), 'stagnation-guard');
    expect(r.onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'doom_loop_handback' }));
  });

  it('interactive emits reason and timeout forces a final reply', async () => {
    vi.useFakeTimers();
    const r = run(true);
    await r.sequence(read, read, read);
    const pending = r.step(read);
    expect(r.onEvent).toHaveBeenCalledWith({ type: 'doom_loop_handback', data: { sessionId: 'watch', reason: 'observation_stall' } });
    await vi.runAllTimersAsync();
    expect((await pending).outcome).toBe('retry');
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  async function keepWatching(look: Look = read, goalMode?: GoalModeController) {
    const r = run(true, false, goalMode);
    await r.sequence(look, look, look);
    const pending = r.step(look);
    expect(r.onEvent).toHaveBeenCalledWith({ type: 'doom_loop_handback', data: { sessionId: 'watch', reason: 'observation_stall' } });
    r.control.recentToolFingerprints.push('same', 'same', 'same');
    expect(answerDoomLoopHandback('watch', 'retry')).toBe(true);
    expect((await pending).outcome).toBe('retry');
    expect(r.control.recentToolFingerprints).toEqual([]);
    expect(r.inject).toHaveBeenCalledWith(expect.stringContaining('Wait first'), 'stagnation-guard');
    return r;
  }

  it('retry resets both guards and asks to wait first, blocking the same Browser look', async () => {
    const r = await keepWatching();
    const before = r.inject.mock.calls.length;
    expect((await r.step(read)).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(3);
    expect(r.inject.mock.calls.slice(before)).toContainEqual([expect.stringMatching(/sleep_until.*Browser wait/), 'stagnation-guard']);
    expect(r.seals()).toHaveLength(1);
    expect(r.control.forceFinalResponseReason).toBeUndefined();
  });

  it('blocks fixed pid cua get_window_state after retry', async () => {
    const r = await keepWatching(state);
    expect((await r.step(state)).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(3);
  });

  const sleep = { name: 'sleep_until', arguments: { until: 'PT2M', reason: 'Check the board' }, output: 'Parked', success: true };
  const discover = { name: 'ToolSearch', arguments: { query: 'select:sleep_until' }, output: 'sleep_until', success: true };

  it('ToolSearch after retry cannot send identical get_window_state to runTools', async () => {
    const ledgerLook = { ...state, arguments: { include_screenshot: false, max_elements: 3, pid: 47455, window_id: 11362 } };
    const r = await keepWatching(ledgerLook);
    await r.sequence(discover);
    expect(r.executed).toHaveBeenCalledTimes(4);
    const attempt = await r.step(ledgerLook);
    expect(r.executed).toHaveBeenCalledTimes(4);
    expect(attempt.outcome).toBe('retry');
    expect(r.onEvent).toHaveBeenCalledTimes(1);
  });

  it('ToolSearch leaves screenshots blocked and preserves the first warning across discovery', async () => {
    const r = await keepWatching();
    await r.sequence(discover);
    expect((await r.step(browser('screenshot'))).outcome).toBe('retry');
    expect(r.control.forceFinalResponseReason).toBeUndefined();
    await r.sequence({ ...discover, name: 'tool_search' });
    expect((await r.step(read)).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(5);
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it('ToolSearch followed by a blocked screenshot still allows sleep_until to park', async () => {
    const r = await keepWatching();
    await r.sequence(discover);
    expect((await r.step(browser('screenshot'))).outcome).toBe('retry');
    expect((await r.step(sleep)).outcome).toBe('parked');
    expect(r.executed).toHaveBeenCalledTimes(5);
  });

  it('Browser wait after ToolSearch releases the next look', async () => {
    const r = await keepWatching();
    await r.sequence(discover, browser('wait'), read);
    expect(r.executed).toHaveBeenCalledTimes(6);
  });

  it('blocks a different screenshot even alongside a wait', async () => {
    const r = await keepWatching();
    expect((await r.step(browser('wait'), browser('screenshot'))).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(3);
  });

  it.each(['wait', 'click'])('Browser %s after retry allows the following look', async action => {
    const r = await keepWatching();
    await r.sequence(browser(action), read);
    expect(r.executed).toHaveBeenCalledTimes(5);
    expect(r.seals()).toHaveLength(1);
  });

  it('yields the foreground run when keep-watching successfully parks sleep_until', async () => {
    const r = await keepWatching();
    expect((await r.step(sleep)).outcome).toBe('parked');
    expect(r.executed).toHaveBeenCalledTimes(4);
    expect(r.control.forceFinalResponseReason).toBeUndefined();
    const next = run(true);
    await next.sequence(read);
    expect(next.executed).toHaveBeenCalledTimes(1);
  });

  it('closes a pending foreground goal when a separate wake takes over', async () => {
    const goal = new GoalModeController({ goal: 'watch', verifyCommand: 'true', tokenBudget: 100000, maxTurns: 20 });
    const r = await keepWatching(read, goal);
    expect((await r.step(sleep)).outcome).toBe('parked');
    expect(goal.getStatus()).toBe('parked');
    expect(goal.getAbortReason()).toBeUndefined();
    expect(goal.isPending()).toBe(false);
    expect(goal.markAborted('late abort')).toBe(false);
    expect(goal.markMet()).toBe(false);
    expect(GoalModeController.fromRecoverySnapshot(goal.snapshot(15)).getStatus()).toBe('parked');
    expect(r.onEvent).toHaveBeenCalledTimes(2);
    expect(r.onEvent).toHaveBeenLastCalledWith({
      type: 'goal_iteration',
      data: expect.objectContaining({ goalStatus: 'parked', tokensUsed: 15, turn: 4, maxTurns: 20, tokenBudget: 100000 }),
    });
  });

  it('does not report a rejected wake as parked', async () => {
    const r = await keepWatching();
    await r.sequence({ name: 'sleep_until', arguments: { until: 'PT2M' }, output: 'Rejected', success: false });
    expect((await r.step(read)).outcome).toBe('retry');
    expect(r.executed).toHaveBeenCalledTimes(4);
  });

  it('two blocked looks force a plain last-state reply without another card', async () => {
    const r = await keepWatching();
    expect((await r.step(read)).outcome).toBe('retry');
    expect((await r.step(browser('screenshot'))).outcome).toBe('retry');
    expect(r.onEvent).toHaveBeenCalledTimes(1);
    expect(r.executed).toHaveBeenCalledTimes(3);
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
    expect(r.control.forceFinalResponsePrompt).toContain('last known state in one plain sentence');
    // A tool_use despite the forced final must reach MessageProcessor's seal.
    expect(await r.step(read)).toEqual({ outcome: 'proceed', toolAction: 'break' });
    expect(r.executed).toHaveBeenCalledTimes(3);
  });

  it('steering at handback allows an immediate look', async () => {
    const r = run(true);
    await r.sequence(read, read, read);
    const pending = r.step(read);
    expect(releaseDoomLoopHandbackForSteer('watch')).toBe(true);
    expect((await pending).outcome).toBe('retry');
    await r.sequence(read);
    expect(r.executed).toHaveBeenCalledTimes(4);
  });

  it('stop forces final without abort', async () => {
    const r = run(true);
    await r.sequence(read, read, read);
    const pending = r.step(read);
    expect(answerDoomLoopHandback('watch', 'stop')).toBe(true);
    expect((await pending).outcome).toBe('retry');
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it.each(['no UI', 'unattended'])('%s forces final without event', async mode => {
    const r = run(mode === 'unattended', mode === 'unattended');
    await r.sequence(read, read, read);
    expect((await r.step(read)).outcome).toBe('retry');
    expect(r.onEvent).not.toHaveBeenCalled();
    expect(r.control.forceFinalResponseReason).toBe('observation_stall');
  });
});
