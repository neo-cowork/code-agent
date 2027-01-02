// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AgentEventListener = (event: { type: string; data?: unknown; sessionId?: string }) => void;

let agentEventListener: AgentEventListener | null = null;
const invokeNative = vi.fn(async (_action: string, _payload?: unknown) => undefined);

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (_channel: string, listener: AgentEventListener) => {
      agentEventListener = listener;
      return () => {
        agentEventListener = null;
      };
    },
  },
}));

vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  invokeNativeCommandAction: (...args: [string, unknown?]) => invokeNative(...args),
}));

import { useAgentHalo } from '../../../src/renderer/hooks/useAgentHalo';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useTakeoverStopStore } from '../../../src/renderer/stores/takeoverStopStore';

function capability(status: 'native' | 'fallback' | 'unavailable') {
  return status === 'native'
    ? {
        enabled: true,
        status,
        provider: 'cua-driver',
        supportsSystemOverlay: true,
        reason: 'start_session_available',
        fallbackSurface: null,
        checkedAtMs: 100,
      }
    : {
        enabled: false,
        status,
        provider: 'renderer',
        supportsSystemOverlay: false,
        reason: 'native_cursor_not_confirmed',
        fallbackSurface: 'renderer',
        checkedAtMs: 101,
      };
}

function cuaToolResult(options: {
  sessionId?: string;
  status?: 'native' | 'fallback' | 'unavailable';
  toolName?: string;
  serverName?: string;
  capabilityOverride?: Record<string, unknown>;
  legacyPath?: 'agentPointerEvent' | 'browserComputerProof';
} = {}) {
  const nativeCursor = {
    ...capability(options.status ?? 'native'),
    ...options.capabilityOverride,
  };
  const pointer = {
    id: 'evt-1',
    surface: 'computer',
    tone: 'computer',
    phase: 'click',
    coordSpace: 'screen',
    point: { x: 10, y: 20, unit: 'px' },
    nativeCursor,
  };
  const metadata: Record<string, unknown> = {
    serverName: options.serverName ?? 'cua-driver',
    toolName: options.toolName ?? 'click',
  };
  if (options.legacyPath === 'agentPointerEvent') {
    metadata.agentPointerEvent = pointer;
  } else if (options.legacyPath === 'browserComputerProof') {
    metadata.browserComputerProof = { agentPointerEvent: pointer };
  } else {
    metadata.agentPointerNativeCursor = nativeCursor;
  }
  return {
    type: 'tool_call_end',
    sessionId: options.sessionId ?? 'session-owner',
    data: {
      toolCallId: `tool-${options.toolName ?? 'click'}`,
      success: true,
      metadata,
    },
  };
}

async function emit(event: ReturnType<typeof cuaToolResult> | { type: string; data?: unknown; sessionId?: string }) {
  await act(async () => {
    agentEventListener?.(event);
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

describe('useAgentHalo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeNative.mockReset();
    invokeNative.mockResolvedValue(undefined);
    agentEventListener = null;
    useAppStore.setState({ language: 'zh' });
    useTakeoverStopStore.setState({
      listening: false,
      releasedAt: 0,
      stoppedSessionId: null,
      announcedSessionId: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('claims from the production ToolResult native cursor payload', async () => {
    const view = renderHook(() => useAgentHalo());

    await emit(cuaToolResult());

    expect(invokeNative.mock.calls).toEqual([
      ['showAgentHalo'],
      ['setAgentHaloMode', { mode: 'active' }],
    ]);
    view.unmount();
  });

  it('requires every native claim field and ignores fallback before confirmation', async () => {
    const view = renderHook(() => useAgentHalo());

    await emit(cuaToolResult({ status: 'fallback' }));
    await emit(cuaToolResult({ capabilityOverride: { enabled: false } }));
    await emit(cuaToolResult({ capabilityOverride: { supportsSystemOverlay: false } }));
    await emit(cuaToolResult({ capabilityOverride: { provider: 'renderer' } }));
    expect(invokeNative).not.toHaveBeenCalled();

    await emit(cuaToolResult());
    expect(invokeNative.mock.calls.map(([action]) => action)).toEqual([
      'showAgentHalo',
      'setAgentHaloMode',
    ]);
    view.unmount();
  });

  it('lets fallback cua-driver activity from the owner refresh active and idle timing', async () => {
    const view = renderHook(() => useAgentHalo());
    await emit(cuaToolResult());
    invokeNative.mockClear();

    await advance(1_000);
    await emit(cuaToolResult({ status: 'fallback', toolName: 'click' }));
    expect(invokeNative).toHaveBeenCalledWith('setAgentHaloMode', { mode: 'active' });

    invokeNative.mockClear();
    await advance(2_199);
    expect(invokeNative).not.toHaveBeenCalled();
    await advance(1);
    expect(invokeNative).toHaveBeenCalledWith('setAgentHaloMode', { mode: 'idle' });
    view.unmount();
  });

  it('does not refresh confirmed ownership from an unavailable capability', async () => {
    const view = renderHook(() => useAgentHalo());
    await emit(cuaToolResult());
    invokeNative.mockClear();

    await emit(cuaToolResult({ status: 'unavailable' }));

    expect(invokeNative).not.toHaveBeenCalled();
    view.unmount();
  });

  it('does not let foreign sessions change mode, timer, or visibility', async () => {
    const view = renderHook(() => useAgentHalo());
    await emit(cuaToolResult());
    invokeNative.mockClear();

    await advance(1_000);
    await emit(cuaToolResult({ sessionId: 'session-foreign', status: 'fallback' }));
    await emit({ type: 'agent_complete', data: null, sessionId: 'session-foreign' });
    expect(invokeNative).not.toHaveBeenCalled();

    await advance(1_200);
    expect(invokeNative.mock.calls).toEqual([
      ['setAgentHaloMode', { mode: 'idle' }],
    ]);
    view.unmount();
  });

  it('retries a native claim after show rejects', async () => {
    const view = renderHook(() => useAgentHalo());
    invokeNative.mockRejectedValueOnce(new Error('web mode'));

    await emit(cuaToolResult());
    expect(invokeNative.mock.calls.map(([action]) => action)).toEqual(['showAgentHalo']);

    await emit(cuaToolResult());
    expect(invokeNative.mock.calls.map(([action]) => action)).toEqual([
      'showAgentHalo',
      'showAgentHalo',
      'setAgentHaloMode',
    ]);
    view.unmount();
  });

  it('finishes hidden when the owner terminates while show is pending', async () => {
    const view = renderHook(() => useAgentHalo());
    const pendingShow = deferred<undefined>();
    invokeNative.mockImplementationOnce(() => pendingShow.promise);

    await emit(cuaToolResult());
    expect(invokeNative).toHaveBeenCalledWith('showAgentHalo');

    await emit({ type: 'stream_end', data: null, sessionId: 'session-owner' });
    expect(invokeNative).toHaveBeenCalledWith('hideAgentHalo');

    pendingShow.resolve(undefined);
    await act(async () => {
      await pendingShow.promise;
      await Promise.resolve();
    });
    expect(invokeNative).not.toHaveBeenCalledWith('setAgentHaloMode', { mode: 'active' });
    expect(vi.getTimerCount()).toBe(0);
    view.unmount();
  });

  it('finishes hidden when unmounted while show is pending', async () => {
    const view = renderHook(() => useAgentHalo());
    const pendingShow = deferred<undefined>();
    invokeNative.mockImplementationOnce(() => pendingShow.promise);

    await emit(cuaToolResult());
    view.unmount();
    expect(invokeNative).toHaveBeenCalledWith('hideAgentHalo');

    pendingShow.resolve(undefined);
    await act(async () => {
      await pendingShow.promise;
      await Promise.resolve();
    });
    expect(invokeNative).not.toHaveBeenCalledWith('setAgentHaloMode', { mode: 'active' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hides immediately for owner end_session and cancels the idle timer', async () => {
    const view = renderHook(() => useAgentHalo());
    await emit(cuaToolResult());
    invokeNative.mockClear();

    await emit(cuaToolResult({ toolName: 'end_session' }));
    expect(invokeNative.mock.calls).toEqual([['hideAgentHalo']]);
    expect(vi.getTimerCount()).toBe(0);

    await advance(3_000);
    expect(invokeNative.mock.calls).toEqual([['hideAgentHalo']]);
    view.unmount();
  });

  it('keeps owner visibility for warnings and hides for terminal errors', async () => {
    const view = renderHook(() => useAgentHalo());
    await emit(cuaToolResult());
    invokeNative.mockClear();

    await emit({
      type: 'error',
      sessionId: 'session-owner',
      data: { message: 'retrying', level: 'warning' },
    });
    expect(invokeNative).not.toHaveBeenCalled();

    await emit({
      type: 'error',
      sessionId: 'session-owner',
      data: { message: 'run failed', code: 'RUN_FAILED' },
    });
    expect(invokeNative.mock.calls).toEqual([['hideAgentHalo']]);
    view.unmount();
  });

  it.each(['agentPointerEvent', 'browserComputerProof'] as const)(
    'keeps the legacy %s ToolResult metadata path compatible',
    async (legacyPath) => {
      const view = renderHook(() => useAgentHalo());

      await emit(cuaToolResult({ legacyPath }));

      expect(invokeNative.mock.calls.map(([action]) => action)).toEqual([
        'showAgentHalo',
        'setAgentHaloMode',
      ]);
      view.unmount();
    },
  );

  it('proactively shows foreground border and localized zh status pill on foreground tool_call_start', async () => {
    const view = renderHook(() => useAgentHalo());

    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-fg-1',
        name: 'mcp__cua-driver__click',
        arguments: {
          delivery_mode: 'foreground',
          x: 400,
          y: 300,
          window_bounds: { x: 100, y: 80, width: 900, height: 640 },
        },
        targetContext: { kind: 'app', label: 'Safari', iconHint: 'com.apple.Safari' },
      },
    });

    expect(invokeNative.mock.calls).toEqual([
      ['showAgentHalo'],
      [
        'setAgentHaloMode',
        {
          mode: 'foreground',
          appName: 'Safari',
          statusLabel: 'Agent Neo 正在操作 Safari · 双按 Esc 停止',
          targetRect: { x: 100, y: 80, width: 900, height: 640 },
        },
      ],
    ]);

    // While the foreground tool call is still in flight, the idle timer does not drop the border.
    invokeNative.mockClear();
    await advance(5_000);
    expect(invokeNative).not.toHaveBeenCalled();

    // Once the in-flight foreground tool call completes, idle timer drops cleanly to idle after 2200ms.
    await emit({
      type: 'tool_call_end',
      sessionId: 'session-owner',
      data: {
        toolCallId: 'tc-fg-1',
        success: true,
        metadata: { serverName: 'cua-driver', toolName: 'click' },
      },
    });
    await advance(2_199);
    expect(invokeNative).not.toHaveBeenCalled();
    await advance(1);
    expect(invokeNative).toHaveBeenCalledWith('setAgentHaloMode', { mode: 'idle' });
    view.unmount();
  });

  it('localizes the foreground status pill in English and falls back to generic desktop label without appName', async () => {
    useAppStore.setState({ language: 'en' });
    const view = renderHook(() => useAgentHalo());

    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-en-1',
        name: 'mcp__cua-driver__drag',
        arguments: { from_x: 10, from_y: 20, to_x: 100, to_y: 200 },
        guiTakeoverDisclosure: { appName: 'Keynote' },
      },
    });

    expect(invokeNative).toHaveBeenLastCalledWith('setAgentHaloMode', {
      mode: 'foreground',
      appName: 'Keynote',
      statusLabel: 'Agent Neo is controlling Keynote · Press Esc twice to stop',
    });

    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-en-2',
        name: 'mcp__cua-driver__click',
        arguments: { x: 50, y: 60 },
      },
    });

    expect(invokeNative).toHaveBeenLastCalledWith('setAgentHaloMode', {
      mode: 'foreground',
      statusLabel: 'Agent Neo is controlling your computer · Press Esc twice to stop',
    });
    view.unmount();
  });

  it('does not show foreground border for background or readonly cua-driver calls and demotes active owner to background', async () => {
    const view = renderHook(() => useAgentHalo());

    // Passive/readonly and background AX calls must not show the foreground border from hidden state.
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: { id: 'tc-ro', name: 'mcp__cua-driver__get_window_state', arguments: { pid: 10 } },
    });
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: { id: 'tc-bg-1', name: 'mcp__cua-driver__click', arguments: { pid: 10, element_index: 3 } },
    });
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-bg-2',
        name: 'mcp__cua-driver__type_text',
        arguments: { pid: 10, delivery_mode: 'background', text: 'hello' },
      },
    });
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: { id: 'tc-bg-3', name: 'mcp__cua-driver__launch_app', arguments: { name: 'Calculator' } },
    });
    expect(invokeNative).not.toHaveBeenCalled();

    // Activate foreground, settle it, then switch to a background call → demotes to background mode.
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-fg',
        name: 'mcp__cua-driver__activate_app',
        arguments: { pid: 10 },
        targetContext: { kind: 'app', label: 'Calculator' },
      },
    });
    await emit({
      type: 'tool_call_end',
      sessionId: 'session-owner',
      data: { toolCallId: 'tc-fg', success: true, metadata: { serverName: 'cua-driver', toolName: 'activate_app' } },
    });
    invokeNative.mockClear();

    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: { id: 'tc-bg-4', name: 'mcp__cua-driver__set_value', arguments: { pid: 10, element_index: 2, value: '42' } },
    });

    expect(invokeNative.mock.calls).toEqual([['setAgentHaloMode', { mode: 'background' }]]);
    // Background call completion (even with fallback capability) must not re-activate foreground mode.
    invokeNative.mockClear();
    await emit({
      type: 'tool_call_end',
      sessionId: 'session-owner',
      data: {
        toolCallId: 'tc-bg-4',
        success: true,
        metadata: {
          serverName: 'cua-driver',
          toolName: 'set_value',
          agentPointerNativeCursor: capability('fallback'),
        },
      },
    });
    expect(invokeNative).not.toHaveBeenCalled();
    // Background demotion cancels the foreground idle timer.
    await advance(3_000);
    expect(invokeNative).not.toHaveBeenCalled();
    view.unmount();
  });

  it('hides immediately on emergency takeover stop, cua_takeover end, and blocks foreign tool_call_start hijack', async () => {
    const view = renderHook(() => useAgentHalo());

    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-fg-owner',
        name: 'mcp__cua-driver__click',
        arguments: { delivery_mode: 'foreground', x: 100, y: 100 },
        targetContext: { kind: 'app', label: 'Finder' },
      },
    });
    invokeNative.mockClear();

    // Foreign session foreground start must not hijack ownership or status pill.
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-foreign',
      data: {
        id: 'tc-fg-foreign',
        name: 'mcp__cua-driver__click',
        arguments: { delivery_mode: 'foreground', x: 10, y: 10 },
        targetContext: { kind: 'app', label: 'Notes' },
      },
    });
    expect(invokeNative).not.toHaveBeenCalled();

    // Emergency stop for the owner hides immediately.
    await act(async () => {
      useTakeoverStopStore.getState().showStopped('session-owner');
      await Promise.resolve();
    });
    expect(invokeNative.mock.calls).toEqual([['hideAgentHalo']]);

    // Re-activate and verify cua_takeover phase='end' also hides cleanly.
    invokeNative.mockClear();
    await emit({
      type: 'tool_call_start',
      sessionId: 'session-owner',
      data: {
        id: 'tc-fg-owner-2',
        name: 'mcp__cua-driver__click',
        arguments: { delivery_mode: 'foreground', x: 20, y: 20 },
      },
    });
    invokeNative.mockClear();
    await emit({
      type: 'cua_takeover',
      sessionId: 'session-owner',
      data: { phase: 'end', takeoverId: 't-1', ownerSessionId: 'session-owner', pointerHeld: false, at: 100 },
    });
    expect(invokeNative.mock.calls).toEqual([['hideAgentHalo']]);
    view.unmount();
  });
});
