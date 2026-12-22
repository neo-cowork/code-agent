import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { Browser, BrowserContext } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserPool } from '../../../../../../src/host/services/infra/browserPool';
import { closeDetachedManagedBrowsers, closeIdleManagedBrowsers } from '../../../../../../src/host/services/infra/browser/closeIdleManagedBrowsers';
import { withManagedBrowserActivity } from '../../../../../../src/host/services/infra/browser/managedBrowserActivity';
import type { SystemChromeCdpLaunchInput } from '../../../../../../src/host/services/infra/browser/browserLaunchHelpers';

import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../../../../src/host/app/applicationRunRegistry';
import {
  getManagedBrowserProviderAdapter,
  managedBrowserServiceKey,
  resetManagedBrowserProviderAdapterForTests,
} from '../../../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import {
  getSurfaceExecutionRuntime,
  resetSurfaceExecutionRuntimeForTests,
} from '../../../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import {
  getUserBrowserLinkService,
  resetUserBrowserLinkServiceForTests,
} from '../../../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import { SURFACE_USER_BROWSER_AGENT_ID } from '../../../../../../src/shared/contract/surfaceExecution';

// Register before idle cleanup can send SIGTERM. 'close' follows all 'exit' listeners.
const children: Array<{ child: ChildProcess; closed: Promise<unknown> }> = [];
let holdLaunch: { started: PromiseWithResolvers<void>; resume: PromiseWithResolvers<void> } | undefined;
const playwrightClose = vi.fn(() => new Promise<void>(() => {}));
const bundledClose = vi.fn<() => Promise<void>>();
vi.mock('../../../../../../src/host/services/infra/browser/browserLaunchHelpers', async (original) => ({
  ...await original<object>(),
  launchPlaywrightBundledBrowser: async () => ({
    browser: null,
    context: {
      addInitScript: async () => {}, route: async () => {}, on: () => {}, close: bundledClose,
      newPage: async () => ({
        setViewportSize: async () => {}, url: () => 'https://example.test/', title: async () => 'Example',
        on: () => {}, isClosed: () => false,
      }),
    } as unknown as BrowserContext,
    executable: process.execPath, missingExecutable: false,
  }),
  launchSystemChromeCdpBrowser: async (input: SystemChromeCdpLaunchInput) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push({ child, closed: once(child, 'close') });
    await once(child, 'spawn');
    input.onProcessStart(child);
    child.once('exit', (code, signal) => input.onProcessExit(child, code, signal));
    if (holdLaunch) {
      holdLaunch.started.resolve();
      await holdLaunch.resume.promise;
    }
    return {
      browser: { close: playwrightClose, isConnected: () => true } as unknown as Browser,
      context: {
        addInitScript: async () => {}, route: async () => {}, close: playwrightClose,
        newPage: async () => ({
          setViewportSize: async () => {}, url: () => 'https://example.test/', title: async () => 'Example',
          on: () => {}, isClosed: () => false,
        }),
      } as unknown as BrowserContext,
      executable: process.execPath, cdpPort: 0,
    };
  },
}));

async function launch(key?: string): Promise<ChildProcess> {
  await browserPool.acquire(key).launch({ provider: 'system-chrome-cdp', mode: 'headless' });
  return children.at(-1)!.child;
}

async function expectTerminated(child: ChildProcess): Promise<void> {
  await vi.waitFor(() => expect(child.signalCode).toBe('SIGTERM'));
}

beforeEach(() => {
  // Keep log assertions local to this test without forwarding child exit logs to Vitest.
  vi.spyOn(console, 'error').mockClear().mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  // Even an empty pool logs "No browser to close" while Vitest is closing onUserConsoleLog.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.unstubAllEnvs();
  for (const { child, closed } of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  browserPool.acquire().setLeaseInUse(false);
  await browserPool.acquire().close();
  for (const key of browserPool.listAgents()) await browserPool.releaseAgent(key);
  playwrightClose.mockClear();
});

describe('closeIdleManagedBrowsers production pool and lease guards', () => {
  it('terminates default and named idle processes including kept pages, without Playwright close or unrelated kills', async () => {
    const personal = await launch();
    const named = await launch('idle-result');
    browserPool.setKept('idle-result', true);
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push({ child: unrelated, closed: once(unrelated, 'close') });
    const log = vi.mocked(console.error).mockClear();
    expect(closeIdleManagedBrowsers('shell-exit-resident')).toEqual({ closed: 2, skipped: [] });
    await Promise.all([expectTerminated(personal), expectTerminated(named)]);
    expect(unrelated.exitCode).toBeNull();
    expect(unrelated.signalCode).toBeNull();
    expect(playwrightClose).not.toHaveBeenCalled();
    expect(browserPool.hasAgent('idle-result')).toBe(true);
    const lines = log.mock.calls.filter((args) => args.some((arg) => String(arg).includes('[managed-browser.idle-close]')));
    expect(lines).toHaveLength(1);
    expect(lines[0].join(' ')).toContain('closed=2 skipped-because-in-use=0');
  });

  it('protects the default lease and named leases, then closes them after they become idle', async () => {
    const personal = await launch();
    const named = await launch('busy');
    browserPool.acquire().setLeaseInUse(true);
    browserPool.acquire('busy').setLeaseInUse(true);
    const log = vi.mocked(console.error).mockClear();
    expect(closeIdleManagedBrowsers('shutdown')).toEqual({
      closed: 0,
      skipped: [
        { key: '__default__', reason: 'lease', guards: ['lease'], bindingKinds: [] },
        { key: 'busy', reason: 'lease', guards: ['lease'], bindingKinds: [] },
      ],
    });
    expect(personal.signalCode).toBeNull();
    expect(named.signalCode).toBeNull();
    expect(log.mock.calls.flat().join(' ')).toContain('skipped-because-in-use=2');
    expect(log.mock.calls.flat().join(' ')).toContain('"key":"busy","reason":"lease"');
    browserPool.acquire().setLeaseInUse(false);
    browserPool.acquire('busy').setLeaseInUse(false);
    expect(closeIdleManagedBrowsers('residency-idle').closed).toBe(2);
    await Promise.all([expectTerminated(personal), expectTerminated(named)]);
  });

  it('also respects pool occupancy even if the service lease flag is clear', async () => {
    const named = await launch('pool-busy');
    browserPool.setInUse('pool-busy', true);
    const log = vi.mocked(console.error).mockClear();
    expect(closeIdleManagedBrowsers('shutdown').skipped).toContainEqual({
      key: 'pool-busy', reason: 'pool-in-use', guards: ['pool-in-use'],
    });
    expect(log.mock.calls.flat().join(' ')).toContain('"key":"pool-busy","reason":"pool-in-use"');
    expect(named.signalCode).toBeNull();
    browserPool.setInUse('pool-busy', false);
    expect(closeIdleManagedBrowsers('residency-idle').closed).toBe(1);
    await expectTerminated(named);
  });

  it('identifies transient browser activity in the result and log', async () => {
    const child = await launch('preparing');
    const log = vi.mocked(console.error).mockClear();
    await withManagedBrowserActivity(browserPool.acquire('preparing'), async () => {
      expect(closeIdleManagedBrowsers('shutdown').skipped).toContainEqual({
        key: 'preparing', reason: 'activity', guards: ['activity'],
      });
      expect(log.mock.calls.flat().join(' ')).toContain('"key":"preparing","reason":"activity"');
      expect(child.signalCode).toBeNull();
    });
    expect(closeIdleManagedBrowsers('residency-idle').closed).toBe(1);
    await expectTerminated(child);
  });

  it('works on Windows without a sh watchdog and reports missing/dead processes on repeated calls', async () => {
    const personal = await launch();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      expect(closeIdleManagedBrowsers('shutdown').closed).toBe(1);
      await expectTerminated(personal);
      const log = vi.mocked(console.error).mockClear();
      expect(closeIdleManagedBrowsers('shutdown')).toEqual({
        closed: 0, skipped: [{ key: '__default__', reason: 'no-managed-process' }],
      });
      expect(log.mock.calls.flat().join(' ')).toContain('closed=0 skipped-because-in-use=0');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe('detached shell with shared production browser bindings', () => {
  const workspace = process.cwd();
  const url = 'https://example.test/';

  beforeEach(() => {
    resetUserBrowserLinkServiceForTests();
    resetManagedBrowserProviderAdapterForTests();
    resetSurfaceExecutionRuntimeForTests();
    resetApplicationRunRegistryForTests();
  });

  async function launchWithFailingFirstBrowser() {
    await launch();
    const other = await launch('other');
    vi.spyOn(browserPool.acquire(), 'terminateIdleManagedProcess').mockImplementationOnce(() => {
      throw new Error('termination failed');
    });
    return other;
  }

  it('continues detached cleanup after a browser throws', async () => {
    const other = await launchWithFailingFirstBrowser();
    await expect(closeDetachedManagedBrowsers('residency-idle')).resolves.toEqual({
      closed: 1, skipped: [{ key: '__default__', reason: 'close-failed' }],
    });
    await expectTerminated(other);
  });

  it('warns and closes idle browsers after panel release rejects', async () => {
    const idle = await launch();
    vi.spyOn(getUserBrowserLinkService(), 'endAll').mockRejectedValueOnce(new Error('panel release failed'));
    await expect(closeDetachedManagedBrowsers('shell-exit-resident')).resolves.toEqual({ closed: 1, skipped: [] });
    await expectTerminated(idle);
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toMatch(/WARN.*Failed to release browser panels/);
  });

  it('continues synchronous shutdown after a browser throws', async () => {
    const other = await launchWithFailingFirstBrowser();
    expect(closeIdleManagedBrowsers('shutdown')).toEqual({
      closed: 1, skipped: [{ key: '__default__', reason: 'close-failed' }],
    });
    await expectTerminated(other);
  });

  async function shareKeptBrowser(conversationId: string) {
    const identity = { conversationId, runId: `run-${conversationId}`, agentId: 'browser-agent' };
    const registry = getApplicationRunRegistry();
    const adapter = getManagedBrowserProviderAdapter();
    const runtime = getSurfaceExecutionRuntime();
    const links = getUserBrowserLinkService();
    registry.start({ runId: identity.runId, sessionId: conversationId, workspace });
    const key = managedBrowserServiceKey(identity);
    const service = browserPool.acquire(key);
    await service.ensureSession('about:blank', { provider: 'system-chrome-cdp', mode: 'headless', profileMode: 'isolated' });
    const child = children.at(-1)!.child;
    const snapshot = {
      snapshotId: 'example', tabId: service.getActiveTab()!.id, url,
      title: 'Example', capturedAtMs: Date.now(), headings: [], interactiveElements: [],
    };
    vi.spyOn(service, 'getDomSnapshot').mockResolvedValue(snapshot);
    vi.spyOn(service, 'getPageHTML').mockResolvedValue('<title>Example</title>');
    vi.spyOn(service, 'exportStorageState').mockRejectedValue(new Error('no login state in fixture'));
    const operation = await adapter.execute({
      identity,
      operationId: `observe-${conversationId}`,
      action: 'get_dom_snapshot',
      params: { action: 'get_dom_snapshot' },
      executeProvider: async () => ({ success: true, metadata: { domSnapshot: snapshot } }),
    });
    expect(operation.success).toBe(true);
    expect(adapter.markResultPageKept(identity, { url, title: 'Example' })).toEqual({ ok: true, serviceKey: key });
    const panel = await links.adopt({ conversationId, workspace });
    expect(adapter.getBinding({ conversationId, runId: panel.runId, agentId: SURFACE_USER_BROWSER_AGENT_ID })?.serviceKey).toBe(key);

    async function endAgent() {
      await runtime.endRun(identity);
      registry.unregister(identity.runId);
    }
    return { child, key, endAgent, links, service };
  }

  it('awaits bundled Chromium closure on shell exit after releasing the panel lease', async () => {
    vi.stubEnv('CODE_AGENT_BROWSER_PROVIDER', 'playwright-bundled');
    const closeStarted = Promise.withResolvers<void>();
    const finishClose = Promise.withResolvers<void>();
    bundledClose.mockImplementation(() => {
      closeStarted.resolve();
      return finishClose.promise;
    });

    const service = browserPool.acquire();
    vi.spyOn(service, 'navigate').mockResolvedValue(undefined);
    vi.spyOn(service, 'getDomSnapshot').mockImplementation(async () => ({
      snapshotId: 'bundled', tabId: service.getActiveTab()!.id, url,
      title: 'Example', capturedAtMs: Date.now(), headings: [], interactiveElements: [],
    }));
    await getUserBrowserLinkService().open({ conversationId: 'bundled-panel', workspace, url });
    expect(service.isLeaseInUse()).toBe(true);

    const detached = closeDetachedManagedBrowsers('shell-exit-resident');
    try {
      expect(await Promise.race([closeStarted.promise.then(() => 'closing'), detached.then(() => 'finished')]))
        .toBe('closing');
      expect(service.isLeaseInUse()).toBe(false);

      const residency = closeDetachedManagedBrowsers('residency-idle');
      const completed = vi.fn();
      void residency.then(completed);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(completed).not.toHaveBeenCalled();
      expect(bundledClose).toHaveBeenCalledOnce();

      finishClose.resolve();
      expect((await detached).closed).toBe(1);
      await residency;
      expect(service.isRunning()).toBe(false);
    } finally {
      finishClose.resolve();
      await detached;
      bundledClose.mockResolvedValue(undefined);
    }
  });

  it('holds daemon residency until panel browser startup settles after shell exit', async () => {
    vi.stubEnv('CODE_AGENT_BROWSER_PROVIDER', 'system-chrome-cdp');
    holdLaunch = { started: Promise.withResolvers(), resume: Promise.withResolvers() };
    const registry = getApplicationRunRegistry();
    const links = getUserBrowserLinkService();
    const opening = links.open({ conversationId: 'panel-starting', workspace, url });
    const cancelledOpening = expect(opening).rejects.toThrow();
    await holdLaunch.started.promise;

    const child = children.at(-1)!.child;
    const duringIdleTransition = vi.fn(() => expect(registry.size).toBe(0));
    registry.onIdleTransition(duringIdleTransition);
    const detached = closeDetachedManagedBrowsers('shell-exit-resident');
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(registry.size).toBe(1);
      expect(registry.last()?.cancellationRequested).toBe(true);
      expect(duringIdleTransition).not.toHaveBeenCalled();
      expect(child.signalCode).toBeNull();
    } finally {
      holdLaunch.resume.resolve();
      holdLaunch = undefined;
      await cancelledOpening;
    }

    expect((await detached).closed).toBe(1);
    expect(duringIdleTransition).toHaveBeenCalledOnce();
    await expectTerminated(child);
  });

  it('keeps the panel hold after the agent ends, then closes Chrome on shell exit', async () => {
    const { child, key, endAgent, links } = await shareKeptBrowser('idle-with-panel');
    await endAgent();

    const log = vi.mocked(console.error).mockClear();
    expect(closeIdleManagedBrowsers('shell-exit-resident').skipped).toContainEqual({
      key, reason: 'pool-in-use', guards: ['pool-in-use', 'lease'], bindingKinds: ['panel'],
    });
    expect(log.mock.calls.flat().join(' ')).toContain('"bindingKinds":["panel"]');
    expect(child.signalCode).toBeNull();

    expect((await closeDetachedManagedBrowsers('shell-exit-resident')).closed).toBe(1);
    await expectTerminated(child);
    expect(links.keptState('idle-with-panel', { includeSnapshot: true })).toMatchObject({
      state: 'closed', reopenMode: 'snapshot', snapshotHtml: '<title>Example</title>',
    });
  });

  it('protects an agent sharing the same browser through panel cleanup, then closes Chrome on idle', async () => {
    const { child, key, endAgent, links, service } = await shareKeptBrowser('busy-with-panel');
    const navigation = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    vi.spyOn(service, 'navigate').mockImplementation(() => {
      started.resolve();
      return navigation.promise;
    });
    const pending = links.open({ conversationId: 'busy-with-panel', workspace, url }).catch(() => undefined);
    await started.promise;
    try {
      const result = await closeDetachedManagedBrowsers('shell-exit-resident');
      expect(result.closed).toBe(0);
      expect(result.skipped).toContainEqual({
        key, reason: 'pool-in-use', guards: ['pool-in-use', 'lease'], bindingKinds: ['agent'],
      });
      expect(child.signalCode).toBeNull();
      expect(playwrightClose).not.toHaveBeenCalled();
    } finally {
      navigation.resolve();
      await pending;
    }

    await endAgent();
    expect((await closeDetachedManagedBrowsers('residency-idle')).closed).toBe(1);
    await expectTerminated(child);
  });
});
