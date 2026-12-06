// N-FIX-BROWSER-WAIT-FOR-USER-RESUME-W2-FU1-FU1: a page that logs in by script rewrites document.title
// without a load event. list_tabs, the wait_for_user park record and the run-end refresh must report the
// title the page shows now; the stale cached login title made a continue task reload the kept page.
// Real BrowserService + real adapter / runtime / KeptBrowserRegistry; only the Chrome page is fake.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserService } from '../../../../src/host/services/infra/browserService';
import { refreshBrowserTabLiveTitle } from '../../../../src/host/services/infra/browser/tabHistoryMetadata';
import type { BrowserTab } from '../../../../src/host/services/infra/browser/types';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import { SurfaceExecutionRuntime, type SurfaceRuntimeIdentityV1 } from '../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import { KeptBrowserRegistry } from '../../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import type { BrowserResumeStateStore } from '../../../../src/host/services/surfaceExecution/BrowserResumeStateStore';
import { browserActionTool } from '../../../../src/host/tools/vision/browserAction';
import type { ToolContext } from '../../../../src/host/tools/types';
import { BROWSER_TIMEOUTS } from '../../../../src/shared/constants/timeouts';

const holder = vi.hoisted(() => ({ adapter: null as unknown, runtime: null as unknown, keptRegistry: null as unknown }));
vi.mock('../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter', async (original) => ({
  ...(await original<typeof import('../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter')>()),
  getManagedBrowserProviderAdapter: () => holder.adapter,
}));
vi.mock('../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', async (original) => ({
  ...(await original<typeof import('../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime')>()),
  getSurfaceExecutionRuntime: () => holder.runtime,
}));
vi.mock('../../../../src/host/services/surfaceExecution/keptBrowserRegistry', async (original) => ({
  ...(await original<typeof import('../../../../src/host/services/surfaceExecution/keptBrowserRegistry')>()),
  getKeptBrowserRegistry: () => holder.keptRegistry,
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => undefined }),
}));
const poolMocks = vi.hoisted(() => ({ setInUse: vi.fn(), setKept: vi.fn(), releaseAgent: vi.fn(async () => undefined), releaseUnusedService: vi.fn(async () => undefined) }));
vi.mock('../../../../src/host/services/infra/browserPool', async (importActual) => {
  const actual = await importActual<typeof import('../../../../src/host/services/infra/browserPool')>();
  return { ...actual, browserPool: poolMocks as unknown as typeof actual.browserPool };
});

const LOGIN_TITLE = 'Dongqiao Library - Login';
const WEST_TITLE = '东桥图书馆 · 西馆本周值班';
const URL = 'http://127.0.0.1:61754/late';

function liveBrowser() {
  const live = { title: LOGIN_TITLE, url: URL, failTitle: false };
  const page = {
    title: vi.fn(async () => {
      if (live.failTitle) throw new Error('Target page, context or browser has been closed');
      return live.title;
    }),
    url: () => live.url,
    isClosed: () => false,
  };
  // Cached the way BrowserService.newTab / the load handler leave it: the login page.
  const tab = { id: 'tab-1', page, url: URL, title: LOGIN_TITLE };
  const service = new BrowserService('live-title-test');
  Reflect.set(service, 'browser', { isConnected: () => true });
  Reflect.set(service, 'context', { pages: () => [page] });
  Reflect.set(service, 'tabs', new Map([[tab.id, tab]]));
  Reflect.set(service, 'activeTabId', tab.id);
  vi.spyOn(service, 'ensureSession').mockImplementation(async () => service.getSessionState());
  // The adapter's post-action observation needs a CDP DOM capture the fake page cannot give.
  vi.spyOn(service, 'getDomSnapshot').mockImplementation(async () => ({
    snapshotId: 'snapshot-1', tabId: tab.id, capturedAtMs: Date.now(), url: live.url, title: live.title,
    headings: [], interactiveElements: [],
  }));
  const navigate = vi.spyOn(service, 'navigate').mockResolvedValue(undefined);
  const reload = vi.spyOn(service, 'reload').mockResolvedValue(undefined);
  const close = vi.spyOn(service, 'close').mockResolvedValue(undefined);
  const warn = vi.spyOn(service.logger, 'log');
  return { service, live, page, navigate, reload, close, warn };
}

function harness() {
  const registry = new RunRegistry();
  registry.start({ runId: 'run-a', sessionId: 'conversation-l', workspace: process.cwd() });
  const runtime = new SurfaceExecutionRuntime({ runRegistry: registry });
  const browser = liveBrowser();
  const keptRegistry = new KeptBrowserRegistry({ setKept: poolMocks.setKept, releaseAgent: poolMocks.releaseAgent });
  const resume: BrowserResumeStateStore = {
    exportForConversation: vi.fn(async () => '/x'), importForConversation: vi.fn(async () => false),
    clearConversation: vi.fn(async () => undefined), activateConversation: vi.fn(),
  };
  const release = vi.fn(async () => undefined);
  const adapter = new ManagedBrowserProviderAdapter(runtime, () => browser.service, release, resume, undefined, keptRegistry);
  Object.assign(holder, { adapter, runtime, keptRegistry });
  const idA: SurfaceRuntimeIdentityV1 = { conversationId: 'conversation-l', runId: 'run-a', agentId: 'agent-a' };
  const open = () => adapter.execute({
    identity: idA, operationId: 'open', action: 'navigate', params: { action: 'navigate' },
    async executeProvider() { return { success: true, output: 'ok' }; },
  });
  const ctx = (toolCallId: string) => ({
    ...idA, sessionId: 'conversation-l', currentToolCallId: toolCallId, workingDirectory: process.cwd(),
    requestPermission: vi.fn(async () => true),
  } as unknown as ToolContext);
  return { runtime, browser, keptRegistry, idA, open, ctx };
}

afterEach(() => {
  delete process.env.CODE_AGENT_BROWSER_WAIT_FOR_USER_MS;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Neo reports the title the page shows now, not the one cached at load', () => {
  it('list_tabs shows the page after an in-page login, so the model has no reason to reload', async () => {
    const h = harness();
    await h.open();
    h.browser.live.title = WEST_TITLE; // the page's own script logged in: no load event, no navigation

    const result = await browserActionTool.execute({ action: 'list_tabs' }, h.ctx('tc-list'));

    expect(result.success).toBe(true);
    expect(result.output).toContain(`tab-1: ${WEST_TITLE} (${URL})`);
    expect(result.output).not.toContain(LOGIN_TITLE);
    expect(h.browser.navigate).not.toHaveBeenCalled();
    expect(h.browser.reload).not.toHaveBeenCalled();
  });

  it('a timed-out wait_for_user parks the live title, and the run-end refresh keeps it live', async () => {
    process.env.CODE_AGENT_BROWSER_WAIT_FOR_USER_MS = '150';
    const h = harness();
    await h.open();
    h.browser.live.title = WEST_TITLE;

    const result = await browserActionTool.execute({ action: 'wait_for_user', reason: '请在页面上登录' }, h.ctx('tc-wait'));

    expect(result.metadata).toMatchObject({ code: 'WAIT_FOR_USER_TIMEOUT', windowParked: true });
    // KeptBrowserRegistry is what foregroundDenialHandoff quotes as "Neo kept its browser window open for them on <title>".
    expect(h.keptRegistry.getParkedAlive('conversation-l')).toMatchObject({ parkedForUser: true, url: URL, title: WEST_TITLE });

    h.browser.live.title = '东桥图书馆 · 西馆本周值班（已切换）';
    await h.runtime.endRun(h.idA);
    expect(h.keptRegistry.getParkedAlive('conversation-l')?.title).toBe('东桥图书馆 · 西馆本周值班（已切换）');
    expect(h.browser.close).not.toHaveBeenCalled();
  });

  it('keep_result_page records the live title', async () => {
    const h = harness();
    await h.open();
    h.browser.live.title = WEST_TITLE;

    const result = await browserActionTool.execute({ action: 'keep_result_page' }, h.ctx('tc-keep'));

    expect(result.success).toBe(true);
    expect(result.output).toContain(`Result page kept for the user: ${WEST_TITLE} (${URL})`);
    expect(h.keptRegistry.snapshot('conversation-l')).toMatchObject({ state: 'kept', url: URL, title: WEST_TITLE });
  });

  it('a failed title read keeps the cached title and logs why', async () => {
    const h = harness();
    await h.open();
    h.browser.live.failTitle = true;

    const result = await browserActionTool.execute({ action: 'list_tabs' }, h.ctx('tc-fail'));

    expect(result.success).toBe(true);
    expect(result.output).toContain(`tab-1: ${LOGIN_TITLE} (${URL})`);
    expect(h.browser.warn).toHaveBeenCalledWith(
      'WARN',
      'Live tab title read failed, keeping cached title (tab-1): Target page, context or browser has been closed',
    );
  });
});

describe('refreshBrowserTabLiveTitle', () => {
  it('gives up on a hung page after the timeout and keeps the cached title', async () => {
    vi.useFakeTimers();
    const tab = {
      id: 'tab-1', url: URL, title: LOGIN_TITLE,
      page: { url: () => URL, title: () => new Promise<string>(() => undefined) },
    } as unknown as BrowserTab;

    const pending = refreshBrowserTabLiveTitle(tab, BROWSER_TIMEOUTS.WAIT_SELECTOR);
    await vi.advanceTimersByTimeAsync(BROWSER_TIMEOUTS.WAIT_SELECTOR);

    await expect(pending).resolves.toBe(`page title read timed out after ${BROWSER_TIMEOUTS.WAIT_SELECTOR}ms`);
    expect(tab.title).toBe(LOGIN_TITLE);
  });
});
