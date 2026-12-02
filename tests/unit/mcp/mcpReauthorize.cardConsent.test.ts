// Evidence class: hermetic-protocol (real MCPClient + McpOAuthProvider + McpOAuthCoordinator + reauthorizeLoginTarget /
// reauthorizeMcpServer against a local fake OAuth MCP server; only the consent dialog and the system browser are stubbed).
// N-FIX-ENV-ASSIST-S7-RELOGIN-FU1 (ADR-090 §8 note): the chat card's "Sign in again" opens the browser directly when
// nothing changed since the user consented (no scope upgrade, same issuer, same server URL). Every other entry still asks.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeOAuthMcpServer, type FakeOAuthMcpServer } from './fakeOAuthMcpServer';

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    storage: {
      values,
      get: (key: string) => values.get(key),
      set: (key: string, value: string) => { values.set(key, value); },
      delete: (key: string) => { values.delete(key); },
    },
    opened: [] as string[],
    consent: vi.fn(async () => ({ granted: true })),
    info: vi.fn(),
  };
});

vi.mock('../../../src/host/services/core/secureStorage', () => ({ getSecureStorage: () => mocks.storage }));
vi.mock('../../../src/host/mcp/mcpOAuthConsent', () => ({ requestMcpOAuthConsent: mocks.consent }));
// "Browser": fetch the authorization URL; the fake server 302s to the loopback callback, as if the user approved.
vi.mock('../../../src/host/platform/nativeShell', () => ({
  openExternal: vi.fn(async (url: string) => { mocks.opened.push(url); void fetch(url).catch(() => {}); }),
}));
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/services/infra/logger')>(),
  createLogger: () => ({ debug: vi.fn(), info: mocks.info, warn: vi.fn(), error: vi.fn() }),
}));

import { MCPClient } from '../../../src/host/mcp/mcpClient';
import { reauthorizeMcpServer } from '../../../src/host/mcp/mcpReauthorize';
import { reauthorizeLoginTarget } from '../../../src/host/permissions/envAssist/loginRecovery';

const DIRECT = 'Opening MCP sign-in page directly from the chat card';
const STILL_ASKS = 'Chat-card MCP sign-in still asks for consent';
let fake: FakeOAuthMcpServer;
let client: MCPClient;
let serverName = '';
let seq = 0;

beforeAll(async () => { fake = await startFakeOAuthMcpServer(); });
afterAll(async () => { await fake.close(); });
beforeEach(() => {
  mocks.storage.values.clear();
  mocks.opened.length = 0;
  mocks.consent.mockClear();
  mocks.info.mockClear();
});
afterEach(async () => { await client.disconnect(serverName).catch(() => undefined); });

/** First connect (always asks), then the server forgets every token: the login really expired. */
async function connectedThenExpired() {
  client = new MCPClient();
  serverName = `garden-${++seq}`;
  const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
  client.addServer(config);
  await client.connect(config).catch(() => {});
  await client.waitForPendingOAuthAuthorization(serverName);
  expect(client.isConnected(serverName)).toBe(true);
  expect(mocks.consent).toHaveBeenCalledTimes(1);
  fake.revokeAllTokens();
  mocks.consent.mockClear();
  mocks.opened.length = 0;
  mocks.info.mockClear();
  return `mcp-oauth:${client.getServerIdentity(serverName)}:issuer`;
}

const infoLines = () => mocks.info.mock.calls.filter(([message]) => message === DIRECT || message === STILL_ASKS);

describe('chat-card MCP re-login consent (reauthorizeLoginTarget -> reauthorizeMcpServer -> McpOAuthCoordinator)', () => {
  it('card re-login with nothing changed opens the browser once and never asks for in-app consent', async () => {
    await connectedThenExpired();
    const result = await reauthorizeLoginTarget(serverName, undefined, { mcpClient: client });
    process.stdout.write(`CARD_RELOGIN ${JSON.stringify({ result, consentCalls: mocks.consent.mock.calls.length, opened: mocks.opened.length, info: infoLines() })}\n`);
    expect(result).toEqual({ success: true });
    expect(mocks.consent).not.toHaveBeenCalled();
    expect(mocks.opened).toHaveLength(1);
    expect(infoLines()).toEqual([[DIRECT, { serverName, reason: 'card_relogin_same_issuer' }]]);
    expect(client.isConnected(serverName)).toBe(true);
  }, 30_000);

  it('the marker is one-shot: a later settings-page reauthorize of the same server asks again', async () => {
    await connectedThenExpired();
    expect(await reauthorizeLoginTarget(serverName, undefined, { mcpClient: client })).toEqual({ success: true });
    expect(mocks.consent).not.toHaveBeenCalled();
    expect(await reauthorizeMcpServer(client, serverName)).toEqual({ success: true });
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(mocks.opened).toHaveLength(2);
  }, 30_000);

  it('settings-page reauthorizeMcpServer (no card option) still shows the dialog', async () => {
    await connectedThenExpired();
    expect(await reauthorizeMcpServer(client, serverName)).toEqual({ success: true });
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(mocks.opened).toHaveLength(1);
    expect(infoLines()).toEqual([]);
  }, 30_000);

  it('a scope upgrade from the card still shows the dialog', async () => {
    await connectedThenExpired();
    expect(await reauthorizeLoginTarget(serverName, 'write', { mcpClient: client })).toEqual({ success: true });
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(fake.authorizeScopes.at(-1)).toBe('read write');
    expect(infoLines()).toEqual([[STILL_ASKS, { serverName, reason: 'scope_upgrade' }]]);
  }, 30_000);

  // Issuer cases: the dialog is what is under test, so the user declines it there (nothing opens, the card stays retryable).
  it('a missing stored issuer still shows the dialog', async () => {
    const issuerKey = await connectedThenExpired();
    mocks.storage.delete(issuerKey);
    mocks.consent.mockResolvedValueOnce({ granted: false });
    expect(await reauthorizeLoginTarget(serverName, undefined, { mcpClient: client })).toMatchObject({ success: false });
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(mocks.opened).toHaveLength(0);
    expect(infoLines()).toEqual([[STILL_ASKS, { serverName, reason: 'issuer_unknown' }]]);
  }, 30_000);

  it('a stored issuer different from this flow\'s issuer still shows the dialog', async () => {
    const issuerKey = await connectedThenExpired();
    expect(mocks.storage.get(issuerKey)).toBe(fake.issuer);
    mocks.storage.set(issuerKey, 'https://auth.previous.example');
    mocks.consent.mockResolvedValueOnce({ granted: false });
    expect(await reauthorizeLoginTarget(serverName, undefined, { mcpClient: client })).toMatchObject({ success: false });
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(mocks.opened).toHaveLength(0);
    expect(infoLines()).toEqual([[STILL_ASKS, { serverName, reason: 'issuer_changed' }]]);
  }, 30_000);

  it('first connect always shows the dialog (no card marker)', async () => {
    client = new MCPClient();
    serverName = `garden-${++seq}`;
    const config = { name: serverName, type: 'http-streamable' as const, serverUrl: fake.url, enabled: true, auth: 'oauth' as const };
    client.addServer(config);
    await client.connect(config).catch(() => {});
    await client.waitForPendingOAuthAuthorization(serverName);
    expect(client.isConnected(serverName)).toBe(true);
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(infoLines()).toEqual([]);
  }, 30_000);
});
