// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserAgentWindow } from '../../../src/renderer/components/workbench/BrowserAgentWindow';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { selectActiveBrowserSurfaceSessionV1, useSurfaceExecutionStore } from '../../../src/renderer/stores/surfaceExecutionStore';
import type { SurfaceConversationSnapshotV1 } from '../../../src/shared/contract/surfaceExecution';
import type { useWorkbenchBrowserSession } from '../../../src/renderer/hooks/useWorkbenchBrowserSession';
import type { LiveAgentPointerState } from '../../../src/renderer/hooks/useLiveAgentPointer';
import type { SurfaceLiveFrameStreamState } from '../../../src/renderer/hooks/useSurfaceLiveFrames';

type BrowserSessionState = ReturnType<typeof useWorkbenchBrowserSession>;

const openHttpLinkInRailAsync = vi.fn(async (_input: unknown) => ({
  conversationId: 'session-a',
  runId: 'run-a',
  surfaceSessionId: 'surface-user',
  snapshot: { version: 1 as const, conversationId: 'session-a', sessions: [], updatedAt: 1 },
}));
const closeUserBrowserLinkRun = vi.fn(async (..._args: unknown[]) => undefined);
const controlUserBrowserHistory = vi.fn(async (..._args: unknown[]) => null);
const dispatchUserBrowserInput = vi.fn(async (_input: unknown) => null);
let latestSnapshot: SurfaceConversationSnapshotV1;
const controlSession = vi.fn(async (_input: unknown) => ({ snapshot: latestSnapshot }));

vi.mock('../../../src/renderer/services/surfaceExecutionClient', async (original) => ({
  ...await original<Record<string, unknown>>(),
  controlSurfaceExecutionSession: (input: unknown) => controlSession(input),
}));

const setUserBrowserViewport = vi.fn(async (_input: unknown) => null);

let browserSessionState: BrowserSessionState;
let pointerState: LiveAgentPointerState;
let liveFrameState: SurfaceLiveFrameStreamState;

vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: () => browserSessionState,
}));
vi.mock('../../../src/renderer/hooks/useLiveAgentPointer', () => ({
  useLiveAgentPointer: () => pointerState,
}));
vi.mock('../../../src/renderer/hooks/useSurfaceLiveFrames', () => ({
  useSurfaceLiveFrames: () => liveFrameState,
}));
vi.mock('../../../src/renderer/services/userBrowserLink', () => ({
  openHttpLinkInRailAsync: (input: unknown) => openHttpLinkInRailAsync(input),
  closeUserBrowserLinkRun: (...args: unknown[]) => closeUserBrowserLinkRun(...args),
  controlUserBrowserHistory: (...args: unknown[]) => controlUserBrowserHistory(...args),
  dispatchUserBrowserInput: (input: unknown) => dispatchUserBrowserInput(input),
  setUserBrowserViewport: (input: unknown) => setUserBrowserViewport(input),
}));

function buildBrowserSessionState(overrides: Partial<BrowserSessionState> = {}): BrowserSessionState {
  return {
    mode: 'managed',
    managedSession: {
      running: true,
      tabCount: 1,
      activeTab: {
        id: 'tab-1',
        url: 'https://www.baidu.com/',
        title: '百度一下',
        canGoBack: true,
        canGoForward: false,
      },
      viewport: { width: 1280, height: 720 },
    },
    computerSurface: null,
    preview: null,
    readinessItems: [],
    blocked: false,
    repairActions: [],
    busyActionKind: null,
    actionError: null,
    ownedByCurrentSession: true,
    browserSurfaceSessionId: 'surface-user',
    browserSurfaceTitle: '百度一下',
    browserSurfaceOrigin: 'https://www.baidu.com',
    refresh: async () => undefined,
    probePermissions: async () => undefined,
    runRepairAction: async () => undefined,
    ...overrides,
  } as BrowserSessionState;
}

/** 种一条活跃 agent browser surface（与地址栏抢占测试同源）。 */
function seedActiveAgentSession(agentId: string, state: 'running' | 'waiting_human' = 'running', withLink = false): void {
  const snapshot: SurfaceConversationSnapshotV1 = {
    version: 1,
    conversationId: 'session-a',
    sessions: [{
      version: 1,
      session: {
        version: 1,
        sessionId: 'surface-agent',
        conversationId: 'session-a',
        runId: 'run-agent',
        agentId,
        surface: 'browser',
        provider: 'managed',
        capabilities: {
          version: 1,
          surface: 'browser',
          provider: 'managed',
          protocolVersion: '2',
          operations: ['observe'],
          observationKinds: ['screenshot'],
          supports: {
            cancel: true,
            pause: false,
            takeover: true,
            cleanup: true,
            successorObservation: false,
          },
        },
        state,
        activeTarget: {
          kind: 'browser',
          browserInstanceId: 'browser-1',
          windowRef: 'win-1',
          tabRef: 'tab-1',
          documentRevision: 'rev-1',
          origin: 'https://www.baidu.com',
          title: '百度一下',
        },
        startedAt: 1_000,
        heartbeatAt: 2_000,
      },
      grant: { state: 'none', capabilities: [], actionClasses: [], dataScopes: [] },
      events: [],
      evidence: [],
      outputs: [],
      availableControls: state === 'running' ? ['takeover'] : ['resume'],
      source: 'live',
      writable: true,
      updatedAt: 2_000,
    }],
    updatedAt: 2_000,
  };
  if (withLink) {
    const agent = snapshot.sessions[0]!;
    snapshot.sessions.push({
      ...agent,
      session: {
        ...agent.session, agentId: 'user-browser-link', sessionId: 'surface-user',
        runId: 'run-user', state: 'running', heartbeatAt: 3_000,
      },
      availableControls: ['takeover'],
      updatedAt: 3_000,
    });
    snapshot.updatedAt = 3_000;
  }
  latestSnapshot = snapshot;
  expect(useSurfaceExecutionStore.getState().setNativeSnapshot('session-a', snapshot)).toBe('applied');
}

function renderSharedPage(state: 'running' | 'waiting_human' = 'running') {
  seedActiveAgentSession('agent-a', state, true);
  const displayed = selectActiveBrowserSurfaceSessionV1(useSurfaceExecutionStore.getState().sessionsByScope, 'session-a');
  expect(displayed?.session.sessionId).toBe('surface-user');
  browserSessionState = buildBrowserSessionState({ browserSurfaceSessionId: displayed!.session.sessionId });
  render(<BrowserAgentWindow />);
  const stage = screen.getByTestId('browser-agent-window-stage');
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
    width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}),
  });
  return () => fireEvent.click(stage, { clientX: 100, clientY: 100, button: 0, detail: 1 });
}

function expectOnlyAgentTakeover() {
  expect(controlSession.mock.calls).toEqual([[
    { version: 1, conversationId: 'session-a', surfaceSessionId: 'surface-agent', action: 'takeover' },
  ]]);
}

describe('BrowserAgentWindow 画面交互透传（P1）', () => {
  beforeEach(() => {
    dispatchUserBrowserInput.mockReset().mockResolvedValue(null);
    controlSession.mockReset().mockImplementation(async () => ({ snapshot: latestSnapshot }));
    openHttpLinkInRailAsync.mockClear();
    setUserBrowserViewport.mockClear();
    useAppStore.setState({
      language: 'zh',
      activeWorkbenchTab: 'browser',
      workbenchCollapsed: false,
      workingDirectory: '/tmp/workspace-a',
    });
    useSessionStore.setState({ currentSessionId: 'session-a' });
    useSurfaceExecutionStore.setState({
      nativeByConversation: {},
      compatibilityByConversation: {},
      sessionsByScope: {},
      frameByScope: {},
      evidenceByScope: {},
      controlByScope: {},
    });
    pointerState = { event: null, lastEvent: null, isLive: false, timeline: [] };
    liveFrameState = {
      frame: {
        version: 1,
        conversationId: 'session-a',
        surfaceSessionId: 'surface-user',
        mimeType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,abc',
        width: 1280,
        height: 720,
        capturedAtMs: Date.now(),
      },
      streaming: true,
      unavailableReason: null,
    };
    browserSessionState = buildBrowserSessionState();
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('用户空闲时点击画面会 dispatch click', async () => {
    seedActiveAgentSession('user-browser-link');
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    // mock 布局尺寸：jsdom getBoundingClientRect 默认 0
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      width: 640,
      height: 360,
      top: 0,
      left: 0,
      right: 640,
      bottom: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.click(stage, { clientX: 320, clientY: 180 });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalled());
    const payload = dispatchUserBrowserInput.mock.calls[0][0] as {
      conversationId: string;
      input: { kind: string; x: number; y: number };
    };
    expect(payload.conversationId).toBe('session-a');
    expect(payload.input.kind).toBe('click');
    expect(payload.input.x).toBeCloseTo(640);
    expect(payload.input.y).toBeCloseTo(360);
  });

  // R2 真机：快速对话 workingDirectory=null，open 能导航但 client 曾因 workspace 必填
  // 静默丢 click。本 case 若再要求 workspace 非空会立刻红。
  it('快速对话无 workingDirectory 时点击仍会 dispatch', async () => {
    useAppStore.setState({ workingDirectory: null });
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    expect(stage.getAttribute('role')).toBe('application');
    // R4 F4：可交互态用 default 箭头，不再用 crosshair（用户读成「加号」）
    expect(stage.className).toContain('cursor-default');
    expect(stage.className).not.toContain('cursor-crosshair');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      width: 640,
      height: 360,
      top: 0,
      left: 0,
      right: 640,
      bottom: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.click(stage, { clientX: 320, clientY: 180 });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalled());
    const payload = dispatchUserBrowserInput.mock.calls[0][0] as {
      conversationId: string;
      workspace: string | null | undefined;
      input: { kind: string };
    };
    expect(payload.conversationId).toBe('session-a');
    expect(payload.input.kind).toBe('click');
  });

  it('外会话不透传', async () => {
    browserSessionState = buildBrowserSessionState({ ownedByCurrentSession: false });
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(stage, { clientX: 100, clientY: 100 });
    await new Promise((r) => setTimeout(r, 30));
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
  });

  it('agent 忙时首次交互弹抢占确认，确认后才透传', async () => {
    seedActiveAgentSession('agent-a');
    browserSessionState = buildBrowserSessionState({
      browserSurfaceSessionId: 'surface-agent',
    });

    render(<BrowserAgentWindow />);
    // 确认 agent 忙门控已生效（与地址栏同一投影源）
    expect(
      useSurfaceExecutionStore.getState().sessionsByScope,
    ).not.toEqual({});

    const stage = screen.getByTestId('browser-agent-window-stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(stage, { clientX: 100, clientY: 100, button: 0, detail: 1 });

    // 未确认前不得透传
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
    expect(screen.getByText('中断当前浏览任务？')).toBeTruthy();

    fireEvent.click(screen.getByText('中断并操作'));
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalled());
  });

  it('running click with newer user link takes over only the agent before dispatch', async () => {
    const clickStage = renderSharedPage();
    clickStage();
    expect(screen.getByText('中断当前浏览任务？')).toBeTruthy();
    expect(controlSession).not.toHaveBeenCalled();
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('中断并操作'));
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    expectOnlyAgentTakeover();
    expect(controlSession).toHaveBeenCalledBefore(dispatchUserBrowserInput);
    expect(dispatchUserBrowserInput).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({ kind: 'click', x: 200, y: 200 }),
    }));
  });

  it('cancel with newer user link drops the queued click', async () => {
    const clickStage = renderSharedPage();
    clickStage();
    expect(screen.getByText('中断当前浏览任务？')).toBeTruthy();
    fireEvent.click(screen.getByText('取消'));
    await act(async () => undefined);
    expect(screen.queryByText('中断当前浏览任务？')).toBeNull();
    expect(controlSession).not.toHaveBeenCalled();
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
  });

  it('waiting_human with newer user link allows direct input until running resumes', async () => {
    const clickStage = renderSharedPage('waiting_human');
    clickStage();
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('中断当前浏览任务？')).toBeNull();
    expect(controlSession).not.toHaveBeenCalled();
    act(() => seedActiveAgentSession('agent-a', 'running', true));
    clickStage();
    expect(screen.getByText('中断当前浏览任务？')).toBeTruthy();
    expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1);
    expect(controlSession).not.toHaveBeenCalled();
  });

  it('address confirmation with newer user link takes over only the agent before navigating', async () => {
    renderSharedPage();
    const address = screen.getByTestId('browser-agent-window-address-input');
    fireEvent.focus(address);
    fireEvent.change(address, { target: { value: 'https://example.org/' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    expect(openHttpLinkInRailAsync).not.toHaveBeenCalled();
    expect(controlSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('中断并打开'));
    await waitFor(() => expect(openHttpLinkInRailAsync).toHaveBeenCalledTimes(1));
    expectOnlyAgentTakeover();
    expect(controlSession).toHaveBeenCalledBefore(openHttpLinkInRailAsync);
  });

  // R4 F3：pointer 拖过阈值应 dispatch drag，且帧 img 禁原生拖图
  it('拖拽超过阈值时 dispatch drag，且 live frame 禁止 draggable', async () => {
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      width: 640,
      height: 360,
      top: 0,
      left: 0,
      right: 640,
      bottom: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const frame = screen.getByTestId('browser-agent-window-frame');
    expect(frame.getAttribute('draggable')).toBe('false');

    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
      });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      fireEvent(stage, event);
    };
    pointer('pointerdown', 100, 180);
    pointer('pointermove', 220, 180);
    pointer('pointerup', 220, 180);

    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalled());
    const payload = dispatchUserBrowserInput.mock.calls[0]![0] as {
      input: { kind: string; fromX: number; toX: number };
    };
    expect(payload.input.kind).toBe('drag');
    expect(Number.isFinite(payload.input.fromX)).toBe(true);
    expect(payload.input.toX).toBeGreaterThan(payload.input.fromX);
  });

  it('serializes ten rapid keys even with reverse dispatch completion delays', async () => {
    const started: string[] = [];
    const completed: string[] = [];
    let inFlight = 0;
    let maximumInFlight = 0;
    dispatchUserBrowserInput.mockImplementation(async (raw) => {
      const { input } = raw as { input: { text: string } };
      const index = started.length;
      started.push(input.text);
      maximumInFlight = Math.max(maximumInFlight, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, (10 - index) * 8));
      completed.push(input.text);
      inFlight -= 1;
      return null;
    });
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    stage.focus();
    for (const key of 'bring-id!!') fireEvent.keyDown(stage, { key });
    await waitFor(() => expect(completed).toHaveLength(10));
    expect(started.join('')).toBe('bring-id!!');
    expect(completed.join('')).toBe('bring-id!!');
    expect(maximumInFlight).toBe(1);
  });

  it('preserves every key pending confirmation and waits for takeover before dispatch', async () => {
    seedActiveAgentSession('agent-a');
    browserSessionState = buildBrowserSessionState({ browserSurfaceSessionId: 'surface-agent' });
    let release!: () => void;
    controlSession.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { snapshot: latestSnapshot };
    });
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    stage.focus();
    for (const key of 'bring-id') fireEvent.keyDown(stage, { key });
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('中断并操作'));
    await waitFor(() => expect(controlSession).toHaveBeenCalledTimes(1));
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
    fireEvent.keyDown(stage, { key: '!' });
    await act(async () => release());
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(9));
    expect(dispatchUserBrowserInput.mock.calls.map(([raw]) => (raw as { input: { text: string } }).input.text).join('')).toBe('bring-id!');
  });

  it('logs a dispatch rejection and still dispatches the next key', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    dispatchUserBrowserInput.mockRejectedValueOnce(new Error('Observation is consumed, superseded, or expired.'));
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    fireEvent.keyDown(stage, { key: 'a' });
    fireEvent.keyDown(stage, { key: 'b' });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(2));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Browser stage input dispatch failed'), expect.objectContaining({
      reason: 'dispatch_failed', kind: 'insertText', errorMessage: 'Observation is consumed, superseded, or expired.',
    }));
  });

  it('cancels queued keys when the component unmounts', async () => {
    let release!: () => void;
    dispatchUserBrowserInput.mockImplementationOnce(() => new Promise<null>((resolve) => { release = () => resolve(null); }));
    const view = render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    fireEvent.keyDown(stage, { key: 'a' });
    fireEvent.keyDown(stage, { key: 'b' });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => release());
    expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1);
  });

  it('stage paste dispatches one insertText and never reaches a sibling textarea', async () => {
    const siblingPaste = vi.fn();
    const ancestorPaste = vi.fn();
    render(<div onPaste={ancestorPaste}><BrowserAgentWindow /><textarea aria-label="chat sibling" onPaste={siblingPaste} /></div>);
    const stage = screen.getByTestId('browser-agent-window-stage');
    act(() => stage.focus());
    const text = '报名时请携带身份证，谢谢。';
    const getData = vi.fn(() => text);
    expect(fireEvent.paste(stage, { clipboardData: { getData } })).toBe(false);
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    expect(getData).toHaveBeenCalledWith('text/plain');
    expect(dispatchUserBrowserInput).toHaveBeenCalledWith(expect.objectContaining({ input: { kind: 'insertText', text } }));
    expect(siblingPaste).not.toHaveBeenCalled();
    expect(ancestorPaste).not.toHaveBeenCalled();
    expect((screen.getByLabelText('chat sibling') as HTMLTextAreaElement).value).toBe('');
  });

  it('sibling textarea paste stays untouched and sends nothing to the page', () => {
    const siblingPaste = vi.fn();
    render(<><BrowserAgentWindow /><textarea aria-label="chat sibling" onPaste={siblingPaste} /></>);
    const sibling = screen.getByLabelText('chat sibling');
    sibling.focus();
    expect(fireEvent.paste(sibling, { clipboardData: { getData: () => '中文聊天' } })).toBe(true);
    expect(siblingPaste).toHaveBeenCalledTimes(1);
    expect(siblingPaste.mock.calls[0][0].defaultPrevented).toBe(false);
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
  });

  it.each([
    ['overlong', '文'.repeat(2049), 'insertText requires non-empty text within length limit.'],
    ['control character', 'a' + String.fromCharCode(1), 'insertText contains forbidden control characters.'],
  ])('rejects %s paste with a reason and without truncating or dispatching', async (_name, text, reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    stage.focus();
    expect(fireEvent.paste(stage, { clipboardData: { getData: () => text } })).toBe(false);
    await act(async () => undefined);
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Browser stage paste rejected'), { reason, textLength: text.length });
  });

  it('stage focused: paste landing on the chat textarea becomes one insertText and chat stays empty', async () => {
    render(<><BrowserAgentWindow /><textarea aria-label="chat sibling" /></>);
    const chat = screen.getByLabelText('chat sibling') as HTMLTextAreaElement;
    const stage = screen.getByTestId('browser-agent-window-stage');
    chat.focus();
    act(() => stage.focus());
    const text = '13800138000';
    expect(fireEvent.paste(chat, { clipboardData: { getData: () => text } })).toBe(false);
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    expect(dispatchUserBrowserInput).toHaveBeenCalledWith(expect.objectContaining({ input: { kind: 'insertText', text } }));
    expect(chat.value).toBe('');
  });

  it('after stage blur the paste reaches the chat textarea and nothing is dispatched', async () => {
    const chatPaste = vi.fn();
    render(<><BrowserAgentWindow /><textarea aria-label="chat sibling" onPaste={chatPaste} /></>);
    const chat = screen.getByLabelText('chat sibling');
    const stage = screen.getByTestId('browser-agent-window-stage');
    act(() => stage.focus());
    act(() => chat.focus());
    expect(fireEvent.paste(chat, { clipboardData: { getData: () => '聊天内容' } })).toBe(true);
    await act(async () => undefined);
    expect(chatPaste).toHaveBeenCalledTimes(1);
    expect(dispatchUserBrowserInput).not.toHaveBeenCalled();
  });

  it('forwards Cmd+A / Ctrl+A as a key payload but not Cmd+C / Cmd+X', async () => {
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    act(() => stage.focus());
    expect(fireEvent.keyDown(stage, { key: 'a', metaKey: true })).toBe(false);
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    expect(dispatchUserBrowserInput).toHaveBeenLastCalledWith(expect.objectContaining({
      input: { kind: 'key', key: 'a', modifiers: { alt: false, ctrl: false, meta: true, shift: false } },
    }));
    fireEvent.keyDown(stage, { key: 'a', ctrlKey: true });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(stage, { key: 'c', metaKey: true });
    fireEvent.keyDown(stage, { key: 'x', metaKey: true });
    await act(async () => undefined);
    expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(2);
  });

  it('IME composition still inserts the composed text once', async () => {
    render(<BrowserAgentWindow />);
    const stage = screen.getByTestId('browser-agent-window-stage');
    act(() => stage.focus());
    fireEvent.compositionEnd(stage, { data: '你好' });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledTimes(1));
    expect(dispatchUserBrowserInput).toHaveBeenCalledWith(expect.objectContaining({ input: { kind: 'insertText', text: '你好' } }));
  });

});
