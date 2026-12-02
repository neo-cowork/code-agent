import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auth } from '@modelcontextprotocol/client';

const secureStorageState = vi.hoisted(() => ({
  values: new Map<string, string>(),
  get: vi.fn((key: string) => secureStorageState.values.get(key)),
  set: vi.fn((key: string, value: string) => {
    secureStorageState.values.set(key, value);
  }),
  delete: vi.fn((key: string) => {
    secureStorageState.values.delete(key);
  }),
}));

vi.mock('../../../src/host/services/core/secureStorage', () => ({
  getSecureStorage: () => secureStorageState,
}));

import { MCP_OAUTH_CLIENT_METADATA_URL } from '../../../src/shared/constants';
import { McpOAuthCoordinator, type McpOAuthFlow } from '../../../src/host/mcp/mcpOAuthCoordinator';
import { createOAuthProviderForServer } from '../../../src/host/mcp/mcpOAuthProvider';
import { startFakeOAuthMcpServer, type FakeOAuthMcpServer } from './fakeOAuthMcpServer';

function createFakeCoordinator(serverIdentity: string) {
  let activeFlow: McpOAuthFlow | undefined;
  const coordinator = {
    beginFlow: vi.fn(async (input: {
      serverName: string;
      serverIdentity: string;
      authorizationServerIssuer: string;
      serverUrl?: string;
      configSource?: string;
      loopbackPort?: number;
    }) => {
      // 与真协调器一致：要求固定端口就监听那个端口，否则给一个随机端口（这里固定写 54321）。
      activeFlow = {
        flowId: 'flow-cimd-1',
        serverName: input.serverName,
        serverIdentity: input.serverIdentity,
        authorizationServerIssuer: input.authorizationServerIssuer,
        serverUrl: input.serverUrl,
        configSource: input.configSource,
        state: 'state-cimd-1',
        redirectUrl: `http://127.0.0.1:${input.loopbackPort ?? 54321}/callback`,
      };
      return activeFlow;
    }),
    getFlowForServerIdentity: vi.fn((id: string) => (id === serverIdentity ? activeFlow : undefined)),
    handleAuthorizationRedirect: vi.fn(async (input: {
      serverIdentity: string;
      flowId?: string;
      authUrl: URL;
    }) => {
      const response = await fetch(input.authUrl, { redirect: 'manual' });
      expect(response.status).toBe(302);
    }),
  } as unknown as McpOAuthCoordinator;
  return coordinator;
}

function findProviderRegistrationLogs(calls: readonly unknown[][]): readonly unknown[][] {
  return calls.filter(
    (call) =>
      typeof call[0] === 'string' &&
      call[0].includes('[McpOAuthProvider]') &&
      call[0].includes('Saving MCP OAuth client information'),
  );
}

function findLogs(calls: readonly unknown[][], text: string): readonly unknown[][] {
  return calls.filter((call) => typeof call[0] === 'string' && call[0].includes(text));
}

function recordEvidence(line: string): void {
  const out = process.env.CIMD_EVIDENCE_OUT;
  if (out) fs.appendFileSync(out, `${line}\n`);
}

describe('MCP OAuth Client ID Metadata Document (CIMD)', () => {
  let fakeServer: FakeOAuthMcpServer | undefined;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    secureStorageState.values.clear();
    secureStorageState.get.mockClear();
    secureStorageState.set.mockClear();
    secureStorageState.delete.mockClear();
    consoleErrorSpy = vi.spyOn(console, 'error');
  });

  afterEach(async () => {
    consoleErrorSpy.mockRestore();
    if (fakeServer) {
      await fakeServer.close();
      fakeServer = undefined;
    }
  });

  it('(a) uses clientMetadataUrl and skips /register when the server advertises CIMD', async () => {
    fakeServer = await startFakeOAuthMcpServer(0, { clientIdMetadataDocumentSupported: true });
    const serverIdentity = 'linear:cimd-case-a';
    const coordinator = createFakeCoordinator(serverIdentity);
    const provider = createOAuthProviderForServer(
      { name: 'linear', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      coordinator,
    );

    const result = await auth(provider, { serverUrl: fakeServer.url });

    expect(result).toBe('REDIRECT');
    expect(fakeServer.authorizeClientIds).toEqual([MCP_OAUTH_CLIENT_METADATA_URL]);
    expect(fakeServer.registerCount).toBe(0);
    expect(provider.clientMetadataUrl).toBe(MCP_OAUTH_CLIENT_METADATA_URL);

    const logs = findProviderRegistrationLogs(consoleErrorSpy.mock.calls);
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toEqual({
      issuer: fakeServer.issuer,
      registration: 'client-metadata-document',
    });
    recordEvidence(
      `case(a): authorizeClientIds=${JSON.stringify(fakeServer.authorizeClientIds)} registerCount=${fakeServer.registerCount} log=${String(logs[0][0])} ${JSON.stringify(logs[0][1])}`,
    );
  });

  it('(b) falls back to dynamic registration when the server does not advertise CIMD', async () => {
    fakeServer = await startFakeOAuthMcpServer(0);
    const serverIdentity = 'figma:cimd-case-b';
    const coordinator = createFakeCoordinator(serverIdentity);
    const provider = createOAuthProviderForServer(
      { name: 'figma', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      coordinator,
    );

    const result = await auth(provider, { serverUrl: fakeServer.url });

    expect(result).toBe('REDIRECT');
    expect(fakeServer.registerCount).toBe(1);
    expect(fakeServer.authorizeClientIds).toEqual(['fake-client']);

    const logs = findProviderRegistrationLogs(consoleErrorSpy.mock.calls);
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toEqual({
      issuer: fakeServer.issuer,
      registration: 'dynamic-registration',
    });
    recordEvidence(
      `case(b): authorizeClientIds=${JSON.stringify(fakeServer.authorizeClientIds)} registerCount=${fakeServer.registerCount} log=${String(logs[0][0])} ${JSON.stringify(logs[0][1])}`,
    );
  });

  it('(c) reuses stored DCR client info and keeps stored tokens when the server now advertises CIMD', async () => {
    fakeServer = await startFakeOAuthMcpServer(0, { clientIdMetadataDocumentSupported: true });
    const serverIdentity = 'notion:cimd-case-c';
    const clientInfoKey = `mcp-oauth:${serverIdentity}:issuer:${encodeURIComponent(fakeServer.issuer)}:client-info`;
    const tokensKey = `mcp-oauth:${serverIdentity}:tokens`;

    secureStorageState.values.set(
      clientInfoKey,
      JSON.stringify({ client_id: 'legacy-dcr-client', client_secret: 'legacy-dcr-secret' }),
    );
    secureStorageState.values.set(
      tokensKey,
      JSON.stringify({ access_token: 'stored-dcr-access-token', token_type: 'Bearer' }),
    );

    const coordinator = createFakeCoordinator(serverIdentity);
    const provider = createOAuthProviderForServer(
      { name: 'notion', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      coordinator,
    );

    const result = await auth(provider, { serverUrl: fakeServer.url });

    expect(result).toBe('REDIRECT');
    expect(fakeServer.authorizeClientIds).toEqual(['legacy-dcr-client']);
    expect(fakeServer.registerCount).toBe(0);
    expect(secureStorageState.values.has(tokensKey)).toBe(true);
    expect(JSON.parse(secureStorageState.values.get(tokensKey) ?? '{}')).toMatchObject({
      access_token: 'stored-dcr-access-token',
      token_type: 'Bearer',
    });

    const logs = findProviderRegistrationLogs(consoleErrorSpy.mock.calls);
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toEqual({
      issuer: fakeServer.issuer,
      registration: 'stored-reused',
    });
    expect(JSON.stringify(logs[0])).not.toContain('legacy-dcr-secret');
    expect(JSON.stringify(logs[0])).not.toContain('stored-dcr-access-token');
    recordEvidence(
      `case(c): authorizeClientIds=${JSON.stringify(fakeServer.authorizeClientIds)} registerCount=${fakeServer.registerCount} tokensKeyPresent=${secureStorageState.values.has(tokensKey)} tokensKey=${tokensKey} log=${String(logs[0][0])} ${JSON.stringify(logs[0][1])}`,
    );
  });

  it('(d) DCR registers the exact loopback redirect the authorize request uses, and a reconnect reuses client and port', async () => {
    fakeServer = await startFakeOAuthMcpServer(0);
    const serverIdentity = 'atlassian:cimd-case-d';
    const connect = () => createOAuthProviderForServer(
      { name: 'atlassian', type: 'http-streamable', serverUrl: fakeServer!.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      createFakeCoordinator(serverIdentity),
    );

    await expect(auth(connect(), { serverUrl: fakeServer.url })).resolves.toBe('REDIRECT');
    await expect(auth(connect(), { serverUrl: fakeServer.url })).resolves.toBe('REDIRECT');

    expect(fakeServer.registerCount).toBe(1);
    expect(fakeServer.authorizeRedirectUris).toHaveLength(2);
    expect(fakeServer.authorizeRedirectUris[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(fakeServer.registeredRedirectUris).toEqual([[fakeServer.authorizeRedirectUris[0]]]);
    expect(fakeServer.authorizeRedirectUris[1]).toBe(fakeServer.authorizeRedirectUris[0]);
    expect(fakeServer.authorizeClientIds).toEqual(['fake-client', 'fake-client']);
    expect(findProviderRegistrationLogs(consoleErrorSpy.mock.calls).map((call) => call[1])).toEqual([
      { issuer: fakeServer.issuer, registration: 'dynamic-registration' },
    ]);
    recordEvidence(
      `case(d): registeredRedirectUris=${JSON.stringify(fakeServer.registeredRedirectUris)} authorizeRedirectUris=${JSON.stringify(fakeServer.authorizeRedirectUris)} authorizeClientIds=${JSON.stringify(fakeServer.authorizeClientIds)} registerCount=${fakeServer.registerCount}`,
    );
  });

  it('(e) discards a stored registration made with the legacy pending redirect and registers again', async () => {
    fakeServer = await startFakeOAuthMcpServer(0);
    const serverIdentity = 'notion:cimd-case-e';
    const clientInfoKey = `mcp-oauth:${serverIdentity}:issuer:${encodeURIComponent(fakeServer.issuer)}:client-info`;
    secureStorageState.values.set(clientInfoKey, JSON.stringify({
      client_id: 'legacy-pending-client',
      redirect_uris: ['http://127.0.0.1/oauth-flow-pending'],
    }));
    const provider = createOAuthProviderForServer(
      { name: 'notion', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      createFakeCoordinator(serverIdentity),
    );

    await expect(auth(provider, { serverUrl: fakeServer.url })).resolves.toBe('REDIRECT');

    expect(fakeServer.registerCount).toBe(1);
    expect(fakeServer.authorizeClientIds).toEqual(['fake-client']);
    expect(fakeServer.registeredRedirectUris).toEqual([[fakeServer.authorizeRedirectUris[0]]]);
    expect(findLogs(consoleErrorSpy.mock.calls, 'Discarding MCP OAuth client registered with the legacy pending redirect')).toHaveLength(1);
    expect(findProviderRegistrationLogs(consoleErrorSpy.mock.calls).map((call) => call[1])).toEqual([
      { issuer: fakeServer.issuer, registration: 'dynamic-registration' },
    ]);
    recordEvidence(
      `case(e): authorizeClientIds=${JSON.stringify(fakeServer.authorizeClientIds)} registerCount=${fakeServer.registerCount} registeredRedirectUris=${JSON.stringify(fakeServer.registeredRedirectUris)}`,
    );
  });

  it('(f) keeps a legacy pending-redirect registration that already has tokens', async () => {
    fakeServer = await startFakeOAuthMcpServer(0);
    const serverIdentity = 'notion:cimd-case-f';
    secureStorageState.values.set(
      `mcp-oauth:${serverIdentity}:issuer:${encodeURIComponent(fakeServer.issuer)}:client-info`,
      JSON.stringify({ client_id: 'legacy-pending-client', redirect_uris: ['http://127.0.0.1/oauth-flow-pending'] }),
    );
    secureStorageState.values.set(
      `mcp-oauth:${serverIdentity}:tokens`,
      JSON.stringify({ access_token: 'stored-access-token', token_type: 'Bearer' }),
    );
    const provider = createOAuthProviderForServer(
      { name: 'notion', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      createFakeCoordinator(serverIdentity),
    );

    await expect(auth(provider, { serverUrl: fakeServer.url })).resolves.toBe('REDIRECT');

    expect(fakeServer.registerCount).toBe(0);
    expect(fakeServer.authorizeClientIds).toEqual(['legacy-pending-client']);
  });

  it('hosted client-metadata.json matches MCP_OAUTH_CLIENT_METADATA_URL, clientMetadata, and real coordinator redirect URL', async () => {
    const metadataPath = path.resolve(process.cwd(), 'vercel-api/public/oauth/client-metadata.json');
    const doc = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<string, unknown>;

    const serverIdentity = 'notion:cimd-doc-consistency';
    const coordinator = createFakeCoordinator(serverIdentity);
    const provider = createOAuthProviderForServer(
      { name: 'notion', type: 'http-streamable', serverUrl: 'https://mcp.notion.com/mcp', enabled: true, auth: 'oauth' },
      serverIdentity,
      coordinator,
    );
    const metadata = provider.clientMetadata as Record<string, unknown>;

    expect(doc.client_id).toBe(MCP_OAUTH_CLIENT_METADATA_URL);
    expect(provider.clientMetadataUrl).toBe(MCP_OAUTH_CLIENT_METADATA_URL);
    expect(Object.keys(doc).sort()).toEqual([...Object.keys(metadata), 'client_id'].sort());

    for (const key of Object.keys(metadata)) {
      if (key === 'redirect_uris') continue;
      expect(doc[key]).toEqual(metadata[key]);
    }

    expect(doc.redirect_uris).toEqual(['http://127.0.0.1/callback']);

    const realCoordinator = new McpOAuthCoordinator({ openAuthorization: async () => {} });
    const flow = await realCoordinator.beginFlow({
      serverName: 'Notion',
      serverIdentity: 'notion:real-coordinator-check',
      authorizationServerIssuer: 'https://auth.example.com',
    });
    try {
      const parsed = new URL(flow.redirectUrl);
      expect(parsed.protocol).toBe('http:');
      expect(parsed.hostname).toBe('127.0.0.1');
      expect(parsed.port).toMatch(/^\d+$/);
      expect(parsed.pathname).toBe('/callback');
      const portless = `${parsed.protocol}//${parsed.hostname}${parsed.pathname}`;
      expect(doc.redirect_uris).toEqual([portless]);
    } finally {
      realCoordinator.cancelFlow(flow.flowId);
    }
  });
});
