// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SurfaceConversationSnapshotV1 } from '../../../src/shared/contract/surfaceExecution';
import { BrowserAgentWindow } from '../../../src/renderer/components/workbench/BrowserAgentWindow';
import { WorkbenchTabs } from '../../../src/renderer/components/WorkbenchTabs';
import type { useWorkbenchBrowserSession } from '../../../src/renderer/hooks/useWorkbenchBrowserSession';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSurfaceExecutionStore } from '../../../src/renderer/stores/surfaceExecutionStore';

const liveTab = {
  id: 'live-tab',
  title: 'Live dashboard',
  url: 'https://live.example.test/dashboard',
  faviconUrl: 'https://live.example.test/favicon.ico',
};

vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: (): ReturnType<typeof useWorkbenchBrowserSession> => ({
    mode: 'managed',
    managedSession: { running: true, tabCount: 1, activeTab: liveTab },
    preview: { mode: 'managed', title: 'Live preview', url: 'https://preview.example.test' },
    ownedByCurrentSession: useSessionStore((state) => state.currentSessionId === 'live'),
    managedTabIsOther: false,
    browserSurfaceSessionId: null,
    browserSurfaceTitle: null,
    browserSurfaceOrigin: null,
    computerSurface: null,
    readinessItems: [],
    blocked: false,
    repairActions: [],
    busyActionKind: null,
    actionError: null,
    refresh: async () => {},
    probePermissions: async () => {},
    runRepairAction: async () => {},
  }),
}));

vi.mock('../../../src/renderer/hooks/useSurfaceLiveFrames', () => ({
  useSurfaceLiveFrames: () => ({ frame: null, streaming: false, unavailableReason: null }),
}));

function seedSnapshot(state: 'running' | 'completed', withTarget: boolean) {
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
            title: 'Vercel deployment',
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
  useSurfaceExecutionStore.getState().reset();
  useSessionStore.setState({ currentSessionId: null });
});

describe('workbench browser tab scene', () => {
  it.each([
    ['en', 'Browser', 'The browser Neo drives'],
    ['zh', '浏览器', 'Neo 操作的浏览器'],
  ] as const)('switches between live, ended, and neutral metadata in %s', (language, neutralLabel, neutralTitle) => {
    useAppStore.setState({
      language,
      workbenchTabs: ['browser'],
      activeWorkbenchTab: 'browser',
      workbenchCollapsed: false,
    });
    useSessionStore.setState({ currentSessionId: 'live' });
    // A read-only snapshot may still report the last running state after a restart.
    seedSnapshot('running', true);
    render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);

    expectBrowserTab(liveTab.title, liveTab.url, liveTab.faviconUrl);
    const address = screen.getByTestId<HTMLInputElement>('browser-agent-window-address-input');
    expect(address.disabled).toBe(false);

    act(() => useSessionStore.setState({ currentSessionId: 'ended' }));
    expect.soft(screen.queryByTestId('browser-agent-window-terminal-summary')).not.toBeNull();
    expectBrowserTab('Vercel deployment', 'https://vercel.com');
    expect(screen.getByTestId('browser-agent-window-foreign')).toBeTruthy();
    expect(address.disabled).toBe(true);

    act(() => seedSnapshot('completed', false));
    expectBrowserTab(neutralLabel, neutralTitle);

    act(() => useSessionStore.setState({ currentSessionId: 'live' }));
    expectBrowserTab(liveTab.title, liveTab.url, liveTab.faviconUrl);
    expect(address.disabled).toBe(false);
  });
});
