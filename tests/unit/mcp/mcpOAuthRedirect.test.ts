import { createServer, type AddressInfo, type Server } from 'node:net';
import { auth, UnauthorizedError } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  McpOAuthAuthorizationDeclinedError,
  McpOAuthCoordinator,
  type McpOAuthCallbackResult,
} from '../../../src/host/mcp/mcpOAuthCoordinator';
import { createOAuthProviderForServer } from '../../../src/host/mcp/mcpOAuthProvider';
import { startFakeOAuthMcpServer, type FakeOAuthMcpServer } from './fakeOAuthMcpServer';

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock('../../../src/host/services/core/secureStorage', () => ({ getSecureStorage: () => storage }));

const identity = 'local:redirect';
const prefix = `mcp-oauth:${identity}:`;
const tokenKey = prefix + 'tokens';
const legacy = 'http://127.0.0.1/oauth-flow-pending';
let server: FakeOAuthMcpServer;
let clientKey: string;
let holder: Server;
let coordinator: McpOAuthCoordinator;

async function occupy(port = 0) {
  await new Promise<void>((resolve, reject) => {
    holder.once('error', reject).listen(port, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${(holder.address() as AddressInfo).port}/callback`;
}

async function seed(uri: string, refresh = false) {
  const { issuer } = server;
  const result = await fetch(issuer + '/register', {
    method: 'POST',
    body: JSON.stringify({ redirect_uris: [uri] }),
  });
  const client = await result.json();
  storage.set(clientKey, JSON.stringify({ ...client, issuer }, null, 2));
  storage.set(tokenKey, JSON.stringify({
    access_token: 'expired', token_type: 'Bearer', issuer,
    ...(refresh ? { refresh_token: 'refresh' } : {}),
  }, null, 2));
}

function credentials() {
  return [storage.get(clientKey), storage.get(tokenKey)];
}

function setup(options: { silent?: boolean; decline?: boolean; timeoutMs?: number } = {}) {
  let callback: Promise<McpOAuthCallbackResult> | undefined;
  let location: string | null = null;
  coordinator = new McpOAuthCoordinator({
    timeoutMs: options.timeoutMs,
    openAuthorization: async url => {
      if (options.decline) throw new McpOAuthAuthorizationDeclinedError();
      const response = await fetch(url, { redirect: 'manual' });
      expect(response.status).toBe(302);
      location = response.headers.get('location');
    },
  });
  const onInvalidateTokens = vi.fn();
  const begin = vi.spyOn(coordinator, 'beginFlow');
  const provider = createOAuthProviderForServer({
    name: 'local', type: 'http-streamable', serverUrl: server.url, enabled: true, auth: 'oauth',
  }, identity, coordinator, {
    onInvalidateTokens,
    allowInteractiveRedirect: () => !options.silent,
    onAuthorizationStarted: pending => {
      callback = pending;
      void pending.catch(() => {});
    },
  });
  const run = () => auth(provider, { serverUrl: server.url });
  const complete = async (exchangingProvider = provider) => {
    if (!location || !callback) throw new Error('No authorization callback');
    await fetch(location);
    const { code } = await callback;
    return auth(exchangingProvider, { serverUrl: server.url, authorizationCode: code });
  };
  return { provider, run, begin, complete, onInvalidateTokens, callback: () => callback };
}

beforeEach(async () => {
  storage.clear();
  holder = createServer();
  server = await startFakeOAuthMcpServer();
  storage.set(prefix + 'issuer', server.issuer);
  clientKey = prefix + 'issuer:' + encodeURIComponent(server.issuer) + ':client-info';
});

afterEach(async () => {
  coordinator?.cancelFlowForServerIdentity(identity);
  holder.close();
  await server.close();
});

describe('exact OAuth callback registration', () => {
  it('replaces a busy registered port before redirect', async () => {
    await seed(await occupy());
    const { run } = setup();
    await expect(run()).resolves.toBe('REDIRECT');
    expect(server.registerCount).toBe(2);
    expect(server.registeredRedirectUris[1]).toEqual(server.authorizeRedirectUris);
    expect(server.authorizeClientIds).toEqual(['fake-client-2']);
  });

  it('registers only the bound port when the first selection is busy', async () => {
    const { provider, run } = setup();
    const selected = provider.redirectUrl;
    await occupy(Number(new URL(selected).port));
    await expect(run()).resolves.toBe('REDIRECT');
    expect(server.registeredRedirectUris).toEqual([server.authorizeRedirectUris]);
    expect(server.authorizeRedirectUris[0]).not.toBe(selected);
  });

  it('replaces a legacy client after refresh 503 and commits the new pair on exchange', async () => {
    await seed(legacy, true);
    server.failTokenEndpoint = true;
    const { run, complete } = setup();
    await expect(run()).resolves.toBe('REDIRECT');
    expect(server.refreshCount).toBe(1);
    expect(server.registerCount).toBe(2);
    expect(server.registeredRedirectUris[1]).toEqual(server.authorizeRedirectUris);
    server.failTokenEndpoint = false;
    await expect(complete()).resolves.toBe('AUTHORIZED');
    expect(JSON.parse(storage.get(clientKey) ?? '{}')).toMatchObject({ client_id: server.authorizeClientIds[0] });
    expect(JSON.parse(storage.get(tokenKey) ?? '{}')).toMatchObject({ access_token: 'at-1' });
    expect(JSON.parse(storage.get(tokenKey) ?? '{}')).not.toHaveProperty('refresh_token');
  });

  it('keeps the replacement for a new transport finishing the same flow', async () => {
    await seed(legacy, true);
    server.failTokenEndpoint = true;
    const { run, complete } = setup();
    await expect(run()).resolves.toBe('REDIRECT');
    const retry = createOAuthProviderForServer({
      name: 'local', type: 'http-streamable', serverUrl: server.url, enabled: true, auth: 'oauth',
    }, identity, coordinator);
    await expect(auth(retry, { serverUrl: server.url })).resolves.toBe('REDIRECT');
    expect(server.registerCount).toBe(2);
    expect(server.authorizeClientIds).toEqual(['fake-client', 'fake-client']);
    server.failTokenEndpoint = false;
    await expect(complete(retry)).resolves.toBe('AUTHORIZED');
    expect(JSON.parse(storage.get(clientKey) ?? '{}').client_id).toBe('fake-client');
  });

  it.each(['busy', 'legacy'])('lets a new transport replace a %s registration after the first registration attempt failed', async kind => {
    await seed(kind === 'legacy' ? legacy : await occupy(), kind === 'legacy');
    const old = credentials();
    server.failTokenEndpoint = true;
    server.rejectRegistration({ status: 503, body: 'Service Unavailable' });
    const first = setup();
    await expect(first.run()).rejects.toThrow();
    expect(server.registerCount).toBe(2);
    expect(coordinator.getFlowForServerIdentity(identity)).toBeDefined();
    expect(credentials()).toEqual(old);

    server.rejectRegistration();
    let callback: Promise<McpOAuthCallbackResult> | undefined;
    const retry = createOAuthProviderForServer({
      name: 'local', type: 'http-streamable', serverUrl: server.url, enabled: true, auth: 'oauth',
    }, identity, coordinator, {
      onAuthorizationStarted: pending => {
        callback = pending;
        void pending.catch(() => {});
      },
    });
    await expect(auth(retry, { serverUrl: server.url })).resolves.toBe('REDIRECT');
    expect(server.registerCount).toBe(3);
    expect(server.registeredRedirectUris[2]).toEqual(server.authorizeRedirectUris);
    expect(server.authorizeClientIds).toHaveLength(1);
    expect(server.authorizeClientIds).not.toContain(JSON.parse(old[0] ?? '{}').client_id);
    coordinator.cancelFlowForServerIdentity(identity);
    await expect(callback).rejects.toThrow(/cancelled/);
    expect(credentials()).toEqual(old);
  });

  it.each(['busy', 'legacy'])('uses the invalid_grant retry to replace a %s registration', async kind => {
    await seed(kind === 'legacy' ? legacy : await occupy(), true);
    storage.set(tokenKey, JSON.stringify({ ...JSON.parse(storage.get(tokenKey) ?? '{}'), refresh_token: 'revoked' }));
    const old = credentials();
    const { run, callback } = setup();
    await expect(run()).resolves.toBe('REDIRECT');
    expect(server.refreshCount).toBe(1);
    expect(server.registerCount).toBe(2);
    expect(server.registeredRedirectUris[1]).toEqual(server.authorizeRedirectUris);
    coordinator.cancelFlowForServerIdentity(identity);
    await expect(callback()).rejects.toThrow(/cancelled/);
    expect(credentials()).toEqual(old);
  });

  it('reports silent invalid_grant without deleting credentials or binding', async () => {
    await seed(legacy, true);
    storage.set(tokenKey, JSON.stringify({ ...JSON.parse(storage.get(tokenKey) ?? '{}'), refresh_token: 'revoked' }));
    const old = credentials();
    const { run, begin, onInvalidateTokens } = setup({ silent: true });
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(onInvalidateTokens).toHaveBeenCalledTimes(1);
    expect(begin).not.toHaveBeenCalled();
    expect(server.registerCount).toBe(1);
    expect(credentials()).toEqual(old);
  });

  it('refreshes silently with the legacy registration', async () => {
    await seed(legacy, true);
    const [old] = credentials();
    const { run, begin } = setup({ silent: true });
    await expect(run()).resolves.toBe('AUTHORIZED');
    expect(server.refreshCount).toBe(1);
    expect(server.registerCount).toBe(1);
    expect(begin).not.toHaveBeenCalled();
    expect(storage.get(clientKey)).toBe(old);
  });

  it.each(['decline', 'cancel', 'timeout', 'exchange failure', 'caller dropped tokens'])('restores bytes on %s', async end => {
    await seed(legacy, true);
    if (end === 'caller dropped tokens') storage.delete(tokenKey);
    const old = credentials();
    server.failTokenEndpoint = true;
    const { run, complete, callback } = setup({ decline: end === 'decline', timeoutMs: end === 'timeout' ? 300 : undefined });
    if (end === 'decline') {
      await expect(run()).rejects.toBeInstanceOf(McpOAuthAuthorizationDeclinedError);
    } else {
      await expect(run()).resolves.toBe('REDIRECT');
      if (end === 'exchange failure') {
        await expect(complete()).rejects.toThrow();
      } else {
        if (end !== 'timeout') coordinator.cancelFlowForServerIdentity(identity);
        await expect(callback()).rejects.toThrow(end === 'timeout' ? /timed out/ : /cancelled/);
      }
    }
    expect(server.registerCount).toBe(2);
    expect(credentials()).toEqual(old);
  });

  it('leaves a newer pair alone on cancellation', async () => {
    await seed(await occupy());
    const { run, callback } = setup();
    await run();
    await seed(legacy, true);
    const newer = credentials();
    coordinator.cancelFlowForServerIdentity(identity);
    await expect(callback()).rejects.toThrow(/cancelled/);
    expect(credentials()).toEqual(newer);
  });

  it.each(['busy', 'legacy'])('defers silent %s authorization before bind', async kind => {
    await seed(kind === 'legacy' ? legacy : await occupy(), kind === 'legacy');
    const old = credentials();
    server.failTokenEndpoint = true;
    const { run, begin } = setup({ silent: true });
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(begin).not.toHaveBeenCalled();
    expect(server.registerCount).toBe(1);
    expect(credentials()).toEqual(old);
  });

  it.each(['hosted', 'portless'])('keeps a %s client and tokens on fallback', async kind => {
    const { provider, run } = setup();
    storage.set(clientKey, JSON.stringify({
      client_id: provider.clientMetadataUrl, issuer: server.issuer,
      ...(kind === 'portless' ? { redirect_uris: ['http://127.0.0.1/callback'] } : {}),
    }));
    storage.set(tokenKey, JSON.stringify({ access_token: 'expired', token_type: 'Bearer', issuer: server.issuer }));
    const old = credentials();
    await occupy(Number(new URL(provider.redirectUrl).port));
    await expect(run()).resolves.toBe('REDIRECT');
    expect(server.registerCount).toBe(0);
    expect(credentials()).toEqual(old);
  });
});
