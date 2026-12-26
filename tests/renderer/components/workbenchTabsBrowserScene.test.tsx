// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_USER_BROWSER_AGENT_ID, type SurfaceConversationSnapshotV1 } from '../../../src/shared/contract/surfaceExecution';
import { BrowserAgentWindow } from '../../../src/renderer/components/workbench/BrowserAgentWindow';
import { WorkbenchTabs } from '../../../src/renderer/components/WorkbenchTabs';
import * as userBrowserLink from '../../../src/renderer/services/userBrowserLink';
import ipcService from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useManagedBrowserOwnerStore } from '../../../src/renderer/stores/managedBrowserOwnerStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSurfaceExecutionStore } from '../../../src/renderer/stores/surfaceExecutionStore';

const liveTab = {
  id: 'live-tab',
  title: 'Live dashboard',
  url: 'https://live.example.test/dashboard',
  faviconUrl: 'https://live.example.test/favicon.ico',
};

vi.mock('../../../src/renderer/hooks/useSurfaceLiveFrames', () => ({
  useSurfaceLiveFrames: () => ({ frame: null, streaming: false, unavailableReason: null }),
}));

function seedSnapshot(state: 'running' | 'waiting_human' | 'completed', withTarget: boolean) {
  const snapshot: SurfaceConversationSnapshotV1 = {
    version: 1,
    conversationId: 'ended',
    updatedAt: 2,
    sessions: [{
      version: 1,
      session: {
        version: 1,
        sessionId: 'ended-surface',
        conversationId: 'ended',
        runId: 'ended-run',
        agentId: 'agent',
        surface: 'browser',
        provider: 'managed',
        capabilities: {
          version: 1,
          surface: 'browser',
          provider: 'managed',
          protocolVersion: '2',
          operations: ['observe'],
          observationKinds: ['screenshot'],
          supports: { cancel: true, pause: false, takeover: true, cleanup: true, successorObservation: false },
        },
        state,
        ...(withTarget ? {
          activeTarget: {
            kind: 'browser',
            browserInstanceId: 'ended-browser',
            windowRef: 'ended-window',
            tabRef: 'ended-tab',
            documentRevision: 'ended-revision',
            title: state === 'waiting_human' ? 'Log in to Vercel' : 'Vercel deployment',
            origin: 'https://vercel.com',
          },
        } : {}),
        startedAt: 1,
        heartbeatAt: 2,
      },
      grant: { state: 'none', capabilities: [], actionClasses: [], dataScopes: [] },
      events: [],
      evidence: [],
      outputs: [],
      availableControls: [],
      source: 'persisted',
      writable: false,
      updatedAt: 2,
    }],
  };
  useSurfaceExecutionStore.getState().setNativeSnapshot('ended', snapshot);
  return snapshot;
}

function expectBrowserTab(label: string, title: string, favicon?: string) {
  const tab = screen.getByTestId('workbench-tab-browser');
  expect.soft(within(tab).queryByText(label)).not.toBeNull();
  expect.soft(tab.getAttribute('title')).toBe(title);
  const icon = within(tab).queryByTestId('rail-tab-favicon');
  expect.soft(icon?.getAttribute('src')).toBe(favicon);
  if (!favicon) expect.soft(tab.querySelector('svg.lucide-globe-2, svg.lucide-earth')).not.toBeNull();
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useComposerStore.setState({ browserSessionMode: 'none' });
  useManagedBrowserOwnerStore.getState().resetManagedBrowserOwnerForTests();
  useSurfaceExecutionStore.getState().reset();
  useSessionStore.setState({ currentSessionId: null });
});

describe('workbench browser tab scene', () => {
  it.each(['en', 'zh'] as const)('locks persisted history across delayed managed reads and remounts in %s', async language => {
    vi.useFakeTimers();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 960, 600));
    const viewport = vi.spyOn(userBrowserLink, 'setUserBrowserViewport').mockResolvedValue(null);
    const managed = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 800));
      return { running: true, sessionId: 'live-browser', tabCount: 1, activeTab: liveTab };
    });
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async <T,>(_domain: string, action: string) =>
      (action === 'getManagedBrowserSession' ? await managed() : undefined) as T);
    useAppStore.setState({
      language, workbenchTabs: ['browser'], activeWorkbenchTab: 'browser', workbenchCollapsed: false,
    });
    useComposerStore.setState({ browserSessionMode: 'managed' });
    useSessionStore.setState({ currentSessionId: 'ended' });
    const history = seedSnapshot('waiting_human', true);
    const expectLocked = () => {
      expect.soft(viewport).not.toHaveBeenCalled();
      expectBrowserTab('Log in to Vercel', 'https://vercel.com');
      expect.soft(screen.queryByTestId('browser-agent-window-terminal-summary')).not.toBeNull();
      expect.soft(screen.queryByTestId('browser-agent-window-foreign')).not.toBeNull();
      for (const id of ['address-input', 'nav-back', 'nav-reload']) {
        expect.soft(screen.getByTestId<HTMLInputElement>(`browser-agent-window-${id}`).disabled).toBe(true);
      }
    };
    for (let mount = 0; mount < 2; mount++) {
      managed.mockClear();
      const view = render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);
      await act(() => vi.advanceTimersByTimeAsync(400));
      expect(managed).toHaveBeenCalled();
      expectLocked();
      await act(() => vi.advanceTimersByTimeAsync(400));
      expectLocked();
      view.unmount();
    }

    const [surface] = history.sessions;
    useSessionStore.setState({ currentSessionId: 'live' });
    useSurfaceExecutionStore.getState().setNativeSnapshot('live', {
      ...history, conversationId: 'live', sessions: [{
        ...surface, source: 'live', writable: true,
        session: {
          ...surface.session, conversationId: 'live', sessionId: 'live-surface', state: 'running',
          activeTarget: undefined,
        },
      }],
    });
    render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(viewport).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'live' }));
    expectBrowserTab(liveTab.title, liveTab.url, liveTab.faviconUrl);
    expect(screen.getByTestId<HTMLInputElement>('browser-agent-window-address-input').disabled).toBe(false);
  });

  it.each(['clearConversation', 'reset'] as const)('keeps restart history across view remounts until %s', async (clear) => {
    useAppStore.setState({
      language: 'en', workbenchTabs: ['browser'], activeWorkbenchTab: 'browser', workbenchCollapsed: false,
    });
    const activeTab = { id: 'blank', url: 'about:blank', title: '' };
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async <T,>(_domain: string, action: string) => (
      action === 'getManagedBrowserSession' ? { running: true, sessionId: 'browser', tabCount: 1, activeTab } : undefined
    ) as T);
    useComposerStore.setState({ browserSessionMode: 'managed' });
    useSessionStore.setState({ currentSessionId: 'ended' });
    const history = seedSnapshot('running', true);
    const [persisted] = history.sessions;
    const blank = {
      ...persisted, source: 'live' as const, writable: true, updatedAt: 3,
      session: {
        ...persisted.session, sessionId: 'blank', runId: 'user', agentId: SURFACE_USER_BROWSER_AGENT_ID,
        activeTarget: undefined,
      },
    };
    const store = useSurfaceExecutionStore.getState();
    const showBlank = (conversationId: string) => store.setNativeSnapshot(conversationId, {
      ...history, conversationId, updatedAt: 4, sessions: [{ ...blank, session: { ...blank.session, conversationId } }],
    });
    const expectHistory = () => {
      expectBrowserTab('Vercel deployment', 'https://vercel.com');
      expect.soft(screen.getByTestId<HTMLInputElement>('browser-agent-window-address-input').value).toBe('vercel.com');
      expect.soft(screen.queryByTestId('browser-agent-window-terminal-summary')).not.toBeNull();
    };
    const { rerender } = render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);
    await screen.findByTestId('browser-agent-window-terminal-summary');
    act(() => {
      store.setNativeSnapshot('ended', { ...history, updatedAt: 3, sessions: [persisted, blank] });
    });
    act(() => { showBlank('ended'); });
    expectHistory();
    rerender(<WorkbenchTabs>{null}</WorkbenchTabs>);
    expect(screen.queryByTestId('browser-agent-window-address-input')).toBeNull();
    rerender(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);
    expectHistory();

    act(() => {
      showBlank('other');
      useSessionStore.setState({ currentSessionId: 'other' });
    });
    expect(screen.queryByTestId('browser-agent-window-terminal-summary')).toBeNull();
    expect(screen.getByTestId('workbench-tab-browser').title).not.toContain('vercel.com');
    act(() => {
      store.clearConversation('other');
      useSessionStore.setState({ currentSessionId: 'ended' });
    });
    expectHistory();
    act(() => {
      if (clear === 'reset') store.reset();
      else store.clearConversation('ended');
    });
    act(() => { showBlank('ended'); });
    expect(screen.queryByTestId('browser-agent-window-terminal-summary')).toBeNull();
    expect(screen.getByTestId('workbench-tab-browser').title).not.toContain('vercel.com');
  });

  it.each([
    ['en', 'Browser', 'The browser Neo drives'],
    ['zh', '浏览器', 'Neo 操作的浏览器'],
  ] as const)('switches between live, ended, and neutral metadata in %s', async (language, neutralLabel, neutralTitle) => {
    useAppStore.setState({
      language,
      workbenchTabs: ['browser'],
      activeWorkbenchTab: 'browser',
      workbenchCollapsed: false,
    });
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async <T,>(_domain: string, action: string) => {
      const response = action === 'getManagedBrowserSession'
        ? { running: true, sessionId: 'live-browser', tabCount: 1, activeTab: liveTab }
        : undefined;
      return response as T;
    });
    useComposerStore.setState({ browserSessionMode: 'managed' });
    useSessionStore.setState({ currentSessionId: 'live' });
    // A read-only snapshot may still report the last running state after a restart.
    seedSnapshot('running', true);
    render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);

    await waitFor(() => expect(screen.getByTestId('rail-tab-favicon')).toBeTruthy());
    expectBrowserTab(liveTab.title, liveTab.url, liveTab.faviconUrl);
    const address = screen.getByTestId<HTMLInputElement>('browser-agent-window-address-input');
    expect(address.disabled).toBe(false);

    act(() => useSessionStore.setState({ currentSessionId: 'ended' }));
    expect.soft(screen.queryByTestId('browser-agent-window-terminal-summary')).not.toBeNull();
    expectBrowserTab('Vercel deployment', 'https://vercel.com');
    expect.soft(screen.queryByTestId('browser-agent-window-foreign')).not.toBeNull();
    expect.soft(address.disabled).toBe(true);

    act(() => seedSnapshot('completed', false));
    expectBrowserTab(neutralLabel, neutralTitle);

    act(() => useSessionStore.setState({ currentSessionId: 'live' }));
    expectBrowserTab(liveTab.title, liveTab.url, liveTab.faviconUrl);
    expect(address.disabled).toBe(false);
  });
});
