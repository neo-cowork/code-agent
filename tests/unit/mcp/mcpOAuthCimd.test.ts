import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auth, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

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

const LEGACY_PENDING_REDIRECT = 'http://127.0.0.1/oauth-flow-pending';

/** 像旧版本那样，用占位回调地址在授权方那里真实登记一个客户端。 */
async function registerLegacyClient(server: FakeOAuthMcpServer): Promise<string> {
  const response = await fetch(`${server.issuer}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [LEGACY_PENDING_REDIRECT], client_name: 'Agent Neo', token_endpoint_auth_method: 'none' }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** 用登记过的占位地址走一遍授权码换令牌，拿到假服务端认可的令牌。 */
async function issueTokenForLegacyClient(server: FakeOAuthMcpServer, clientId: string): Promise<string> {
  const authorizeUrl = new URL(`${server.issuer}/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: LEGACY_PENDING_REDIRECT, state: 'legacy-state', scope: 'read',
  }).toString();
  const authorized = await fetch(authorizeUrl, { redirect: 'manual' });
  expect(authorized.status).toBe(302);
  const code = new URL(authorized.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const token = await fetch(`${server.issuer}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: LEGACY_PENDING_REDIRECT, client_id: clientId }).toString(),
  });
  expect(token.status).toBe(200);
  return ((await token.json()) as { access_token: string }).access_token;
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

  it('(f) keeps a legacy pending-redirect registration while its token is still accepted (plain reconnect)', async () => {
    fakeServer = await startFakeOAuthMcpServer(0);
    const serverIdentity = 'notion:cimd-case-f';
    // 旧版本真实走过的登录：占位地址登记，授权时 redirect_uri 恰好也是占位地址，换到一个服务端认可的令牌。
    const clientId = await registerLegacyClient(fakeServer);
    const accessToken = await issueTokenForLegacyClient(fakeServer, clientId);
    const clientInfoKey = `mcp-oauth:${serverIdentity}:issuer:${encodeURIComponent(fakeServer.issuer)}:client-info`;
    const storedClientInfo = JSON.stringify({ client_id: clientId, redirect_uris: [LEGACY_PENDING_REDIRECT], issuer: fakeServer.issuer });
    secureStorageState.values.set(clientInfoKey, storedClientInfo);
    secureStorageState.values.set(`mcp-oauth:${serverIdentity}:tokens`, JSON.stringify({ access_token: accessToken, token_type: 'Bearer', issuer: fakeServer.issuer }));
    const coordinator = createFakeCoordinator(serverIdentity);
    const provider = createOAuthProviderForServer(
      { name: 'notion', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      coordinator,
    );

    const mcp = new Client({ name: 'cimd-case-f', version: '1' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(fakeServer.url), { authProvider: provider }));
    const { tools } = await mcp.listTools();
    await mcp.close();

    expect(tools.map((tool) => tool.name)).toEqual(['write_page']);
    expect(fakeServer.registerCount).toBe(1);
    expect(fakeServer.authorizeClientIds).toEqual([clientId]);
    expect(coordinator.beginFlow).not.toHaveBeenCalled();
    expect(secureStorageState.values.get(clientInfoKey)).toBe(storedClientInfo);
    expect(findLogs(consoleErrorSpy.mock.calls, 'Discarding MCP OAuth client registered with the legacy pending redirect')).toHaveLength(0);
    expect(findProviderRegistrationLogs(consoleErrorSpy.mock.calls)).toHaveLength(0);
  });

  it('(f2) keeps a legacy pending-redirect registration when the stored token can still be refreshed', async () => {
    const serverIdentity = 'notion:cimd-case-f2';
    const issuer = 'https://auth.example.com';
    const legacyClient = { client_id: 'legacy-pending-client', redirect_uris: [LEGACY_PENDING_REDIRECT], issuer };
    secureStorageState.values.set(`mcp-oauth:${serverIdentity}:issuer`, issuer);
    secureStorageState.values.set(
      `mcp-oauth:${serverIdentity}:issuer:${encodeURIComponent(issuer)}:client-info`,
      JSON.stringify(legacyClient),
    );
    secureStorageState.values.set(
      `mcp-oauth:${serverIdentity}:tokens`,
      JSON.stringify({ access_token: 'expired-access-token', refresh_token: 'stored-refresh-token', token_type: 'Bearer', issuer }),
    );
    const coordinator = createFakeCoordinator(serverIdentity);
    const provider = createOAuthProviderForServer(
      { name: 'notion', type: 'http-streamable', serverUrl: 'https://mcp.example.com/mcp', enabled: true, auth: 'oauth' },
      serverIdentity,
      coordinator,
    );

    await expect(Promise.resolve(provider.clientInformation())).resolves.toEqual(legacyClient);
    expect(coordinator.beginFlow).not.toHaveBeenCalled();
    expect(findLogs(consoleErrorSpy.mock.calls, 'Discarding MCP OAuth client registered with the legacy pending redirect')).toHaveLength(0);
  });

  it('(g) re-registers a legacy pending-redirect client whose stored token was rejected, so the re-login passes a strict redirect check', async () => {
    fakeServer = await startFakeOAuthMcpServer(0);
    const serverIdentity = 'atlassian:cimd-case-g';
    // 升级用户：旧版本的占位地址登记真的登记在授权方那里（假服务端会逐字比对 redirect_uri），
    // 存储里还留着一个已被撤销、没有 refresh_token 的旧令牌。
    const clientId = await registerLegacyClient(fakeServer);
    const clientInfoKey = `mcp-oauth:${serverIdentity}:issuer:${encodeURIComponent(fakeServer.issuer)}:client-info`;
    secureStorageState.values.set(clientInfoKey, JSON.stringify({ client_id: clientId, redirect_uris: [LEGACY_PENDING_REDIRECT], issuer: fakeServer.issuer }));
    secureStorageState.values.set(`mcp-oauth:${serverIdentity}:tokens`, JSON.stringify({ access_token: 'revoked-access-token', token_type: 'Bearer', issuer: fakeServer.issuer }));
    const provider = createOAuthProviderForServer(
      { name: 'atlassian', type: 'http-streamable', serverUrl: fakeServer.url, enabled: true, auth: 'oauth' },
      serverIdentity,
      createFakeCoordinator(serverIdentity),
    );

    // 与传输层收到 401 后的调用一致。
    await expect(auth(provider, { serverUrl: fakeServer.url })).resolves.toBe('REDIRECT');

    expect(fakeServer.registerCount).toBe(2);
    expect(fakeServer.authorizeRedirectUris).toHaveLength(1);
    expect(fakeServer.authorizeRedirectUris[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(fakeServer.registeredRedirectUris).toEqual([[LEGACY_PENDING_REDIRECT], [fakeServer.authorizeRedirectUris[0]]]);
    expect(fakeServer.authorizeClientIds).toEqual(['fake-client']);
    expect(JSON.parse(secureStorageState.values.get(clientInfoKey) ?? '{}')).toMatchObject({
      redirect_uris: [fakeServer.authorizeRedirectUris[0]],
    });
    expect(findLogs(consoleErrorSpy.mock.calls, 'Discarding MCP OAuth client registered with the legacy pending redirect')).toHaveLength(1);
    expect(findProviderRegistrationLogs(consoleErrorSpy.mock.calls).map((call) => call[1])).toEqual([
      { issuer: fakeServer.issuer, registration: 'dynamic-registration' },
    ]);
    recordEvidence(
      `case(g): registeredRedirectUris=${JSON.stringify(fakeServer.registeredRedirectUris)} authorizeRedirectUris=${JSON.stringify(fakeServer.authorizeRedirectUris)} authorizeClientIds=${JSON.stringify(fakeServer.authorizeClientIds)} registerCount=${fakeServer.registerCount}`,
    );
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
