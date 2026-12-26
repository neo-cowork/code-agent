import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startFakeOAuthMcpServer, type FakeOAuthMcpServer } from './fakeOAuthMcpServer';
import {
  beginFakeOAuthBrowserCase,
  openFakeOAuthAuthorizationPage,
  queueFakeOAuthBrowserBehavior,
  waitForFakeOAuthBrowserCompletion,
  waitForFakeOAuthBrowserOpen,
  type FakeOAuthBrowserCompletion,
} from './fakeOAuthBrowser';

const storage = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    get: (key: string) => values.get(key),
    set: (key: string, value: string) => { values.set(key, value); },
    delete: (key: string) => { values.delete(key); },
  };
});
const shell = vi.hoisted(() => ({ opened: [] as string[] }));

vi.mock('../../../src/host/services/core/secureStorage', () => ({ getSecureStorage: () => storage }));
vi.mock('../../../src/host/mcp/mcpOAuthConsent', () => ({
  requestMcpOAuthConsent: vi.fn(async () => ({ granted: true })),
}));
// 「浏览器」：受控假浏览器先请求授权 URL，再按 302 访问回环回调；每一步都由发起它的用例观察和收尾。
vi.mock('../../../src/host/platform/nativeShell', () => ({
  openExternal: vi.fn(async (url: string) => {
    shell.opened.push(url);
    await openFakeOAuthAuthorizationPage(url);
  }),
}));

import { MCPClient } from '../../../src/host/mcp/mcpClient';
import { McpOAuthProvider } from '../../../src/host/mcp/mcpOAuthProvider';
import { reauthorizeMcpServer, silentReconnectMcpServer } from '../../../src/host/mcp/mcpReauthorize';
import { getMcpOAuthCoordinator } from '../../../src/host/mcp/mcpOAuthCoordinator';
import { isOAuthAuthorizationRequiredError, MCP_REFRESH_REJECTED_ERROR } from '../../../src/host/mcp/mcpErrors';

const EVIDENCE = process.env.MCP_REAUTH_RAW_OUT ?? '/dev/null';
const BROWSER_OPEN_BOUND_MS = 1_000;
const BROWSER_COMPLETION_BOUND_MS = 2_000;
const TEST_TIMEOUT_MS = 10_000;
let fake: FakeOAuthMcpServer;
let ownerSequence = 0;
const clients: MCPClient[] = [];

type ConnectConfig = Parameters<MCPClient['connect']>[0];

beforeAll(async () => { fake = await startFakeOAuthMcpServer(); });
afterAll(async () => { await fake.close(); });
afterEach(async () => {
  fake.rejectAuthorization();
  getMcpOAuthCoordinator().cancelAll();
  for (const client of clients.splice(0)) {
    await client.disconnectAll().catch(() => undefined);
  }
});

function createClient(): MCPClient {
  const client = new MCPClient();
  clients.push(client);
  return client;
}

function beginOwnedCase(label: string): string {
  ownerSequence += 1;
  const owner = `${label}-${ownerSequence}`;
  beginFakeOAuthBrowserCase(owner);
  return owner;
}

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

function formatBrowserError(error: FakeOAuthBrowserCompletion['progress']['authorizationError']): string {
  if (!error) return 'none';
  const causeCode = error.causeCode ? ` causeCode=${error.causeCode}` : '';
  return `${error.name}: ${error.message}${causeCode}`;
}

function browserCallbackFailureDiagnostic(completion: FakeOAuthBrowserCompletion): string {
  const progress = completion.progress;
  const redirect = progress.redirect;
  return [
    'fake browser authorization did not complete successfully',
    `(owner=${progress.owner} sequence=${progress.sequence} outcome=${completion.outcome} stage=${progress.furthestStage}`,
    `authorizationStatus=${progress.authorizationStatus ?? 'none'} authorizationError=${formatBrowserError(progress.authorizationError)}`,
    `callbackReceived=${progress.callbackReceived} callbackStatus=${progress.callbackStatus ?? 'none'} callbackError=${formatBrowserError(progress.callbackError)}`,
    `redirectPort=${redirect?.port ?? 'none'} redirectMatchesAuthorizationRedirectUri=${redirect?.matchesAuthorizationRedirectUri ?? 'none'})`,
  ].join(' ');
}

async function expectSuccessfulBrowserCallback(owner: string, attemptIndex: number, label: string): Promise<FakeOAuthBrowserCompletion> {
  const attempt = await waitForFakeOAuthBrowserOpen(owner, attemptIndex, BROWSER_OPEN_BOUND_MS);
  const completion = await waitForFakeOAuthBrowserCompletion(attempt, BROWSER_COMPLETION_BOUND_MS);
  appendRaw(label, completion);
  expect(completion.progress.owner).toBe(owner);
  if (completion.outcome !== 'callback-success') {
    throw new Error(browserCallbackFailureDiagnostic(completion));
  }
  expect(completion.progress.authorizationStatus).toBe(302);
  expect(completion.progress.redirect?.matchesAuthorizationRedirectUri).toBe(true);
  expect(completion.progress.callbackReceived).toBe(true);
  expect(completion.progress.callbackStatus).toBe(200);
  return completion;
}

async function cancelAuthorizationAndDisconnect(client: MCPClient, serverName: string): Promise<void> {
  const identity = client.getServerIdentity(serverName);
  if (identity) getMcpOAuthCoordinator().cancelFlowForServerIdentity(identity);
  await client.waitForPendingOAuthAuthorization(serverName);
  await client.disconnect(serverName).catch(() => undefined);
}

async function proveFreshCallbackAfterCleanup(
  client: MCPClient,
  config: ConnectConfig,
  owner: string,
  attemptIndex: number,
): Promise<void> {
  await cancelAuthorizationAndDisconnect(client, config.name);
  await connectExpectingAuthorization(client, config);
  await expectSuccessfulBrowserCallback(owner, attemptIndex, `${owner}-fresh-callback`);
  await client.waitForPendingOAuthAuthorization(config.name);
  expect(client.isConnected(config.name)).toBe(true);
}

describe('reauthorize = invalidate tokens + reconnect (item-1 hypothesis against a fake OAuth MCP server)', () => {
  it('403 surfaces requiredScope; plain reconnect re-asks only "read"; reauthorizeMcpServer asks "read write" and the tool then succeeds', async () => {
    const owner = beginOwnedCase('scope-upgrade');
    const client = createClient();
    const serverName = `fake-notion-${ownerSequence}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);

    await connectExpectingAuthorization(client, config);
    await expectSuccessfulBrowserCallback(owner, 0, `${owner}-initial`);
    await client.waitForPendingOAuthAuthorization(serverName);
    expect(client.isConnected(serverName)).toBe(true);
    expect(fake.authorizeScopes).toEqual(['read']);

    const denied = await client.callTool('t1', serverName, 'write_page', {});
    expect(denied.success).toBe(false);
    expect(denied.metadata).toEqual({ mcpInsufficientScope: { requiredScope: 'write' } });
    expect(fake.authorizeScopes).toEqual(['read']); // 不再静默弹授权

    const identity = client.getServerIdentity(serverName)!;
    const provider = new McpOAuthProvider({
      serverIdentity: identity, serverName, redirectUrl: () => 'http://127.0.0.1/x', state: () => 'x',
      onRedirectToAuthorization: () => { throw new Error('no'); },
    });
    provider.invalidateCredentials('tokens');
    const plainReconnect = client.reconnect(serverName);
    await expectSuccessfulBrowserCallback(owner, 1, `${owner}-plain-reconnect`);
    await plainReconnect;
    await client.waitForPendingOAuthAuthorization(serverName);
    appendRaw('plain reconnect authorize scope', fake.authorizeScopes.slice(1));
    expect(fake.authorizeScopes.slice(1)).toEqual(['read']); // 假设不成立：只重新请求旧 scope

    const reauthorization = reauthorizeMcpServer(client, serverName, 'write');
    await expectSuccessfulBrowserCallback(owner, 2, `${owner}-scope-upgrade`);
    const result = await reauthorization;
    appendRaw('reauthorizeMcpServer authorize scope', { scopes: fake.authorizeScopes.slice(2), result });
    expect(result).toEqual({ success: true });
    expect(fake.authorizeScopes.slice(2)).toEqual(['read write']);
    const ok = await client.callTool('t2', serverName, 'write_page', {});
    expect(ok).toMatchObject({ success: true, output: 'page edited' });
    await client.disconnect(serverName);
  }, TEST_TIMEOUT_MS);

  it('401 on a tool call (tokens dropped server-side) carries the authorization-required marker, classifies as login_expired, and emits no competing lost_login card', async () => {
    const owner = beginOwnedCase('normal-401');
    const client = createClient();
    const serverName = `fake-401-${ownerSequence}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);
    await connectExpectingAuthorization(client, config);
    const initialAuthorization = await expectSuccessfulBrowserCallback(owner, 0, `${owner}-initial`);
    expect(initialAuthorization.progress.furthestStage).toBe('callback-response');
    await client.waitForPendingOAuthAuthorization(serverName);
    expect(client.isConnected(serverName)).toBe(true);

    fake.revokeAllTokens();
    const failed = await client.callTool('t401', serverName, 'write_page', {});
    appendRaw('401 tool call result', { success: failed.success, error: failed.error, metadata: failed.metadata });
    expect(failed.success).toBe(false);
    expect(failed.metadata).toEqual({ mcpAuthorizationRequired: true });
    expect(client.isConnected(serverName)).toBe(false);
    const { buildConnectorToolFailureEvent } = await import('../../../src/host/agent/runtime/connectorScopeCard');
    const { classifyEnvBlocker } = await import('../../../src/host/permissions/envAssist/classify');
    expect(buildConnectorToolFailureEvent({ success: false, metadata: { ...failed.metadata, server: serverName } })).toBeNull();
    const notice = classifyEnvBlocker({
      toolName: `mcp__${serverName}__write_page`,
      result: { success: false, metadata: { ...failed.metadata, server: serverName } },
      sessionId: 's1',
      runId: 'r1',
    });
    appendRaw('401 envAssist notice', notice);
    expect(notice).toMatchObject({
      id: `r1|login_expired|${serverName}`,
      class: 'login_expired',
      phase: 'needs_user',
      target: { id: serverName },
      action: { kind: 'reauthorize', labelKey: 'env.allow.loginExpired', payload: { serverName } },
    });
    await client.disconnect(serverName);
  }, TEST_TIMEOUT_MS);

  it('fake browser authorization transport failure is reported by the owning test within 2000ms', async () => {
    const owner = beginOwnedCase('browser-transport-failure');
    queueFakeOAuthBrowserBehavior({
      kind: 'transport-error',
      message: 'injected authorization fetch failure',
      causeCode: 'ECONNREFUSED',
    });
    const client = createClient();
    const serverName = `fake-browser-error-${ownerSequence}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);

    await connectExpectingAuthorization(client, config);
    const attempt = await waitForFakeOAuthBrowserOpen(owner, 0, BROWSER_OPEN_BOUND_MS);
    const started = Date.now();
    const failure = await expectSuccessfulBrowserCallback(owner, 0, `${owner}-transport-failure`)
      .then(() => undefined, (error: unknown) => error);
    const elapsedMs = Date.now() - started;
    if (!(failure instanceof Error)) throw new Error('expected the first transport failure to fail the browser callback assertion');
    const diagnostic = failure.message;
    appendRaw(`${owner}-transport-diagnostic`, { elapsedMs, diagnostic });
    expect(elapsedMs).toBeLessThan(BROWSER_COMPLETION_BOUND_MS);
    expect(diagnostic).toContain('outcome=authorization-transport-error');
    expect(diagnostic).toContain('stage=authorization-request');
    expect(diagnostic).toContain('authorizationStatus=none');
    expect(diagnostic).toContain('TypeError: injected authorization fetch failure');
    expect(diagnostic).toContain('causeCode=ECONNREFUSED');
    expect(diagnostic).toContain('callbackReceived=false');
    expect(diagnostic).not.toMatch(/[?&](code|state)=/);
    expect(attempt.progress.authorizationError).toMatchObject({
      name: 'TypeError',
      message: 'injected authorization fetch failure',
      causeCode: 'ECONNREFUSED',
    });
    expect(attempt.progress.callbackReceived).toBe(false);

    await proveFreshCallbackAfterCleanup(client, config, owner, 1);
  }, TEST_TIMEOUT_MS);

  it('fake browser authorization HTTP 400 is reported with its status, then a fresh callback succeeds', async () => {
    const owner = beginOwnedCase('browser-http-error');
    const client = createClient();
    const serverName = `fake-browser-http-${ownerSequence}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);
    fake.rejectAuthorization({ status: 400, body: 'Invalid redirect URI' });

    await connectExpectingAuthorization(client, config);
    const attempt = await waitForFakeOAuthBrowserOpen(owner, 0, BROWSER_OPEN_BOUND_MS);
    const failure = await expectSuccessfulBrowserCallback(owner, 0, `${owner}-http-error`)
      .then(() => undefined, (error: unknown) => error);
    if (!(failure instanceof Error)) throw new Error('expected the first HTTP 400 to fail the browser callback assertion');
    const diagnostic = failure.message;
    appendRaw(`${owner}-http-diagnostic`, diagnostic);
    expect(diagnostic).toContain('outcome=authorization-http-error');
    expect(diagnostic).toContain('stage=authorization-response');
    expect(diagnostic).toContain('authorizationStatus=400');
    expect(diagnostic).toContain('callbackReceived=false');
    expect(diagnostic).not.toMatch(/[?&](code|state)=/);
    expect(attempt.progress.furthestStage).toBe('authorization-response');
    expect(attempt.progress.authorizationStatus).toBe(400);
    expect(attempt.progress.callbackReceived).toBe(false);
    expect(fake.authorizeObservations.at(-1)).toMatchObject({ status: 400 });

    fake.rejectAuthorization();
    await proveFreshCallbackAfterCleanup(client, config, owner, 1);
  }, TEST_TIMEOUT_MS);

  it('a stalled fake browser authorization fetch is aborted at the explicit bounded wait', async () => {
    const owner = beginOwnedCase('browser-stalled-fetch');
    queueFakeOAuthBrowserBehavior({ kind: 'stall' });
    const client = createClient();
    const serverName = `fake-browser-stall-${ownerSequence}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);

    await connectExpectingAuthorization(client, config);
    const attempt = await waitForFakeOAuthBrowserOpen(owner, 0, BROWSER_OPEN_BOUND_MS);
    const started = Date.now();
    await expect(waitForFakeOAuthBrowserCompletion(attempt, 250)).rejects.toThrow(
      /fake browser authorization stalled within 250ms bound \(stage=authorization-request/,
    );
    const elapsedMs = Date.now() - started;
    appendRaw(`${owner}-stall-bound`, { elapsedMs, stage: attempt.progress.furthestStage });
    expect(elapsedMs).toBeLessThan(1_000);
    expect(attempt.progress.furthestStage).toBe('authorization-request');

    await proveFreshCallbackAfterCleanup(client, config, owner, 1);
  }, TEST_TIMEOUT_MS);

  it('does not replay invalid_grant on a second silent reconnect', async () => {
    const owner = beginOwnedCase('silent-refresh');
    const client = createClient();
    const name = `fake-silent-${ownerSequence}`;
    const config = { name, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);
    await connectExpectingAuthorization(client, config);
    await expectSuccessfulBrowserCallback(owner, 0, `${owner}-initial`);
    await client.waitForPendingOAuthAuthorization(name);
    expect(client.isConnected(name)).toBe(true);

    const provider = new McpOAuthProvider({
      serverIdentity: client.getServerIdentity(name)!, serverName: name,
      redirectUrl: () => 'http://127.0.0.1/x', state: () => 'x',
      onRedirectToAuthorization: () => { throw new Error('Unexpected authorization'); },
    });
    provider.saveTokens({ access_token: 'expired', token_type: 'Bearer', refresh_token: 'revoked' });
    const tokens = provider.tokens();
    const opens = shell.opened.length;
    const refreshes = fake.refreshCount;
    const failure = { success: false, reason: 'refresh_failed' };
    expect(await silentReconnectMcpServer(client, name)).toMatchObject(failure);
    expect(fake.refreshCount - refreshes).toBe(1);
    expect(await silentReconnectMcpServer(client, name)).toMatchObject(failure);
    expect(fake.refreshCount - refreshes).toBe(1);
    expect(client.getServerState(name)?.error).toBe(MCP_REFRESH_REJECTED_ERROR);
    expect(provider.tokens()).toEqual(tokens);
    expect(shell.opened).toHaveLength(opens);
  }, TEST_TIMEOUT_MS);

  it('declined / non-OAuth servers report failure without throwing', async () => {
    const client = createClient();
    client.addServer({ name: 'plain', type: 'http-streamable', serverUrl: fake.url, enabled: true });
    expect(await reauthorizeMcpServer(client, 'plain', 'write')).toMatchObject({ success: false });
    expect(await reauthorizeMcpServer(client, 'missing', 'write')).toMatchObject({ success: false });
  });
});
