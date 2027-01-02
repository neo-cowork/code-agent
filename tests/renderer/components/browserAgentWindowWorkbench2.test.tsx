// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserAgentWindow } from '../../../src/renderer/components/workbench/BrowserAgentWindow';
import { BrowserStageSurface } from '../../../src/renderer/components/workbench/BrowserStageSurface';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAppshotsStore } from '../../../src/renderer/stores/appshotsStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSurfaceExecutionStore } from '../../../src/renderer/stores/surfaceExecutionStore';
import { useWorkbenchFocusStore } from '../../../src/renderer/stores/workbenchFocusStore';
import type { SurfaceConversationSnapshotV1 } from '../../../src/shared/contract/surfaceExecution';
import type { useWorkbenchBrowserSession } from '../../../src/renderer/hooks/useWorkbenchBrowserSession';
import type { LiveAgentPointerState } from '../../../src/renderer/hooks/useLiveAgentPointer';
import type { SurfaceLiveFrameStreamState } from '../../../src/renderer/hooks/useSurfaceLiveFrames';

type BrowserSessionState = ReturnType<typeof useWorkbenchBrowserSession>;

const controlUserBrowserTab = vi.fn(async (_input: unknown) => null);
const inspectBrowserElementAtPoint = vi.fn(async (_input: unknown): Promise<unknown> => null);
const inspectBrowserElementsInRect = vi.fn(async (_input: unknown): Promise<unknown> => null);
const applyBrowserStylePreview = vi.fn(async (_input: unknown): Promise<unknown> => null);
const clearBrowserStylePreview = vi.fn(async (_input: unknown) => true);

const setUserBrowserViewport = vi.fn(async (_input: unknown) => null);
const dispatchUserBrowserInput = vi.fn(async (_input: unknown) => null);
const controlSession = vi.fn(async (_input: unknown) => ({
  snapshot: { version: 1, conversationId: 'session-a', sessions: [], updatedAt: 2 },
}));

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
vi.mock('../../../src/renderer/components/workbench/browserWorkbenchActions', () => ({
  controlUserBrowserTab: (input: unknown) => controlUserBrowserTab(input),
  inspectBrowserElementAtPoint: (input: unknown) => inspectBrowserElementAtPoint(input),
  inspectBrowserElementsInRect: (input: unknown) => inspectBrowserElementsInRect(input),
  applyBrowserStylePreview: (input: unknown) => applyBrowserStylePreview(input),
  clearBrowserStylePreview: (input: unknown) => clearBrowserStylePreview(input),
}));
vi.mock('../../../src/renderer/services/userBrowserLink', () => ({
  openHttpLinkInRailAsync: vi.fn(async () => ({
    conversationId: 'session-a',
    runId: 'run-a',
    surfaceSessionId: 'surface-user',
    snapshot: { version: 1, conversationId: 'session-a', sessions: [], updatedAt: 1 },
  })),
  closeUserBrowserLinkRun: vi.fn(async () => undefined),
  controlUserBrowserHistory: vi.fn(async () => null),
  dispatchUserBrowserInput: (input: unknown) => dispatchUserBrowserInput(input),
  setUserBrowserViewport: (input: unknown) => setUserBrowserViewport(input),
}));
vi.mock('../../../src/renderer/services/surfaceExecutionClient', async (original) => ({
  ...await original<Record<string, unknown>>(),
  controlSurfaceExecutionSession: (input: unknown) => controlSession(input),
}));

function buildBrowserSession(overrides: Partial<BrowserSessionState> = {}): BrowserSessionState {
  const tabs = [
    {
      id: 'tab-neo',
      url: 'http://localhost:5173/',
      title: 'Local Dev App',
      faviconUrl: null,
      active: true,
      agentControlled: true,
      canGoBack: true,
      canGoForward: false,
    },
    {
      id: 'tab-user',
      url: 'https://docs.example.test/',
      title: 'Docs',
      faviconUrl: 'https://docs.example.test/favicon.ico',
      active: false,
      agentControlled: false,
      canGoBack: false,
      canGoForward: false,
    },
  ];
  return {
    mode: 'managed',
    managedSession: {
      running: true,
      tabCount: 2,
      activeTab: tabs[0],
      tabs,
      viewport: { width: 1280, height: 720 },
    },
    tabs,
    computerSurface: null,
    preview: null,
    readinessItems: [],
    blocked: false,
    repairActions: [],
    busyActionKind: null,
    actionError: null,
    ownedByCurrentSession: true,
    ownershipPending: false,
    browserSurfaceSessionId: 'surface-user',
    browserSurfaceTitle: 'Local Dev App',
    browserSurfaceOrigin: 'http://localhost:5173',
    managedTabIsOther: false,
    refresh: vi.fn(async () => undefined),
    probePermissions: vi.fn(async () => undefined),
    runRepairAction: vi.fn(async () => undefined),
    ...overrides,
  } as BrowserSessionState;
}

function seedRunningAgentSurface(): void {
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
        agentId: 'agent-a',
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
        state: 'running',
        activeTarget: {
          kind: 'browser',
          browserInstanceId: 'browser-1',
          windowRef: 'win-1',
          tabRef: 'tab-neo',
          documentRevision: 'rev-1',
          origin: 'http://localhost:5173',
          title: 'Local Dev App',
        },
        startedAt: 1000,
        heartbeatAt: 2000,
      },
      grant: { state: 'none', capabilities: [], actionClasses: [], dataScopes: [] },
      events: [],
      evidence: [],
      outputs: [],
      availableControls: ['takeover'],
      source: 'live',
      writable: true,
      updatedAt: 2000,
    }],
    updatedAt: 2000,
  };
  useSurfaceExecutionStore.getState().setNativeSnapshot('session-a', snapshot);
}

describe('BrowserAgentWindow Workbench 2.0', () => {
  beforeEach(() => {
    controlUserBrowserTab.mockReset().mockResolvedValue(null);
    inspectBrowserElementAtPoint.mockReset().mockResolvedValue(null);
    inspectBrowserElementsInRect.mockReset().mockResolvedValue(null);
    applyBrowserStylePreview.mockReset().mockResolvedValue(null);
    clearBrowserStylePreview.mockReset().mockResolvedValue(true);
    setUserBrowserViewport.mockReset().mockResolvedValue(null);
    dispatchUserBrowserInput.mockReset().mockResolvedValue(null);
    controlSession.mockClear();

    useAppStore.setState({
      language: 'zh',
      activeWorkbenchTab: 'browser',
      workbenchCollapsed: false,
      workingDirectory: '/tmp/ws',
    });
    useWorkbenchFocusStore.setState({ workbenchFocused: false });
    useSessionStore.setState({ currentSessionId: 'session-a' });
    useSurfaceExecutionStore.getState().reset();
    useAppshotsStore.getState().clear();

    pointerState = { event: null, lastEvent: null, isLive: false, timeline: [] };
    liveFrameState = {
      frame: {
        version: 1,
        conversationId: 'session-a',
        surfaceSessionId: 'surface-user',
        mimeType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        width: 1280,
        height: 720,
        capturedAtMs: Date.now(),
      },
      streaming: true,
      unavailableReason: null,
    };
    browserSessionState = buildBrowserSession();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders multi-tab strip with Neo badge on agent tab and handles new, switch, and close user tab', async () => {
    render(<BrowserAgentWindow />);

    expect(screen.getByTestId('browser-agent-window-tabbar')).toBeTruthy();
    expect(screen.getByTestId('browser-tab-agent-badge-tab-neo')).toBeTruthy();
    expect(screen.queryByTestId('browser-tab-close-tab-neo')).toBeNull();
    expect(screen.getByTestId('browser-tab-close-tab-user')).toBeTruthy();

    fireEvent.click(screen.getByTestId('browser-tab-select-tab-user'));
    await waitFor(() => expect(controlUserBrowserTab).toHaveBeenCalledWith({
      conversationId: 'session-a',
      workspace: '/tmp/ws',
      action: 'switch',
      tabId: 'tab-user',
    }));

    fireEvent.click(screen.getByTestId('browser-tab-close-tab-user'));
    await waitFor(() => expect(controlUserBrowserTab).toHaveBeenCalledWith({
      conversationId: 'session-a',
      workspace: '/tmp/ws',
      action: 'close',
      tabId: 'tab-user',
    }));

    fireEvent.click(screen.getByTestId('browser-tab-new'));
    await waitFor(() => expect(controlUserBrowserTab).toHaveBeenCalledWith({
      conversationId: 'session-a',
      workspace: '/tmp/ws',
      action: 'new',
    }));
  });

  it('switches responsive device viewport presets and toggles Split/Full view', async () => {
    render(<BrowserAgentWindow />);

    fireEvent.click(screen.getByTestId('browser-viewport-preset-mobile'));
    await waitFor(() => expect(setUserBrowserViewport).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'session-a',
      width: 390,
      height: 844,
    })));

    fireEvent.click(screen.getByTestId('browser-viewport-preset-tablet'));
    await waitFor(() => expect(setUserBrowserViewport).toHaveBeenCalledWith(expect.objectContaining({
      width: 768,
      height: 1024,
    })));

    fireEvent.click(screen.getByTestId('browser-viewport-preset-desktop'));
    await waitFor(() => expect(setUserBrowserViewport).toHaveBeenCalledWith(expect.objectContaining({
      width: 1440,
      height: 900,
    })));

    expect(useWorkbenchFocusStore.getState().workbenchFocused).toBe(false);
    fireEvent.click(screen.getByTestId('browser-view-mode-toggle'));
    expect(useWorkbenchFocusStore.getState().workbenchFocused).toBe(true);
    fireEvent.click(screen.getByTestId('browser-view-mode-toggle'));
    expect(useWorkbenchFocusStore.getState().workbenchFocused).toBe(false);
  });

  it('supports Pick Element, Inline Style Adjuster live preview + reset, and attaching diff to chat', async () => {
    inspectBrowserElementAtPoint.mockResolvedValue({
      tagName: 'button',
      selector: '#hero-cta',
      accessibleName: 'Start',
      role: 'button',
      textSnippet: 'Start',
      rect: { x: 100, y: 120, width: 140, height: 40 },
      computedStyles: {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(37, 99, 235)',
        fontFamily: 'Inter',
        fontSize: '14px',
        fontWeight: '600',
        lineHeight: '20px',
        padding: '8px 16px',
        margin: '0px',
        borderRadius: '6px',
      },
      reactComponentName: 'HeroButton',
      reactComponentStack: ['HeroButton', 'Hero'],
      isLocalhost: true,
    });
    applyBrowserStylePreview.mockResolvedValue({
      applied: true,
      selector: '#hero-cta',
      diffs: [
        { selector: '#hero-cta', property: 'textContent', before: 'Start', after: 'Launch Now' },
        { selector: '#hero-cta', property: 'color', before: 'rgb(255, 255, 255)', after: '#fde047' },
      ],
    });

    const submitted: string[] = [];
    const onSubmit = (ev: Event) => {
      submitted.push((ev as CustomEvent<{ text: string }>).detail.text);
    };
    window.addEventListener('browser-annotation:submit', onSubmit);

    try {
      render(<BrowserAgentWindow />);
      fireEvent.click(screen.getByTestId('browser-agent-window-inspect-element'));
      const stage = screen.getByTestId('browser-agent-window-stage');
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
        width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}),
      });

      fireEvent.click(stage, { clientX: 80, clientY: 70 });
      await waitFor(() => expect(screen.getByTestId('browser-element-inspector-card')).toBeTruthy());
      expect(screen.getByTestId('browser-element-react-name').textContent).toContain('<HeroButton />');

      fireEvent.change(screen.getByTestId('browser-style-input-text'), { target: { value: 'Launch Now' } });
      fireEvent.change(screen.getByTestId('browser-style-input-color'), { target: { value: '#fde047' } });
      fireEvent.click(screen.getByTestId('browser-style-apply'));

      await waitFor(() => expect(applyBrowserStylePreview).toHaveBeenCalledWith(expect.objectContaining({
        selector: '#hero-cta',
        patch: { textContent: 'Launch Now', color: '#fde047' },
      })));
      expect(screen.getByTestId('browser-style-diff-badge').textContent).toContain('2');

      fireEvent.change(screen.getByTestId('browser-element-comment-input'), {
        target: { value: 'Update HeroButton CTA copy and color' },
      });
      fireEvent.click(screen.getByTestId('browser-element-send'));

      await waitFor(() => expect(submitted).toHaveLength(1));
      expect(submitted[0]).toContain('#hero-cta');
      expect(submitted[0]).toContain('<HeroButton />');
      expect(submitted[0]).toContain('Launch Now');
      expect(submitted[0]).toContain('Update HeroButton CTA copy and color');
      expect(useAppshotsStore.getState().pending?.axText).toContain('#hero-cta');
    } finally {
      window.removeEventListener('browser-annotation:submit', onSubmit);
    }
  });

  it('supports Select Area drag-selection and quotes contained elements into chat', async () => {
    inspectBrowserElementsInRect.mockResolvedValue({
      rect: { x: 40, y: 40, width: 200, height: 120 },
      elements: [
        {
          tagName: 'h2',
          selector: 'h2.section-title',
          accessibleName: 'Features',
          role: 'heading',
          textSnippet: 'Features',
          rect: { x: 50, y: 50, width: 120, height: 24 },
          computedStyles: {
            color: '#fff',
            backgroundColor: 'transparent',
            fontFamily: 'Inter',
            fontSize: '20px',
            fontWeight: '700',
            lineHeight: '24px',
            padding: '0px',
            margin: '0px',
            borderRadius: '0px',
          },
        },
      ],
    });
    const submitted: string[] = [];
    const onSubmit = (ev: Event) => {
      submitted.push((ev as CustomEvent<{ text: string }>).detail.text);
    };
    window.addEventListener('browser-annotation:submit', onSubmit);

    try {
      render(<BrowserAgentWindow />);
      fireEvent.click(screen.getByTestId('browser-agent-window-annotate'));
      fireEvent.click(screen.getByTestId('browser-annotate-mode-area'));

      const stage = screen.getByTestId('browser-agent-window-stage');
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
        width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}),
      });

      fireEvent.pointerDown(stage, { clientX: 20, clientY: 20 });
      fireEvent.pointerMove(stage, { clientX: 120, clientY: 80 });
      fireEvent.pointerUp(stage, { clientX: 120, clientY: 80 });

      await waitFor(() => expect(screen.getByTestId('browser-area-quote-card')).toBeTruthy());
      expect(screen.getByTestId('browser-area-quote-card').textContent).toContain('h2.section-title');

      fireEvent.change(screen.getByTestId('browser-area-comment-input'), {
        target: { value: 'Refine this section layout' },
      });
      fireEvent.click(screen.getByTestId('browser-area-send'));

      await waitFor(() => expect(submitted).toHaveLength(1));
      expect(submitted[0]).toContain('h2.section-title');
      expect(submitted[0]).toContain('Refine this section layout');
    } finally {
      window.removeEventListener('browser-annotation:submit', onSubmit);
    }
  });

  it('allows smooth wheel scroll without modal while Neo is running and exposes inline Take Over strip', async () => {
    seedRunningAgentSurface();
    browserSessionState = buildBrowserSession({ browserSurfaceSessionId: 'surface-agent' });

    render(<BrowserAgentWindow />);
    expect(screen.queryByTestId('browser-human-takeover-bar')).toBeNull();
    expect(screen.getByTestId('browser-agent-control-strip')).toBeTruthy();

    const stage = screen.getByTestId('browser-agent-window-stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}),
    });

    // Wheel scroll passes through directly without interrupt modal!
    fireEvent.wheel(stage, { deltaX: 0, deltaY: 120, clientX: 200, clientY: 150 });
    await waitFor(() => expect(dispatchUserBrowserInput).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({ kind: 'wheel', deltaY: 120 }),
    })));
    expect(screen.queryByText('中断当前浏览任务？')).toBeNull();

    // Inline Take Over button triggers takeover control directly
    fireEvent.click(screen.getByTestId('browser-agent-takeover-btn'));
    await waitFor(() => expect(controlSession).toHaveBeenCalledWith({
      version: 1,
      conversationId: 'session-a',
      surfaceSessionId: 'surface-agent',
      action: 'takeover',
    }));
  });

  it('BrowserStageSurface supports native-webview backend bounds reporting per ADR-091', () => {
    const onBounds = vi.fn();
    const ref = React.createRef<HTMLDivElement>();
    const { unmount } = render(
      <div ref={ref}>
        <BrowserStageSurface
          backend="native-webview"
          stageRef={ref}
          visible
          frame={null}
          livePictureAlt="Live"
          onNativeBoundsChange={onBounds}
          fallbackContent={<div>fallback</div>}
        />
      </div>,
    );
    expect(screen.getByTestId('browser-stage-native-webview-slot')).toBeTruthy();
    expect(onBounds).toHaveBeenCalled();
    act(() => unmount());
    expect(onBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 0, height: 0, visible: false });
  });
});
