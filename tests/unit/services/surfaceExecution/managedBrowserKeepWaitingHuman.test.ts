import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserService } from '../../../../src/host/services/infra/browserService';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import {
  SurfaceExecutionRuntime,
  type SurfaceRuntimeIdentityV1,
} from '../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import { waitingHumanModelGuidance } from '../../../../src/host/services/surfaceExecution/browserHumanTakeoverWait';
import type { BrowserResumeStateStore } from '../../../../src/host/services/surfaceExecution/BrowserResumeStateStore';
import type {
  SurfaceExecutionErrorV1,
  SurfaceExecutionEventV1,
} from '../../../../src/shared/contract/surfaceExecution';

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => undefined }),
}));

function createFakeBrowser(url = 'https://portal.example.test/login') {
  let running = false;
  let snapshotSeq = 0;
  const getDomSnapshot = vi.fn(async () => {
    snapshotSeq += 1;
    return {
      snapshotId: `snapshot-${snapshotSeq}`,
      tabId: 'tab-1',
      capturedAtMs: Date.now(),
      url,
      title: 'Purchasing Portal Login',
      headings: [],
      interactiveElements: [],
    };
  });
  const service = {
    ensureSession: vi.fn(async () => {
      running = true;
      return {};
    }),
    isRunning: () => running,
    isProcessAlive: () => running,
    getActiveTab: () => (running ? { id: 'tab-1', url, title: 'Purchasing Portal Login' } : null),
    getLiveTabUrl: () => url,
    getSessionState: () => ({
      sessionId: 'waiting-human-keep-session',
      profileId: 'isolated-profile',
      provider: 'system-chrome-cdp',
      running,
      tabCount: running ? 1 : 0,
      lease: running
        ? {
            leaseId: 'lease-1',
            owner: 'managed-browser',
            acquiredAtMs: 1,
            lastHeartbeatAtMs: 1,
            expiresAtMs: Number.MAX_SAFE_INTEGER,
            ttlMs: 1_800_000,
            status: 'active' as const,
          }
        : null,
      activeTab: running
        ? { id: 'tab-1', url, title: 'Purchasing Portal Login', canGoBack: false, canGoForward: false }
        : null,
    }),
    onSessionChanged: () => () => undefined,
    getDomSnapshot,
    exportStorageState: vi.fn(async () => ({ path: '/tmp/noop-state.json', accountState: {} })),
    close: vi.fn(async () => {
      running = false;
    }),
    setLeaseInUse: vi.fn(),
  };
  return { service: service as unknown as BrowserService, getDomSnapshot };
}

function createHarness() {
  const registry = new RunRegistry();
  registry.start({ runId: 'run-keep-wait', sessionId: 'conv-keep-wait', workspace: process.cwd() });
  const runtime = new SurfaceExecutionRuntime({ runRegistry: registry });
  const emittedEvents: SurfaceExecutionEventV1[] = [];
  const identity: SurfaceRuntimeIdentityV1 = {
    conversationId: 'conv-keep-wait',
    runId: 'run-keep-wait',
    agentId: 'agent-keep-wait',
    emitSurfaceEvent: (event) => {
      emittedEvents.push(event);
    },
  };
  const fake = createFakeBrowser();
  const resumeStore: BrowserResumeStateStore = {
    exportForConversation: vi.fn(async () => '/tmp/noop-state.json'),
    importForConversation: vi.fn(async () => false),
    clearConversation: vi.fn(async () => undefined),
    activateConversation: vi.fn(),
  };
  const adapter = new ManagedBrowserProviderAdapter(
    runtime,
    () => fake.service,
    vi.fn(async () => undefined),
    resumeStore,
    { error: vi.fn() },
  );

  const prep = async () => {
    const result = await adapter.execute({
      identity,
      operationId: 'prep-snapshot',
      action: 'get_dom_snapshot',
      params: { action: 'get_dom_snapshot' },
      executeProvider: async (_signal, browser) => ({
        success: true,
        metadata: { domSnapshot: await browser.getDomSnapshot() },
      }),
    });
    const session = (result.metadata as { surfaceExecutionSessionV1: { sessionId: string } }).surfaceExecutionSessionV1;
    return {
      sessionId: session.sessionId,
      subject: { sessionId: session.sessionId, runId: identity.runId, agentId: identity.agentId },
    };
  };

  return { runtime, identity, fake, adapter, prep, emittedEvents };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ManagedBrowserProviderAdapter keep_result_page while waiting_human', () => {
  it(
    'returns SURFACE_SESSION_BUSY in < 2 s without dispatching provider or refreshing stale observation',
    async () => {
      const h = createHarness();
      const { sessionId, subject } = await h.prep();
      await h.runtime.control(subject, 'takeover', {
        reason: 'Sign-in needs you: this site is not allowed for the secret',
      });
      expect(h.runtime.sessions.requireOwned(sessionId, subject).state).toBe('waiting_human');

      const snapshotsBeforeKeep = h.fake.getDomSnapshot.mock.calls.length;
      const realNow = Date.now.bind(Date);
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000);

      const dispatchKeep = vi.fn(async () => ({ success: true, output: 'kept' }));
      const startedAt = performance.now();
      const result = await h.adapter.execute({
        identity: h.identity,
        operationId: 'keep-while-waiting',
        action: 'keep_result_page',
        params: { action: 'keep_result_page' },
        executeProvider: dispatchKeep,
      });
      const elapsedMs = performance.now() - startedAt;

      expect(elapsedMs).toBeLessThan(2_000);
      expect(result.success).toBe(false);
      expect(dispatchKeep).not.toHaveBeenCalled();
      expect(h.fake.getDomSnapshot.mock.calls.length).toBe(snapshotsBeforeKeep);

      const surfaceError = result.metadata?.surfaceExecutionErrorV1 as SurfaceExecutionErrorV1 | undefined;
      expect(surfaceError?.code).toBe('SURFACE_SESSION_BUSY');
      expect(result.error).toContain('Browser Surface session cannot start an operation while waiting_human.');
      expect(result.error).toContain(waitingHumanModelGuidance('browser'));

      const summaries = h.emittedEvents.map((event) => event.userSummary);
      expect(summaries.some((text) => text.includes('Refreshed a stale managed browser observation'))).toBe(false);
    },
    3_000,
  );

  it('keeps waiting on a non-keep mutation while waiting_human until takeover is released', async () => {
    const h = createHarness();
    const { sessionId, subject } = await h.prep();
    await h.runtime.control(subject, 'takeover', {
      reason: 'Sign-in needs you: this site is not allowed for the secret',
    });
    expect(h.runtime.sessions.requireOwned(sessionId, subject).state).toBe('waiting_human');

    const dispatchNavigate = vi.fn(async () => ({ success: true, output: 'navigated' }));
    let settled = false;
    const pending = h.adapter
      .execute({
        identity: h.identity,
        operationId: 'navigate-while-waiting',
        action: 'navigate',
        params: { action: 'navigate', url: 'https://portal.example.test/dashboard' },
        executeProvider: dispatchNavigate,
      })
      .then((res) => {
        settled = true;
        return res;
      });

    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(settled).toBe(false);
    expect(dispatchNavigate).not.toHaveBeenCalled();

    await h.runtime.control(subject, 'resume');
    const result = await pending;
    expect(result.success).toBe(true);
    expect(dispatchNavigate).toHaveBeenCalledTimes(1);
  });
});
