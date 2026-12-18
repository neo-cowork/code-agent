// Evidence class: hermetic-protocol（生产 MCPClient.connect/waitForPendingOAuthAuthorization + 真实 OAuthCoordinator；
// 只替换 coordinator 的既有 timeoutMs 选项、App 内同意框与系统浏览器）。
import http from 'node:http';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startFakeOAuthMcpServer, type FakeOAuthMcpServer } from './fakeOAuthMcpServer';
import {
  beginFakeOAuthBrowserCase,
  openFakeOAuthAuthorizationPage,
  queueFakeOAuthBrowserBehavior,
  waitForFakeOAuthBrowserCompletion,
  waitForFakeOAuthBrowserOpen,
} from './fakeOAuthBrowser';

const TEST_OAUTH_TIMEOUT_MS = 500;
const BROWSER_OPEN_BOUND_MS = 1_000;
const BROWSER_COMPLETION_BOUND_MS = 2_000;
const EVIDENCE = process.env.MCP_REAUTH_RAW_OUT ?? '/dev/null';

const storage = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    get: (key: string) => values.get(key),
    set: (key: string, value: string) => { values.set(key, value); },
    delete: (key: string) => { values.delete(key); },
  };
});
const coordinatorControl = vi.hoisted(() => ({
  current: undefined as import('../../../src/host/mcp/mcpOAuthCoordinator').McpOAuthCoordinator | undefined,
}));

vi.mock('../../../src/host/services/core/secureStorage', () => ({ getSecureStorage: () => storage }));
vi.mock('../../../src/host/mcp/mcpOAuthConsent', () => ({
  requestMcpOAuthConsent: vi.fn(async () => ({ granted: true })),
}));
vi.mock('../../../src/host/platform/nativeShell', () => ({
  openExternal: vi.fn(async (url: string) => {
    await openFakeOAuthAuthorizationPage(url);
  }),
}));
vi.mock('../../../src/host/mcp/mcpOAuthCoordinator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/mcp/mcpOAuthCoordinator')>();
  return {
    ...actual,
    getMcpOAuthCoordinator: () => {
      coordinatorControl.current ??= new actual.McpOAuthCoordinator({ timeoutMs: TEST_OAUTH_TIMEOUT_MS });
      return coordinatorControl.current;
    },
  };
});

import { MCPClient } from '../../../src/host/mcp/mcpClient';
import { getMcpOAuthCoordinator, MCP_OAUTH_FLOW_TIMEOUT_MS } from '../../../src/host/mcp/mcpOAuthCoordinator';
import { isOAuthAuthorizationRequiredError } from '../../../src/host/mcp/mcpErrors';

type ConnectConfig = Parameters<MCPClient['connect']>[0];

let fake: FakeOAuthMcpServer;
let caseSequence = 0;
const clients: MCPClient[] = [];

beforeAll(async () => { fake = await startFakeOAuthMcpServer(); });
afterAll(async () => { await fake.close(); });
afterEach(async () => {
  getMcpOAuthCoordinator().cancelAll();
  for (const client of clients.splice(0)) {
    await client.disconnectAll().catch(() => undefined);
  }
});

function appendRaw(label: string, value: unknown): void {
  fs.appendFileSync(EVIDENCE, `${label}: ${JSON.stringify(value)}\n`);
}

async function connectExpectingAuthorization(client: MCPClient, config: ConnectConfig): Promise<void> {
  try {
    await client.connect(config);
  } catch (error) {
    if (isOAuthAuthorizationRequiredError(error)) return;
    throw error;
  }
  throw new Error('MCP connect unexpectedly succeeded before OAuth authorization completed');
}

function probeLoopback(url: string): Promise<'responded' | 'refused'> {
  return new Promise((resolve) => {
    const request = http.get(url, (response) => {
      response.resume();
      response.on('end', () => resolve('responded'));
    });
    request.on('error', (error) => {
      resolve((error as NodeJS.ErrnoException).code?.startsWith('ECONN') ? 'refused' : 'responded');
    });
  });
}

async function waitForLoopbackClosed(url: string, boundMs: number): Promise<boolean> {
  const deadline = Date.now() + boundMs;
  for (;;) {
    if (await probeLoopback(url) === 'refused') return true;
    if (Date.now() >= deadline) throw new Error(`OAuth loopback listener was still reachable after ${boundMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('MCPClient production OAuth path when no callback arrives', () => {
  it('reuses the active flow before expiry, then cleans it up and accepts a fresh callback after timeout', async () => {
    caseSequence += 1;
    const owner = `no-callback-${caseSequence}`;
    beginFakeOAuthBrowserCase(owner);
    queueFakeOAuthBrowserBehavior({ kind: 'stop-before-callback' });
    queueFakeOAuthBrowserBehavior({ kind: 'stop-before-callback' });
    const client = new MCPClient();
    clients.push(client);
    const serverName = `fake-no-callback-${caseSequence}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);

    await connectExpectingAuthorization(client, config);
    const firstAttempt = await waitForFakeOAuthBrowserOpen(owner, 0, BROWSER_OPEN_BOUND_MS);
    const firstBrowser = await waitForFakeOAuthBrowserCompletion(firstAttempt, BROWSER_COMPLETION_BOUND_MS);
    expect(firstBrowser.outcome).toBe('callback-skipped');
    expect(firstBrowser.progress.authorizationStatus).toBe(302);
    expect(firstBrowser.progress.redirect?.matchesAuthorizationRedirectUri).toBe(true);
    expect(firstBrowser.progress.callbackReceived).toBe(false);

    const coordinator = getMcpOAuthCoordinator();
    const identity = client.getServerIdentity(serverName);
    expect(identity).toBeTruthy();
    const firstFlow = identity ? coordinator.getFlowForServerIdentity(identity) : undefined;
    expect(firstFlow).toBeDefined();
    expect(MCP_OAUTH_FLOW_TIMEOUT_MS).toBe(5 * 60 * 1000);

    await connectExpectingAuthorization(client, config);
    const secondAttempt = await waitForFakeOAuthBrowserOpen(owner, 1, BROWSER_OPEN_BOUND_MS);
    const secondBrowser = await waitForFakeOAuthBrowserCompletion(secondAttempt, BROWSER_COMPLETION_BOUND_MS);
    expect(secondBrowser.outcome).toBe('callback-skipped');
    const reusedFlow = identity ? coordinator.getFlowForServerIdentity(identity) : undefined;
    expect(reusedFlow?.flowId).toBe(firstFlow?.flowId);

    const settlementStarted = Date.now();
    await client.waitForPendingOAuthAuthorization(serverName);
    const settlementMs = Date.now() - settlementStarted;
    expect(settlementMs).toBeLessThan(2_000);
    const flowRemovedAfterTimeout = (identity ? coordinator.getFlowForServerIdentity(identity) : undefined) === undefined;
    expect(flowRemovedAfterTimeout).toBe(true);
    if (!firstFlow) throw new Error('expected first OAuth flow');
    const oldListenerClosed = await waitForLoopbackClosed(firstFlow.redirectUrl, 1_000);

    await connectExpectingAuthorization(client, config);
    const replacementFlow = identity ? coordinator.getFlowForServerIdentity(identity) : undefined;
    expect(replacementFlow).toBeDefined();
    expect(replacementFlow?.flowId).not.toBe(firstFlow.flowId);
    const freshAttempt = await waitForFakeOAuthBrowserOpen(owner, 2, BROWSER_OPEN_BOUND_MS);
    const freshBrowser = await waitForFakeOAuthBrowserCompletion(freshAttempt, BROWSER_COMPLETION_BOUND_MS);
    expect(freshBrowser.outcome).toBe('callback-success');
    expect(freshBrowser.progress.authorizationStatus).toBe(302);
    expect(freshBrowser.progress.callbackStatus).toBe(200);
    await client.waitForPendingOAuthAuthorization(serverName);
    expect(client.isConnected(serverName)).toBe(true);

    appendRaw('production-no-callback-lifecycle', {
      productDefaultTimeoutMs: MCP_OAUTH_FLOW_TIMEOUT_MS,
      testCoordinatorTimeoutMs: TEST_OAUTH_TIMEOUT_MS,
      firstFlowId: firstFlow.flowId,
      reusedFlowId: reusedFlow?.flowId,
      replacementFlowId: replacementFlow?.flowId,
      firstBrowser,
      secondBrowser,
      timeoutSettlementMs: settlementMs,
      flowRemovedAfterTimeout,
      oldListenerClosed,
      freshBrowser,
      connectedAfterFreshCallback: client.isConnected(serverName),
    });
  }, 10_000);
});
