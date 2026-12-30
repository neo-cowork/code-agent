import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');

const resolverState = vi.hoisted(() => ({
  getDefinition: vi.fn(),
  execute: vi.fn(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: resolverState.getDefinition,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type { CuaStateAdapter, CuaDriverCallContext, CuaDriverCallResult, CuaDriverPort } from '../../../src/host/mcp/cuaStateAdapter';
import * as stateful from '../../../src/host/plugins/builtin/computerUse/cuaStatefulComputerUse';
import * as nativeBridge from '../../../src/host/plugins/builtin/computerUse/screenAnnotationBridge';
import * as stateConfig from '../../../src/host/mcp/cuaStateConfig';
import { CuaMcpDriverPort } from '../../../src/host/mcp/cuaMcpDriverPort';
import { activate } from '../../../src/host/plugins/builtin/computerUse';
import type { screenAnnotationModule } from '../../../src/host/plugins/builtin/computerUse/screenAnnotation';
import { SCREEN_ANNOTATION_ACK_MS } from '../../../src/shared/constants';
import { createScreenAnnotationBridge, type ScreenAnnotationRequest } from '../../../src/host/plugins/builtin/computerUse/screenAnnotationBridge';
import type { ToolContext, ToolResult } from '../../../src/host/protocol/tools';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { ToolExecutionResult } from '../../../src/host/tools/types';

const INPUT_TOOLS = [
  'click', 'double_click', 'right_click', 'set_value', 'type_text',
  'press_key', 'hotkey', 'scroll', 'drag', 'get_window_state',
];

const observeContext: CuaDriverCallContext = {
  sessionId: 'session-1',
  surfaceSessionId: 'surface-1',
  runId: 'run-1',
  agentId: 'main',
  toolCallId: 'observe-1',
};

class RecordingBridge {
  payloads: ScreenAnnotationRequest[] = [];
  shown = true;
  async show(request: ScreenAnnotationRequest, _ctx: ToolContext): Promise<{ shown: boolean }> {
    this.payloads.push(request);
    return { shown: this.shown };
  }
}

class FakeDriver implements CuaDriverPort {
  generation = 'cua-driver:1';
  appName = 'Preview';
  onScreen = true;
  bounds = { x: 1, y: 2, width: 300, height: 200 };
  calls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
  observations: CuaDriverCallResult[] = [];

  async call(toolName: string, args: Record<string, unknown>): Promise<CuaDriverCallResult> {
    this.calls.push({ toolName, args });
    if (toolName === 'list_windows') {
      return {
        success: true,
        structured: {
          windows: [{
            pid: 42,
            window_id: 7,
            app_name: this.appName,
            title: 'Photo',
            bounds: this.bounds,
            is_on_screen: this.onScreen,
            on_current_space: true,
          }],
        },
      };
    }
    if (toolName === 'get_window_state') {
      const next = this.observations.shift();
      if (!next) throw new Error('missing fake observation');
      return next;
    }
    return { success: true, output: 'ok' };
  }

  getGeneration(): string | undefined {
    return this.generation;
  }
}

function snapshot(id: string, elements: Array<Record<string, unknown>>): CuaDriverCallResult {
  return {
    success: true,
    structured: {
      pid: 42,
      window_id: 7,
      snapshot_id: id,
      screenshot_width: 200,
      screenshot_height: 100,
      elements,
    },
    screenshot: { data: Buffer.from(`png-${id}`).toString('base64'), mimeType: 'image/png' },
  };
}

function control(index: number, x: number, frame = true): Record<string, unknown> {
  return {
    element_index: index,
    element_token: `token:${index}`,
    role: 'AXButton',
    label: 'Selection',
    ...(frame ? { frame: { x, y: 40, w: 88, h: 28 } } : {}),
  };
}

describe('point_on_screen through ToolExecutor', () => {
  let driver: FakeDriver;
  let adapter: CuaStateAdapter;
  let bridge: RecordingBridge;
  let dispatched: string[];
  let executor: ToolExecutor;

  beforeEach(async () => {
    resetPermissionModeManager();
    driver = new FakeDriver();
    bridge = new RecordingBridge();
    dispatched = [];
    vi.spyOn(stateConfig, 'isCuaStateV2Enabled').mockReturnValue(true);
    vi.spyOn(CuaMcpDriverPort.prototype, 'call').mockImplementation(driver.call.bind(driver));
    vi.spyOn(CuaMcpDriverPort.prototype, 'getGeneration').mockImplementation(() => driver.generation);
    vi.spyOn(nativeBridge, 'createScreenAnnotationBridge').mockReturnValueOnce(bridge);
    const computer = vi.spyOn(stateful, 'cuaStatefulComputerUseModuleFor');
    const registerToolModule = vi.fn();
    await activate({ registerToolModule, log: vi.fn() } as unknown as Parameters<typeof activate>[0]);
    const shared = computer.mock.calls[0]?.[1];
    if (!shared) throw new Error('Missing observation adapter');
    adapter = shared;
    const registration = registerToolModule.mock.calls.find(([entry]) => entry.schema.name === 'point_on_screen');
    if (!registration) throw new Error('Missing teaching tool');
    expect(registration[1]).toEqual({ prefixWithPluginId: false });
    const tool = registration[0] as ReturnType<typeof screenAnnotationModule>;
    resolverState.getDefinition.mockReset();
    resolverState.execute.mockReset();
    resolverState.getDefinition.mockImplementation((name: string) => (
      name === tool.schema.name ? tool.schema : undefined
    ));
    resolverState.execute.mockImplementation(async (
      name: string,
      args: Record<string, unknown>,
      ctx: { sessionId?: string; runId?: string; agentId?: string; currentToolCallId?: string },
    ): Promise<ToolExecutionResult> => {
      dispatched.push(name);
      const handler = await tool.createHandler();
      const result: ToolResult<string> = await handler.execute(args, {
        sessionId: ctx.sessionId ?? '',
        runId: ctx.runId,
        agentId: ctx.agentId,
        currentToolCallId: ctx.currentToolCallId,
        workingDir: '/tmp/workbench',
        abortSignal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        emit() {},
      } as ToolContext, async () => ({ allow: true }));
      if (result.ok) {
        return { success: true, output: result.output, result: result.output };
      }
      return {
        success: false,
        error: result.error,
        metadata: result.code ? { code: result.code } : undefined,
      };
    });
    executor = new ToolExecutor({
      requestPermission: vi.fn(async () => true),
      workingDirectory: '/tmp/workbench',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
  });

  async function observe() {
    driver.observations.push(snapshot('snap-a', [
      { role: 'AXGroup' },
      control(3, 120),
      control(9, 10, false),
    ]));
    const result = await adapter.execute({
      operation: 'observe',
      target: { pid: 42, windowId: 7 },
    }, observeContext);
    if (result.response.operation !== 'observe') throw new Error('expected observe');
    return result.response.state;
  }

  async function point(stateId: string, elementIndex: number, instruction: string, sessionId = 'session-1') {
    const before = driver.calls.length;
    const result = await executor.execute('point_on_screen', {
      stateId, elementIndex, instruction,
    }, { sessionId });
    return { result, calls: driver.calls.slice(before).map((call) => call.toolName) };
  }

  it('marks the matching AX frame and does not click or read a new snapshot', async () => {
    const state = await observe();
    expect(state.elements.find((element) => element.elementIndex === 3)?.frame).toEqual({
      x: 120, y: 40, width: 88, height: 28,
    });
    const marked = await point(state.stateId, 3, '  Click   here\tto select a rectangle  ');
    expect(marked.result).toMatchObject({
      success: true,
      output: 'A mark is on that control for 5 seconds. The user can press Esc to clear it. Neo did not click.',
    });
    expect(bridge.payloads).toEqual([{
      x: 120, y: 40, width: 88, height: 28,
      caption: 'Click here to select a rectangle',
      durationMs: 5000,
    }]);
    expect(dispatched).toEqual(['point_on_screen']);
    expect(marked.calls).toEqual(['list_windows']);
    expect(marked.calls.some((name) => INPUT_TOOLS.includes(name))).toBe(false);

    driver.observations.push(snapshot('snap-b', [control(3, 400)]));
    const second = await adapter.execute({
      operation: 'observe',
      target: { pid: 42, windowId: 7 },
    }, observeContext);
    if (second.response.operation !== 'observe') throw new Error('expected observe');
    const joined = await point(second.response.state.stateId, 3, 'Click here to select a rectangle');
    expect(bridge.payloads[1]).toMatchObject({ x: 400, y: 40, width: 88, height: 28 });
    expect(joined.calls.filter((name) => INPUT_TOOLS.includes(name))).toEqual([]);
    const stale = await point(state.stateId, 3, 'Click here to select a rectangle');
    expect(stale.result).toMatchObject({
      success: false,
      error: 'The screen changed. Look at the window again before pointing.',
    });
    expect(stale.calls).toEqual([]);
    expect(readFileSync('src/host/plugins/builtin/computerUse/index.ts', 'utf8')).toContain(
      'screenAnnotationModule(desktopObservation)',
    );
  });

  it.each([{ x: -60 }, { y: 12 }, { width: 360 }, { height: 250 }])(
    'requires a fresh observation after window bounds change by %o',
    async (change) => {
      const state = await observe();
      Object.assign(driver.bounds, change);
      const moved = await point(state.stateId, 3, 'Click here');
      expect(moved.result.success).toBe(false);
      expect(moved.result.error).toBe('The screen changed. Look at the window again before pointing.');
      expect((await point(state.stateId, 3, 'Try again')).calls).toEqual([]);
      expect(moved.calls).toEqual(['list_windows']);
      expect(bridge.payloads).toEqual([]);

      const fresh = await observe();
      expect(fresh.root.bounds).toEqual(driver.bounds);
      const marked = await point(fresh.stateId, 3, 'Click here');
      expect(marked.result.success).toBe(true);
      expect(marked.calls).toEqual(['list_windows']);
      expect(bridge.payloads).toHaveLength(1);
    },
  );

  it('allows only one mark per observation even when two requests race', async () => {
    const { stateId } = await observe();
    const attempts = await Promise.all([point(stateId, 3, 'Click here'), point(stateId, 3, 'Click here')]);
    expect(attempts.filter(({ result }) => result.success)).toHaveLength(1);
    const again = await point(stateId, 3, 'Click again');
    expect(again.result).toMatchObject({
      success: false,
      error: 'The screen changed. Look at the window again before pointing.',
    });
    expect(again.calls).toEqual([]);
    expect(bridge.payloads).toHaveLength(1);
  });

  it('does not mark from an older run after the same session looks again', async () => {
    const first = await observe();
    driver.observations.push(snapshot('snap-run2', [control(3, 400)]));
    const second = await adapter.execute({
      operation: 'observe',
      target: { pid: 42, windowId: 7 },
    }, { ...observeContext, runId: 'run-2', toolCallId: 'observe-2' });
    if (second.response.operation !== 'observe') throw new Error('expected observe');
    const stale = await point(first.stateId, 3, 'Click here');
    expect(stale.result).toMatchObject({
      success: false,
      error: 'The screen changed. Look at the window again before pointing.',
    });
    expect(stale.calls).toEqual([]);
    const marked = await point(second.response.state.stateId, 3, 'Click here');
    expect(marked.result.success).toBe(true);
    expect(bridge.payloads.at(-1)).toMatchObject({ x: 400, y: 40, width: 88, height: 28 });
    expect(marked.calls).toEqual(['list_windows']);
  });

  it('reports no mark when a web-only broadcast receives no native acknowledgement', async () => {
    const state = await observe();
    const real = createScreenAnnotationBridge();
    const show = vi.spyOn(bridge, 'show').mockImplementationOnce(real.show);
    vi.useFakeTimers();
    try {
      const pending = point(state.stateId, 3, 'Click here');
      await vi.advanceTimersByTimeAsync(SCREEN_ANNOTATION_ACK_MS);
      const { result, calls } = await pending;
      expect(show).toHaveBeenCalledOnce();
      expect(result).toMatchObject({
        success: false,
        error: 'The mark was not shown.',
        metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' },
      });
      expect(calls).toEqual(['list_windows']);
    } finally {
      vi.useRealTimers();
      show.mockRestore();
    }
  });

  it('refuses a missing frame, a stale generation, the wrong window, and a mark the shell did not draw', async () => {
    const state = await observe();
    const missing = await point(state.stateId, 2, 'Click here');
    expect(missing.result.error).toBe('That control is not in the current view. Look again, then point at a listed control.');
    const noFrame = await point(state.stateId, 9, 'Click here');
    expect(noFrame.result.error).toBe('That control has no place on screen, so nothing was marked.');
    const otherSession = await point(state.stateId, 3, 'Click here', 'session-2');
    expect(otherSession.result.error).toBe('That control is not in the current view. Look again, then point at a listed control.');

    driver.appName = 'Notes';
    const wrongApp = await point(state.stateId, 3, 'Click here');
    expect(wrongApp.result.error).toBe('That window is not the one on screen. Look again before pointing.');
    driver.appName = 'Preview';
    driver.onScreen = false;
    const hidden = await point(state.stateId, 3, 'Click here');
    expect(hidden.result.error).toBe('That window is not the one on screen. Look again before pointing.');
    driver.onScreen = true;

    driver.generation = 'cua-driver:2';
    const stale = await point(state.stateId, 3, 'Click here');
    expect(stale.result.error).toBe('The screen changed. Look at the window again before pointing.');
    expect(stale.calls).toEqual([]);
    driver.generation = 'cua-driver:1';
    const fresh = await observe();

    bridge.shown = false;
    const notShown = await point(fresh.stateId, 3, 'Click here');
    expect(notShown.result).toMatchObject({
      success: false,
      error: 'The mark was not shown.',
      metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' },
    });
    expect(notShown.calls).toEqual(['list_windows']);
    expect(dispatched.every((name) => name === 'point_on_screen')).toBe(true);
    expect(driver.calls.some((call) => INPUT_TOOLS.includes(call.toolName) && call.toolName !== 'get_window_state')).toBe(false);
  });

  it('passes an 80-code-point instruction unchanged and shortens 81/84/85-char English instructions', async () => {
    const exact80 = 'a'.repeat(80);
    expect([...exact80].length).toBe(80);
    const state80 = await observe();
    const res80 = await point(state80.stateId, 3, exact80);
    expect(res80.result.success).toBe(true);
    expect(bridge.payloads.at(-1)).toMatchObject({ x: 120, y: 40, width: 88, height: 28, caption: exact80 });

    const cases = [
      'Click the "Continue after login" button in the "Notes Sign In" window to sign in.',
      'Click the "Sign in" button in the Notes "Notes Sign In" window to sign in to iCloud.',
      'Click the "Continue after login" button at the bottom of the Notes window to sign in.',
    ];
    expect(cases.map((text) => [...text].length)).toEqual([81, 84, 85]);
    for (const instruction of cases) {
      const before = bridge.payloads.length;
      const state = await observe();
      const res = await point(state.stateId, 3, instruction);
      expect(res.result.success).toBe(true);
      expect(bridge.payloads).toHaveLength(before + 1);
      const emitted = bridge.payloads.at(-1)!;
      expect(emitted).toMatchObject({ x: 120, y: 40, width: 88, height: 28 });
      expect([...emitted.caption].length).toBeLessThanOrEqual(80);
      expect(emitted.caption.endsWith('…')).toBe(true);
      expect(emitted.caption.startsWith('Click the "')).toBe(true);
    }
  });

  it('shortens long Chinese and emoji instructions without splitting surrogate pairs', async () => {
    const longZh = '请点击备忘录登录窗口左上方的登录按钮完成账号验证并继续使用云同步功能不要跳过此步骤请仔细确认当前窗口标题以及界面上的按钮位置后再进行操作完成全部登录流程测试文本附加说明内容';
    expect([...longZh].length).toBeGreaterThan(80);
    const zhState = await observe();
    const zhRes = await point(zhState.stateId, 3, longZh);
    expect(zhRes.result.success).toBe(true);
    const zhCaption = bridge.payloads.at(-1)!.caption;
    expect([...zhCaption].length).toBe(80);
    expect(zhCaption.endsWith('…')).toBe(true);

    const longEmoji = '👉'.repeat(85);
    expect([...longEmoji].length).toBe(85);
    const emojiState = await observe();
    const emojiRes = await point(emojiState.stateId, 3, longEmoji);
    expect(emojiRes.result.success).toBe(true);
    const emojiCaption = bridge.payloads.at(-1)!.caption;
    expect([...emojiCaption].length).toBe(80);
    expect(emojiCaption).toBe(`${'👉'.repeat(79)}…`);
    // Ensure no unpaired UTF-16 surrogates remain.
    expect(emojiCaption.isWellFormed()).toBe(true);
  });

  it('still rejects empty, whitespace-only, and non-string instructions with INVALID_ARGS and no bridge call', async () => {
    const state = await observe();
    for (const bad of ['', '   \t\n  ']) {
      const res = await executor.execute('point_on_screen', {
        stateId: state.stateId,
        elementIndex: 3,
        instruction: bad,
      }, { sessionId: 'session-1' });
      expect(res).toMatchObject({ success: false, metadata: { code: 'INVALID_ARGS' } });
    }
    for (const bad of [123, null, undefined]) {
      const direct = await resolverState.execute('point_on_screen', {
        stateId: state.stateId,
        elementIndex: 3,
        instruction: bad,
      }, { sessionId: 'session-1' });
      expect(direct).toMatchObject({ success: false, metadata: { code: 'INVALID_ARGS' } });
      const res = await executor.execute('point_on_screen', {
        stateId: state.stateId,
        elementIndex: 3,
        instruction: bad,
      }, { sessionId: 'session-1' });
      expect(res.success).toBe(false);
    }
    expect(bridge.payloads).toEqual([]);
  });

  it('still refuses an over-long instruction on a stale look, wrong window, or missing control without calling bridge', async () => {
    const overlong = 'Click the "Sign in" button in the Notes "Notes Sign In" window to sign in to iCloud.';
    expect([...overlong].length).toBe(84);

    const state = await observe();
    const missing = await point(state.stateId, 2, overlong);
    expect(missing.result.error).toBe('That control is not in the current view. Look again, then point at a listed control.');

    driver.appName = 'Notes';
    const wrongWindow = await point(state.stateId, 3, overlong);
    expect(wrongWindow.result.error).toBe('That window is not the one on screen. Look again before pointing.');
    driver.appName = 'Preview';

    driver.generation = 'cua-driver:2';
    const stale = await point(state.stateId, 3, overlong);
    expect(stale.result.error).toBe('The screen changed. Look at the window again before pointing.');
    expect(bridge.payloads).toEqual([]);
  });
});
