// 最小假 OAuth MCP 服务端（N-CONNECTOR-POLISH-AUDIT-FU4-SCOPE）：
// 401 挑战只声明 read；write_page 工具要求 write scope，缺失时回 403 insufficient_scope scope="write"。
// 记录每次 /authorize 请求的 scope，证明「重新授权」真的请求了缺的 scope。
// /authorize 对本服务登记过的客户端按登记的 redirect_uris 逐字比对（与 Atlassian 一致：连端口都要相同），
// 不一致回 400 invalid_request——此前不校验，登记了占位回调地址的缺陷因此在单测里看不见。
import http from 'node:http';
import type { AddressInfo } from 'node:net';

interface FakeOAuthMcpServerOptions {
  clientIdMetadataDocumentSupported?: boolean;
}

export interface FakeAuthorizeObservation {
  redirectUri: string;
  status: number;
  redirectLocationHost?: string;
  redirectLocationPort?: number;
  redirectLocationPath?: string;
  redirectMatchesRedirectUri: boolean;
}

export interface FakeOAuthMcpServer {
  url: string;
  issuer: string;
  authorizeScopes: string[];
  authorizeClientIds: string[];
  readonly registerCount: number;
  /** 每次 /register 请求体里的 redirect_uris。 */
  registeredRedirectUris: string[][];
  /** 每次 /authorize 请求的 redirect_uri。 */
  authorizeRedirectUris: string[];
  /** 每次 /authorize 的脱敏结果：状态、回环跳转端口与 redirect_uri 是否一致；不含 code/state。 */
  authorizeObservations: FakeAuthorizeObservation[];
  /** 让 /register 回指定状态与原文（如 Figma 的 403 Forbidden）；undefined 恢复正常登记。 */
  rejectRegistration(response?: { status: number; body: string }): void;
  /** 让 /authorize 回指定状态与原文；undefined 恢复正常的 302 回环跳转。 */
  rejectAuthorization(response?: { status: number; body: string }): void;
  toolCallStatuses: number[];
  /** 服务端丢弃所有已签发 token：此后带旧 token 的请求回 401（过期与撤销在线上不可区分）。 */
  revokeAllTokens(): void;
  failTokenEndpoint: boolean;
  readonly refreshCount: number;
  close(): Promise<void>;
}

export async function startFakeOAuthMcpServer(
  port = 0,
  options: FakeOAuthMcpServerOptions = {},
): Promise<FakeOAuthMcpServer> {
  const codes = new Map<string, string>();
  const tokens = new Map<string, string>();
  const authorizeScopes: string[] = [];
  const authorizeClientIds: string[] = [];
  const toolCallStatuses: number[] = [];
  let registerCount = 0;
  let refreshCount = 0;
  let failTokenEndpoint = false;
  const registeredRedirectUris: string[][] = [];
  const authorizeRedirectUris: string[] = [];
  const registeredClients = new Map<string, string[]>();
  const authorizeObservations: FakeAuthorizeObservation[] = [];
  let registrationRejection: { status: number; body: string } | undefined;
  let authorizationRejection: { status: number; body: string } | undefined;
  let base = '';

  const readBody = (req: http.IncomingMessage) => new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolve(data));
  });
  const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base || 'http://127.0.0.1');
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        ...(options.clientIdMetadataDocumentSupported
          ? { client_id_metadata_document_supported: true }
          : {}),
      });
    }
    if (url.pathname === '/register') {
      registerCount += 1;
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
      registeredRedirectUris.push(redirectUris);
      if (registrationRejection) {
        res.writeHead(registrationRejection.status, { 'content-type': 'text/plain' });
        return res.end(registrationRejection.body);
      }
      const id = !registeredClients.has('fake-client') && !redirectUris.includes('http://127.0.0.1/oauth-flow-pending')
        ? 'fake-client' : `fake-client-${registerCount}`;
      registeredClients.set(id, redirectUris);
      return json(res, 201, { ...body, client_id: id });
    }
    if (url.pathname === '/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';
      authorizeRedirectUris.push(redirectUri);
      const recordAuthorizeObservation = (status: number, location?: string) => {
        let redirectLocationHost: string | undefined;
        let redirectLocationPort: number | undefined;
        let redirectLocationPath: string | undefined;
        let redirectMatchesRedirectUri = false;
        if (location) {
          const redirectUrl = new URL(location);
          redirectLocationHost = redirectUrl.hostname;
          redirectLocationPort = redirectUrl.port ? Number(redirectUrl.port) : undefined;
          redirectLocationPath = redirectUrl.pathname;
          try {
            const expected = new URL(redirectUri);
            redirectMatchesRedirectUri = redirectUrl.origin === expected.origin && redirectUrl.pathname === expected.pathname;
          } catch {
            redirectMatchesRedirectUri = false;
          }
        }
        authorizeObservations.push({
          redirectUri,
          status,
          ...(redirectLocationHost !== undefined ? { redirectLocationHost } : {}),
          ...(redirectLocationPort !== undefined ? { redirectLocationPort } : {}),
          ...(redirectLocationPath !== undefined ? { redirectLocationPath } : {}),
          redirectMatchesRedirectUri,
        });
      };
      const registered = registeredClients.get(url.searchParams.get('client_id') ?? '');
      if (registered && !registered.includes(redirectUri)) {
        recordAuthorizeObservation(400);
        return json(res, 400, { error: 'invalid_request', error_description: 'Invalid redirect URI' });
      }
      if (authorizationRejection) {
        recordAuthorizeObservation(authorizationRejection.status);
        res.writeHead(authorizationRejection.status, { 'content-type': 'text/plain' });
        return res.end(authorizationRejection.body);
      }
      const scope = url.searchParams.get('scope') ?? '';
      authorizeScopes.push(scope);
      authorizeClientIds.push(url.searchParams.get('client_id') ?? '');
      const code = `code-${authorizeScopes.length}`;
      codes.set(code, scope);
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
      const location = redirect.toString();
      recordAuthorizeObservation(302, location);
      res.writeHead(302, { location });
      return res.end();
    }
    if (url.pathname === '/token') {
      const form = new URLSearchParams(await readBody(req));
      const refreshing = form.get('grant_type') === 'refresh_token';
      if (refreshing) refreshCount += 1;
      if (failTokenEndpoint) return json(res, 503, { error: 'server_error' });
      const scope = refreshing
        ? form.get('refresh_token') === 'refresh' ? 'read' : undefined
        : codes.get(form.get('code') ?? '');
      if (scope === undefined) return json(res, 400, { error: 'invalid_grant' });
      const accessToken = `at-${tokens.size + 1}`;
      tokens.set(accessToken, scope);
      return json(res, 200, { access_token: accessToken, token_type: 'Bearer', scope });
    }
    if (url.pathname === '/mcp' && req.method === 'POST') {
      const metadata = `resource_metadata="${base}/.well-known/oauth-protected-resource"`;
      const granted = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (granted === undefined) {
        return json(res, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer ${metadata}, scope="read"` });
      }
      const message = JSON.parse(await readBody(req)) as { id?: number; method: string; params?: { name?: string } };
      if (message.id === undefined) { res.writeHead(202); return res.end(); }
      if (message.method === 'initialize') {
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-notion', version: '1' } } });
      }
      if (message.method === 'tools/list') {
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'write_page', description: 'Edit a page', inputSchema: { type: 'object', properties: {} } }] } });
      }
      if (message.method === 'tools/call') {
        if (!granted.split(' ').includes('write')) {
          toolCallStatuses.push(403);
          return json(res, 403, { error: 'insufficient_scope' }, { 'www-authenticate': `Bearer error="insufficient_scope", scope="write", ${metadata}` });
        }
        toolCallStatuses.push(200);
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'page edited' }] } });
      }
      return json(res, 200, { jsonrpc: '2.0', id: message.id, result: {} });
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${base}/mcp`,
    issuer: base,
    authorizeScopes,
    authorizeClientIds,
    get refreshCount() { return refreshCount; },
    get failTokenEndpoint() { return failTokenEndpoint; },
    set failTokenEndpoint(value) { failTokenEndpoint = value; },
    get registerCount() { return registerCount; },
    registeredRedirectUris,
    authorizeRedirectUris,
    authorizeObservations,
    rejectRegistration: (response) => { registrationRejection = response; },
    rejectAuthorization: (response) => { authorizationRejection = response; },
    toolCallStatuses,
    revokeAllTokens: () => { tokens.clear(); },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
