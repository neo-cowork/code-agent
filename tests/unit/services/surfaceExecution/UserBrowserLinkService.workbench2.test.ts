import { describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest } from '../../../../src/shared/ipc';
import { registerWorkspaceHandlers } from '../../../../src/host/ipc/workspace.ipc';
import type { IpcMain } from '../../../../src/host/platform';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { BrowserService } from '../../../../src/host/services/infra/browserService';
import type { ManagedBrowserSessionState } from '../../../../src/shared/contract/desktop';
import type { SurfaceConversationSnapshotV1 } from '../../../../src/shared/contract/surfaceExecution';

function makeSnapshot(conversationId: string): SurfaceConversationSnapshotV1 {
  return {
    version: 1,
    conversationId,
    sessions: [],
    updatedAt: 1,
  };
}

function makeManagedSession(tabId = 'tab-1'): ManagedBrowserSessionState {
  return {
    running: true,
    tabCount: 2,
    activeTab: { id: tabId, url: 'https://example.test/', title: 'Example', active: true, agentControlled: false },
    tabs: [
      { id: tabId, url: 'https://example.test/', title: 'Example', active: true, agentControlled: false },
      { id: 'tab-agent', url: 'https://neo.example.test/', title: 'Neo Tab', active: false, agentControlled: true },
    ],
  };
}

function createServiceHarness() {
  const newTab = vi.fn(async () => 'tab-2');
  const switchTab = vi.fn(async () => undefined);
  const closeTab = vi.fn(async () => undefined);
  const inspectElementAtPoint = vi.fn(async (x: number, y: number) => ({
    tagName: 'h1',
    selector: 'h1.hero',
    accessibleName: 'Welcome',
    role: 'heading',
    textSnippet: 'Welcome',
    rect: { x, y, width: 200, height: 40 },
    computedStyles: {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      fontFamily: 'Inter',
      fontSize: '32px',
      fontWeight: '700',
      lineHeight: '40px',
      padding: '0px',
      margin: '0px',
      borderRadius: '0px',
    },
    reactComponentName: 'HeroHeading',
    isLocalhost: true,
  }));
  const inspectElementsInRect = vi.fn(async (rect: { x: number; y: number; width: number; height: number }) => ({
    rect,
    elements: [],
  }));
  const applyStylePreview = vi.fn(async (selector: string) => ({
    applied: true,
    selector,
    diffs: [{ selector, property: 'color' as const, before: 'rgb(0, 0, 0)', after: '#38bdf8' }],
  }));
  const clearStylePreview = vi.fn(async () => ({ cleared: true }));

  const fakeBrowser = {
    isRunning: () => true,
    getActiveTab: () => ({ id: 'tab-1', url: 'https://example.test/', title: 'Example', page: {} }),
    getSessionState: () => makeManagedSession('tab-2'),
    noteUserActivity: vi.fn(),
    newTab,
    switchTab,
    closeTab,
    inspectElementAtPoint,
    inspectElementsInRect,
    applyStylePreview,
    clearStylePreview,
  } as unknown as BrowserService;

  const registry = {
    startAuxiliary: vi.fn(({ runId }: { runId: string }) => ({
      context: { runId },
      cancel: vi.fn(async () => undefined),
    })),
    unregister: vi.fn(),
  };
  const runtime = {
    endRun: vi.fn(async () => undefined),
    snapshotConversation: vi.fn((id: string) => makeSnapshot(id)),
  };
  const adapter = {
    execute: vi.fn(async (input: {
      action: string;
      executeProvider: (signal: AbortSignal, browser: BrowserService) => Promise<{ success: boolean; output: string }>;
    }) => {
      const res = await input.executeProvider(new AbortController().signal, fakeBrowser);
      return { ...res, metadata: { surfaceSessionId: 'surf-1' } };
    }),
  };

  const service = new UserBrowserLinkService(
    registry as never,
    runtime as never,
    adapter as never,
    { getAlive: () => null, snapshot: () => ({ state: 'none', url: null, title: null, reason: null }) } as never,
  );

  return {
    service,
    adapter,
    newTab,
    switchTab,
    closeTab,
    inspectElementAtPoint,
    inspectElementsInRect,
    applyStylePreview,
    clearStylePreview,
  };
}

describe('UserBrowserLinkService Workbench 2.0 (tabs, DOM inspector, style preview)', () => {
  it('supports new, switch, and close tab operations and rejects invalid tab requests', async () => {
    const h = createServiceHarness();

    const created = await h.service.controlTab({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'new',
      url: 'https://example.test/docs',
    });
    expect(h.newTab).toHaveBeenCalledWith('https://example.test/docs', { agentControlled: false });
    expect(created.managedSession.tabs).toHaveLength(2);

    await h.service.controlTab({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'switch',
      tabId: 'tab-2',
    });
    expect(h.switchTab).toHaveBeenCalledWith('tab-2');

    await h.service.controlTab({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'close',
      tabId: 'tab-2',
    });
    expect(h.closeTab).toHaveBeenCalledWith('tab-2');

    h.closeTab.mockClear();
    await expect(h.service.controlTab({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'close',
      tabId: 'tab-agent',
    })).rejects.toThrow('controlled by Neo');
    expect(h.closeTab).not.toHaveBeenCalled();

    await expect(h.service.controlTab({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'switch',
    })).rejects.toThrow('requires tabId');

    await expect(h.service.controlTab({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'new',
      url: 'javascript:alert(1)',
    })).rejects.toThrow('http(s)');
  });

  it('inspects elements by point and rect and routes apply/clear style previews strictly through adapter.execute', async () => {
    const h = createServiceHarness();

    const pointRes = await h.service.inspectElement({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      mode: 'point',
      x: 42,
      y: 84,
    });
    expect(pointRes).toMatchObject({
      mode: 'point',
      element: { selector: 'h1.hero', reactComponentName: 'HeroHeading' },
    });

    // Second read-only inspection reuses the already-bound running browser directly (fast hover path)
    const executeCallsBefore = h.adapter.execute.mock.calls.length;
    const areaRes = await h.service.inspectElement({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      mode: 'rect',
      rect: { x: 10, y: 20, width: 100, height: 60 },
    });
    expect(areaRes).toMatchObject({ mode: 'rect', area: { rect: { x: 10, y: 20, width: 100, height: 60 } } });
    expect(h.adapter.execute.mock.calls.length).toBe(executeCallsBefore);

    // Mutating style previews MUST still route through adapter.execute (ownership/lease/disposal fences)
    const preview = await h.service.applyStylePreview({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'apply',
      selector: 'h1.hero',
      patch: { color: '#38bdf8' },
    });
    expect(preview).toMatchObject({
      action: 'apply',
      result: { applied: true, selector: 'h1.hero' },
    });
    expect(h.adapter.execute.mock.calls.length).toBe(executeCallsBefore + 1);

    const cleared = await h.service.applyStylePreview({
      conversationId: 'conv-1',
      workspace: '/tmp/ws',
      action: 'clear',
      selector: 'h1.hero',
    });
    expect(cleared).toEqual({ action: 'clear', cleared: true });
    expect(h.adapter.execute.mock.calls.length).toBe(executeCallsBefore + 2);
  });

  it('wires controlUserBrowserTab, inspectBrowserElementAtPoint, and applyBrowserStylePreview in workspace IPC with empty workspace fallback', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    } as unknown as IpcMain;
    const h = createServiceHarness();
    registerWorkspaceHandlers(ipcMain, () => null, () => null, () => null, () => h.service);
    const handler = handlers.get(IPC_DOMAINS.WORKSPACE)!;

    const tabRes = await handler({}, {
      action: 'controlUserBrowserTab',
      payload: { conversationId: 'conv-ipc', workspace: '', action: 'new' },
    } satisfies IPCRequest) as { success: boolean };
    expect(tabRes.success).toBe(true);

    const inspectRes = await handler({}, {
      action: 'inspectBrowserElementAtPoint',
      payload: { conversationId: 'conv-ipc', workspace: '', mode: 'point', x: 10, y: 20 },
    } satisfies IPCRequest) as { success: boolean; data: { mode: string; element: { selector: string } } };
    expect(inspectRes.success).toBe(true);
    expect(inspectRes.data.element.selector).toBe('h1.hero');

    const styleRes = await handler({}, {
      action: 'applyBrowserStylePreview',
      payload: { conversationId: 'conv-ipc', workspace: '', action: 'apply', selector: 'h1.hero', patch: { color: '#fff' } },
    } satisfies IPCRequest) as { success: boolean; data: { action: string; result: { applied: boolean } } };
    expect(styleRes.success).toBe(true);
    expect(styleRes.data.result.applied).toBe(true);
  });
});
