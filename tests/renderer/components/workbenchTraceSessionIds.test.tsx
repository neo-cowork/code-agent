// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { BrowserWorkbenchState } from '../../../src/renderer/hooks/useWorkbenchBrowserSession';

const SESSION_ID = 'browser_session_1798183059999_7pybz3';
const ISOLATED_PROFILE_ID = `isolated-${SESSION_ID}`;
const MANAGED_TRACE_ID = 'trace_managed_999';
const DESKTOP_TRACE_ID = 'trace_desktop_888';

const browserSessionMock = vi.hoisted(() => ({
  current: null as BrowserWorkbenchState | null,
}));

const ipcMocks = vi.hoisted(() => ({
  invokeDomain: vi.fn(async (domain: string, action: string): Promise<unknown> => {
    if (domain === IPC_DOMAINS.WORKSPACE && action === 'getCurrent') return '/tmp/workspace';
    if (domain === IPC_DOMAINS.WORKSPACE && action === 'listRecent') return [];
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { workspace: { defaultOpenTarget: 'lastDirectory' } };
    if (action === 'listBrowserProfiles') return [];
    return {};
  }),
  on: vi.fn(() => () => undefined),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: ipcMocks,
}));

vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({
  openNativeUrl: vi.fn(async () => undefined),
  openNativePath: vi.fn(async () => undefined),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: () => browserSessionMock.current,
}));

import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { BrowserSurfaceContent } from '../../../src/renderer/components/features/browser/BrowserSurfaceContent';
import { WorkspaceSettings } from '../../../src/renderer/components/features/settings/tabs/WorkspaceSettings';

function buildManagedBrowserState(): BrowserWorkbenchState {
  const trace = {
    id: MANAGED_TRACE_ID,
    targetKind: 'browser' as const,
    toolName: 'browser_action',
    action: 'open',
    mode: 'managed',
    status: 'succeeded' as const,
    startedAtMs: 1_750_000_000_000,
    completedAtMs: 1_750_000_000_500,
    durationMs: 500,
    url: 'https://example.com',
    title: 'Example Domain',
    evidenceSummary: ['DOM snapshot: 1 headings'],
  };
  return {
    loading: false,
    refreshing: false,
    refresh: vi.fn(async () => undefined),
    probePermissions: vi.fn(async () => undefined),
    busyActionKind: null,
    notice: null,
    error: null,
    managedSession: {
      running: true,
      sessionId: SESSION_ID,
      tabCount: 1,
      activeTab: {
        index: 0,
        url: 'https://example.com',
        title: 'Example Domain',
        active: true,
      },
      mode: 'visible',
      provider: 'system-chrome-cdp',
      requestedProvider: 'auto',
      profileMode: 'isolated',
      profileId: ISOLATED_PROFILE_ID,
      lastTrace: trace,
    } as BrowserWorkbenchState['managedSession'],
    capabilities: null,
    collectorStatus: null,
    permissions: null,
    frontmost: null,
    recentEvents: [],
    computerSurface: {
      id: 'surface-1',
      mode: 'foreground_fallback',
      platform: 'darwin',
      ready: true,
      background: false,
      requiresForeground: true,
      approvalScope: 'session_app',
      safetyNote: null,
      approvedApps: [],
      deniedApps: [],
      lastAction: {
        ...trace,
        id: DESKTOP_TRACE_ID,
        targetKind: 'computer',
        toolName: 'computer_use',
        action: 'observe',
        mode: 'foreground_fallback',
      },
    },
    preview: {
      mode: 'managed',
      title: 'Example Domain',
      url: 'https://example.com',
      surfaceMode: 'visible',
      traceId: MANAGED_TRACE_ID,
      sessionId: SESSION_ID,
      provider: 'system-chrome-cdp',
      requestedProvider: 'auto',
      profileMode: 'isolated',
      profileId: ISOLATED_PROFILE_ID,
    } as BrowserWorkbenchState['preview'],
    readinessItems: [],
    blocked: false,
    blockedDetail: null,
    blockedHint: null,
    blockedFact: null,
    repairActions: [],
    runRepairAction: vi.fn(async () => undefined),
  };
}

function buildDesktopBrowserState(): BrowserWorkbenchState {
  const base = buildManagedBrowserState();
  return {
    ...base,
    preview: {
      mode: 'desktop',
      frontmostApp: 'Google Chrome',
      title: 'Example Domain',
      url: 'https://example.com',
      surfaceMode: 'foreground_fallback',
      traceId: DESKTOP_TRACE_ID,
    },
  };
}

function collectTitles(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[title]'))
    .map((el) => el.getAttribute('title') ?? '')
    .filter(Boolean);
}

function assertNoInternalBrowserIds(container: HTMLElement, context: string) {
  const text = container.textContent ?? '';
  const titles = collectTitles(container).join('\n');
  for (const forbidden of [MANAGED_TRACE_ID, DESKTOP_TRACE_ID, SESSION_ID, 'browser_session_']) {
    expect(text, `${context} textContent leaked ${forbidden}`).not.toContain(forbidden);
    expect(titles, `${context} title leaked ${forbidden}`).not.toContain(forbidden);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
  useComposerStore.setState({ browserSessionMode: 'managed' });
  browserSessionMock.current = buildManagedBrowserState();
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  useComposerStore.setState({ browserSessionMode: 'none' });
});

describe('BrowserSurfaceContent and WorkspaceSettings never render trace or browser_session ids', () => {
  it.each(['zh', 'en'] as const)(
    '%s: BrowserSurfaceContent hides trace id and browser_session_ id from text and title attributes',
    (language) => {
      useAppStore.setState({ language });
      useComposerStore.setState({ browserSessionMode: 'managed' });
      browserSessionMock.current = buildManagedBrowserState();

      const { container } = render(<BrowserSurfaceContent active />);
      expect(container.textContent).toContain('Example Domain');
      assertNoInternalBrowserIds(container, `BrowserSurfaceContent(${language})`);
    },
  );

  it.each(['zh', 'en'] as const)(
    '%s: WorkspaceSettings (managed mode) hides trace id and browser_session_ id from text and title attributes',
    async (language) => {
      useAppStore.setState({ language });
      useComposerStore.setState({ browserSessionMode: 'managed' });
      browserSessionMock.current = buildManagedBrowserState();

      const { container } = render(<WorkspaceSettings />);
      await waitFor(() => expect(container.textContent).toContain('Example Domain'));
      assertNoInternalBrowserIds(container, `WorkspaceSettings:managed(${language})`);
    },
  );

  it.each(['zh', 'en'] as const)(
    '%s: WorkspaceSettings (desktop mode) hides desktop lastAction trace id from text and title attributes',
    async (language) => {
      useAppStore.setState({ language });
      useComposerStore.setState({ browserSessionMode: 'desktop' });
      browserSessionMock.current = buildDesktopBrowserState();

      const { container } = render(<WorkspaceSettings />);
      await waitFor(() => expect(container.textContent).toContain('Google Chrome'));
      assertNoInternalBrowserIds(container, `WorkspaceSettings:desktop(${language})`);
    },
  );
});
