import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

const chrome = vi.hoisted(() => ({ launch: vi.fn() }));

vi.mock('../../../src/host/runtime/playwrightRuntime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/runtime/playwrightRuntime')>(),
  loadPlaywright: async () => ({
    ok: true,
    module: { chromium: { launchPersistentContext: chrome.launch } },
  }),
}));

const url = 'http://127.0.0.1:12345/login';
const serviceKey = 'parked-login';
const conversationId = 'portal-conversation';

function stubChromeProcess() {
  let connected = true;
  let pageUrl = 'about:blank';
  const context = Object.assign(new EventEmitter(), {
    addInitScript: async () => undefined,
    route: async () => undefined,
    browser: () => ({ isConnected: () => connected, close: async () => undefined }),
    close: async () => {
      connected = false;
      context.emit('close');
    },
    newPage: async () => Object.assign(new EventEmitter(), {
      setViewportSize: async () => undefined,
      url: () => pageUrl,
      goto: async (target: string) => { pageUrl = target; },
      isClosed: () => !connected,
      title: async () => 'Purchasing portal',
      context: () => context,
    }),
    newCDPSession: async () => ({
      send: async () => ({ documents: [], strings: [] }),
      detach: async () => undefined,
    }),
  });
  chrome.launch.mockResolvedValue(context);
}

const dataDir = mkdtempSync(join(tmpdir(), 'neo-desktop-browser-close-'));
beforeAll(() => {
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  vi.stubEnv('CODE_AGENT_BROWSER_PROVIDER', 'playwright-bundled');
}, 60_000);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

it.each([
  { label: 'parked pool entry', adopted: false },
  { label: 'adopted user binding', adopted: true },
])('closeManagedBrowserSession closes the displayed $label', async ({ adopted }) => {
  stubChromeProcess();

  const { browserPool } = await import('../../../src/host/services/infra/browserPool');
  const { browserService } = await import('../../../src/host/services/infra/browserService');
  const { getKeptBrowserRegistry } = await import('../../../src/host/services/surfaceExecution/keptBrowserRegistry');
  const { getManagedBrowserProviderAdapter } = await import('../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter');
  const { getUserBrowserLinkService } = await import('../../../src/host/services/surfaceExecution/UserBrowserLinkService');
  const { registerDesktopHandlers } = await import('../../../src/host/ipc/desktop.ipc');

  const handlers = new Map<string, (event: unknown, request: IPCRequest) => Promise<IPCResponse>>();
  registerDesktopHandlers({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never);
  const call = (action: string, session = conversationId) => handlers.get(IPC_DOMAINS.DESKTOP)!(
    null, { action, payload: { conversationId: session } } as IPCRequest,
  );

  const parked = browserPool.acquire(serviceKey);
  const registry = getKeptBrowserRegistry();
  const adapter = getManagedBrowserProviderAdapter();
  const links = getUserBrowserLinkService();
  try {
    await parked.launch({ mode: 'headless', profileMode: 'isolated' });
    await parked.newTab(url);
    registry.register({ conversationId, serviceKey, url, title: 'Purchasing portal', browserService: parked, reason: 'takeover' });
    if (adopted) {
      await links.adopt({ conversationId, workspace: dataDir });
      expect(adapter.getLeaseBindingKinds(parked)).toEqual(['panel']);
    } else {
      expect(adapter.getLeaseBindingKinds(parked)).toEqual([]);
      expect(await call('getManagedBrowserSession', 'another-conversation')).toMatchObject({
        success: true, data: { running: false, lease: null },
      });
    }

    const before = await call('getManagedBrowserSession');
    expect(before).toMatchObject({ success: true, data: { running: true, activeTab: { url }, lease: { status: 'active' } } });
    const initialDefaultLog = browserService.logger.getLogsAsString();
    const closed = await call('closeManagedBrowserSession');
    expect(parked.isRunning()).toBe(false);
    expect(parked.getSessionState().lease).toMatchObject({ status: 'released' });
    expect(registry.get(conversationId)?.state).toBe('closed');
    expect(browserPool.hasAgent(serviceKey)).toBe(false);
    expect(adapter.getLeaseBindingKinds(parked)).toEqual([]);
    expect(closed).toMatchObject({ success: true, data: { running: false, lease: null } });
    expect(await call('getManagedBrowserSession')).toEqual(closed);
    expect(browserService.logger.getLogsAsString().slice(initialDefaultLog.length)).not.toContain('No browser to close');
    expect(parked.logger.getLogsAsString()).not.toContain('No browser to close');
  } finally {
    await links.end(conversationId);
    await browserPool.releaseAgent(serviceKey);
  }
}, 90_000);
