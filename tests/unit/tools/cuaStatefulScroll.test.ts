import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUA_SCROLL_CHECK } from '../../../src/shared/constants';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';
import {
  CuaStateAdapter,
  type CuaDriverCallContext,
  type CuaDriverCallResult,
  type CuaDriverPort,
} from '../../../src/host/mcp/cuaStateAdapter';
import { CuaStatefulComputerUseHandler } from '../../../src/host/plugins/builtin/computerUse/cuaStatefulComputerUse';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { SurfaceExecutionRuntime } from '../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import { resolveRunTerminalConclusion } from '../../../src/host/task/runTerminalConclusion';
import type { Message } from '../../../src/shared/contract';
import type { ComputerUseActionResultV1 } from '../../../src/shared/contract/desktop';

interface Screen {
  /** Offset of the second row, which sits away from the scrolled point. */
  rowY?: number;
  pixels?: string;
  label?: string;
  noScreenshot?: boolean;
  fails?: boolean;
  /** The driver answers only once the call is cancelled. */
  hangs?: boolean;
}

const TOP: Screen = { rowY: 60, pixels: 'top' };

/** Each observation shows the next screen; the last one stays. */
class ScrollDriver implements CuaDriverPort {
  readonly scrolls: Array<Record<string, unknown>> = [];
  readonly observations: Array<Record<string, unknown>> = [];

  constructor(private readonly screens: Screen[]) {}

  async call(toolName: string, args: Record<string, unknown>, context: CuaDriverCallContext): Promise<CuaDriverCallResult> {
    if (toolName === 'list_windows') {
      return {
        success: true,
        structured: {
          windows: [{ pid: 42, window_id: 7, app_name: 'Chromium', title: 'Checklist', is_on_screen: true, on_current_space: true }],
        },
      };
    }
    if (toolName === 'get_window_state') {
      const index = this.observations.push(args);
      const screen = this.screens[Math.min(index, this.screens.length) - 1] ?? TOP;
      if (screen.fails) return { success: false, error: 'window capture failed' };
      if (screen.hangs) {
        await new Promise<void>((resolve) => context.abortSignal?.addEventListener('abort', () => resolve(), { once: true }));
        return { success: false, error: 'cancelled' };
      }
      const elements = [
        { element_index: 1, element_token: `t${index}-1`, role: 'AXWebArea', label: 'Checklist', frame: { x: 0, y: 0, w: 200, h: 100 } },
        { element_index: 2, element_token: `t${index}-2`, role: 'AXStaticText', label: screen.label ?? 'Item 9', frame: { x: 0, y: screen.rowY ?? 60, w: 80, h: 20 } },
      ];
      return {
        success: true,
        structured: {
          snapshot_id: `snapshot-${index}`,
          screenshot_width: 200,
          screenshot_height: 100,
          elements: elements
            .filter((element) => typeof args.query !== 'string' || element.label.includes(args.query))
            .slice(0, typeof args.max_elements === 'number' ? args.max_elements : undefined),
        },
        ...(screen.noScreenshot
          ? {}
          : { screenshot: { data: Buffer.from(screen.pixels ?? 'top').toString('base64'), mimeType: 'image/png' } }),
      };
    }
    if (toolName === 'scroll') this.scrolls.push(args);
    return { success: true, output: 'ok' };
  }

  getGeneration(): string {
    return 'cua-driver:1';
  }
}

const permit: CanUseToolFn = async () => ({ allow: true });

function context(toolCallId: string): ToolContext {
  return {
    runId: 'run-1',
    sessionId: 'conversation-1',
    workspace: process.cwd(),
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    agentId: 'agent-a',
    currentToolCallId: toolCallId,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    emit() {},
  };
}

async function act(
  screens: Screen[],
  mutation: Record<string, unknown> = {},
  options: { point?: boolean; observe?: Record<string, unknown>; expect?: Record<string, unknown> } = {},
) {
  const registry = new RunRegistry();
  registry.start({ runId: 'run-1', sessionId: 'conversation-1', workspace: process.cwd() });
  const driver = new ScrollDriver(screens);
  const handler = new CuaStatefulComputerUseHandler(
    new CuaStateAdapter(driver),
    new SurfaceExecutionRuntime({ runRegistry: registry }),
  );
  const observed = await handler.execute({
    operation: 'observe', targetApp: 'Chromium', target: { pid: 42, windowId: 7 }, ...options.observe,
  }, context('observe'), permit);
  if (!observed.ok) throw new Error(observed.error);
  const state = JSON.parse(observed.output).state as { stateId: string; screenshotId?: string };
  const tool = await handler.execute({
    operation: 'act',
    targetApp: 'Chromium',
    stateId: state.stateId,
    mutation: {
      kind: 'scroll',
      direction: 'down',
      ...(options.point ? { point: { x: 180, y: 10, screenshotId: state.screenshotId } } : { elementRef: 'e1' }),
      ...mutation,
    },
    ...(options.expect ? { expect: options.expect } : {}),
  }, context('act'), permit);
  const result = JSON.parse(tool.ok ? tool.output : tool.error).result as ComputerUseActionResultV1;
  return { driver, tool, result };
}

/** How a run ends when the model answers right after this scroll. */
function runEndingAfter(tool: Awaited<ReturnType<typeof act>>['tool']) {
  const message = (role: Message['role'], fields: Partial<Message>): Message => ({
    id: `${role}-${fields.content ?? 'call'}`, role, content: '', timestamp: 1, ...fields,
  });
  return resolveRunTerminalConclusion([
    message('user', { content: 'Who owns item 40?' }),
    message('assistant', {
      toolCalls: [{ id: 'act', name: 'computer_use', arguments: { operation: 'act', mutation: { kind: 'scroll' } } }],
    }),
    message('tool', {
      toolResults: [{ toolCallId: 'act', success: tool.ok, ...(tool.ok ? {} : { error: tool.error }), metadata: tool.meta }],
    }),
    message('assistant', { content: 'That is everything on the page.' }),
  ]);
}

afterEach(() => vi.restoreAllMocks());

describe('computer_use scroll through the production handler', () => {
  it('fails and says so when nothing in the window changed', async () => {
    const { tool, result, driver } = await act([TOP]);

    expect(tool).toMatchObject({ ok: false, code: 'CUA_ACTION_FAILED' });
    expect(result).toMatchObject({
      delivery: 'confirmed',
      overall: 'failed',
      error: { kind: 'scroll_unchanged', message: expect.stringContaining('did not scroll') },
    });
    expect(result.error?.message).toContain('Do not repeat the same scroll or report it as done');
    expect(result.successorState?.stateId).toEqual(expect.any(String));
    expect(driver.scrolls).toHaveLength(1);
    // One look before, one after, then re-checks bounded to about a second.
    expect(driver.observations.length).toBeGreaterThan(2);
    expect(driver.observations.length).toBeLessThanOrEqual(5);
  });

  it('fails even when a condition that was already true still holds', async () => {
    const { result } = await act([TOP], {}, { expect: { kind: 'element_exists', elementRef: 'e1' } });
    expect(result.overall).toBe('failed');
    expect(result.error?.message).toContain('did not scroll');
  });

  it('keeps an unmet expectation a failed check when nothing moved, so the run is not reported as completed', async () => {
    const { tool, result } = await act([TOP], {}, { expect: { kind: 'text_present', text: 'Item 40' } });
    expect(runEndingAfter(tool)).toMatchObject({ status: 'error', code: 'computer_use_failed' });
    expect(result).toMatchObject({
      delivery: 'confirmed', verification: 'unsatisfied', overall: 'failed', error: { kind: 'verification_failed' },
    });
    expect(result.error?.message).toContain('did not scroll');
    expect(result.error?.message).toContain('did not satisfy the expectation');
  });

  it.each([
    ['without an expectation', undefined],
    ['with an expectation that holds', { kind: 'text_present', text: 'Item 9' }],
  ])('does not void the answer after an unmoved scroll %s', async (_case, expectation) => {
    const { tool, result } = await act([TOP], {}, { expect: expectation });
    expect(result.error?.kind).toBe('scroll_unchanged');
    expect(result.error?.message).not.toContain('expectation');
    expect(runEndingAfter(tool)).toEqual({ status: 'completed' });
  });

  it('scrolls even when the expected text is already listed off screen, and does not call that success', async () => {
    const { tool, result, driver } = await act(
      [TOP, { rowY: 20, pixels: 'moved' }],
      {},
      { expect: { kind: 'text_present', text: 'Item 9' } },
    );
    expect(driver.scrolls).toHaveLength(1);
    expect(tool.ok).toBe(true);
    expect(result).toMatchObject({ delivery: 'confirmed', verification: 'preexisting', overall: 'delivered_unverified' });
  });

  it('keeps a scroll that moved without the expected text apart from one that moved nothing', async () => {
    const { result } = await act(
      [TOP, { rowY: 20, pixels: 'moved' }],
      {},
      { expect: { kind: 'text_present', text: 'Item 40' } },
    );
    expect(result).toMatchObject({ verification: 'unsatisfied', overall: 'failed', error: { kind: 'verification_failed' } });
  });

  it('reports success when the scroll brings in text that was not listed before', async () => {
    const { result } = await act(
      [TOP, { rowY: 20, pixels: 'moved', label: 'Item 40' }],
      {},
      { expect: { kind: 'text_present', text: 'Item 40' } },
    );
    expect(result).toMatchObject({ verification: 'satisfied', overall: 'succeeded' });
  });

  it.each([
    ['its elements moved', { rowY: 20, pixels: 'top' }],
    ['its pixels changed', { rowY: 60, pixels: 'moved' }],
  ])('does not report a blank target area as unscrolled when elsewhere %s', async (_case, after) => {
    // A point target is observed once more right before delivery.
    const { tool, result } = await act([TOP, TOP, after], {}, { point: true });
    expect(tool.ok).toBe(true);
    expect(result).toMatchObject({ delivery: 'confirmed', verification: 'not_requested', overall: 'delivered_unverified' });
    expect(result.error).toBeUndefined();
    expect(result.note).toBeUndefined();
  });

  it('waits for a scroll that finishes after the driver returns', async () => {
    const { result, driver } = await act([TOP, TOP, { rowY: 20, pixels: 'moved' }]);
    expect(result.overall).toBe('delivered_unverified');
    expect(result.error).toBeUndefined();
    expect(driver.observations).toHaveLength(3);
    expect(result.successorState?.elements[1]?.frame?.y).toBe(20);
  });

  it.each([
    ['the first look after the scroll fails', [TOP, { fails: true }]],
    ['a later look fails', [TOP, TOP, { fails: true }]],
    ['no screenshot is available', [{ ...TOP, noScreenshot: true }]],
  ])('says it could not check when %s', async (_case, screens) => {
    const { tool, result } = await act(screens);
    expect(tool.ok).toBe(true);
    expect(result.overall).toBe('delivered_unverified');
    expect(result.note).toContain('Could not check whether the view scrolled');
  });

  it('cuts off a look that hangs instead of holding the action', async () => {
    const limits: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('too slow', 'TimeoutError')), 10);
      return controller.signal;
    });
    const { tool, result } = await act([TOP, TOP, { hangs: true }]);
    expect(limits).toEqual([CUA_SCROLL_CHECK.LOOK_TIMEOUT_MS]);
    expect(tool.ok).toBe(true);
    expect(result.note).toContain('Could not check whether the view scrolled');
  });

  it.each([{ maxElements: 1 }, { query: 'Checklist' }])('does not mistake an element list limited by %o for movement', async (observe) => {
    const { result } = await act([TOP], {}, { observe });
    expect(result.overall).toBe('failed');
    expect(result.error?.message).toContain('did not scroll');
  });

  it('sends bounded notches and tells the model what was applied', async () => {
    const { result, driver } = await act([TOP, { rowY: 20, pixels: 'moved' }], { amount: 600 });
    expect(driver.scrolls[0]?.amount).toBe(5);
    expect(result.note).toContain('600 was read as pixels and sent as 5 wheel notches');
  });

  it.each([0, -5])('refuses amount %s before the driver is called', async (amount) => {
    const { result, driver } = await act([TOP], { amount });
    expect(result).toMatchObject({ delivery: 'not_attempted', overall: 'failed', error: { kind: 'invalid_request' } });
    expect(driver.scrolls).toEqual([]);
  });

  it('leaves other actions on an unchanged window as delivered but unverified', async () => {
    const { result, driver } = await act([TOP], { kind: 'click', direction: undefined });
    expect(result.overall).toBe('delivered_unverified');
    expect(driver.observations).toHaveLength(2);
  });
});
