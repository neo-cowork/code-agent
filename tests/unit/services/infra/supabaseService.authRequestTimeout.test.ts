// Real auth-js + local HTTP stub, entered through AuthService: a hung GoTrue refresh must not hold
// auth-js's session lock past the session-fetch budget, so the next revalidation sends a NEW refresh.
import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../../../src/host/services/infra/supabaseService';
import { AUTH_TIMEOUTS } from '../../../../src/shared/constants';

const state = vi.hoisted(() => ({ values: new Map<string, string>() }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', () => ({ createLogger: () => log }));
vi.mock('../../../../src/host/platform', () => ({ shell: { openExternal: vi.fn() } }));
vi.mock('../../../../src/host/services/cloudRun/cloudRunLedger', () => ({ bindCloudRunAccountSource: vi.fn() }));
vi.mock('../../../../src/host/services/core', () => ({
  getConfigService: () => ({ getSettings: () => ({}) }),
  getSecureStorage: () => ({
    get: (key: string) => state.values.get(key),
    set: (key: string, value: string) => state.values.set(key, value),
    delete: (key: string) => { state.values.delete(key); },
    getItem: async (key: string) => state.values.get(key) ?? null,
    setItem: async (key: string, value: string) => { state.values.set(key, value); },
    removeItem: async (key: string) => { state.values.delete(key); },
    getSessionFromKeychain: async () => null,
    saveSessionToKeychain: async () => {},
    clearSessionFromKeychain: async () => {},
    hasStoredSupabaseSession: async () => state.values.has('sb-127-auth-token'),
    hasAnyPastLoginTrace: () => false,
  }),
}));

const user = { id: 'hang-user', email: 'hang@example.test', aud: 'authenticated', role: 'authenticated' };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Supabase auth request timeout (hung GoTrue refresh)', () => {
  const servers: Array<http.Server | net.Server> = [];
  const rawSockets = new Set<net.Socket>();
  let client: SupabaseClient<Database> | undefined;

  beforeEach(() => {
    vi.resetModules(); vi.clearAllMocks(); state.values.clear();
  });
  afterEach(async () => {
    if (client) { await client.auth.stopAutoRefresh(); client.realtime.disconnect(); client = undefined; }
    for (const socket of rawSockets) socket.destroy();
    rawSockets.clear();
    for (const s of servers.splice(0)) {
      if (s instanceof http.Server) s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    vi.unstubAllEnvs();
  });

  it('after the network comes back, the next revalidateSession sends a fresh refresh and verifies within the budget', async () => {
    vi.stubEnv('DISABLE_PROXY', 'true');
    let online = false;
    let answeredRefreshes = 0;
    let hungClosedByClient = 0;
    const s = http.createServer((req, res) => {
      req.resume();
      if (!online) {
        // Accept and never answer; the stub never destroys these sockets itself.
        req.socket.on('close', () => { hungClosedByClient += 1; });
        return;
      }
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/auth/v1/token')) {
        answeredRefreshes += 1;
        res.end(JSON.stringify({ access_token: 'fresh-access', refresh_token: 'fresh-refresh', token_type: 'bearer',
          expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
        return;
      }
      res.end(JSON.stringify({ id: user.id, username: 'hang-admin', is_admin: true }));
    });
    servers.push(s);
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const address = s.address();
    if (!address || typeof address === 'string') throw new Error('stub missing port');

    state.values.set('auth.user', JSON.stringify({ ...user, username: 'hang-admin', isAdmin: true }));
    state.values.set('sb-127-auth-token', JSON.stringify({ access_token: 'expired-access', refresh_token: 'retained-refresh',
      expires_at: 1, token_type: 'bearer', user }));
    const { initSupabase } = await import('../../../../src/host/services/infra/supabaseService');
    client = initSupabase(`http://127.0.0.1:${address.port}`, 'local-anon');
    const { getAuthService } = await import('../../../../src/host/services/auth/authService');
    const auth = getAuthService();
    await auth.initialize();

    // Network hung: the first revalidation can only defer.
    await expect(auth.revalidateSession()).resolves.toBe('deferred');
    expect(auth.hasVerifiedSession()).toBe(false);

    // Network restored (hung sockets stay open on the server side), user clicks Retry.
    online = true;
    const startedAt = Date.now();
    const outcome = await auth.revalidateSession();
    const elapsed = Date.now() - startedAt;

    expect(outcome).toBe('verified');
    expect(elapsed).toBeLessThan(AUTH_TIMEOUTS.SESSION_FETCH_MS + AUTH_TIMEOUTS.REVALIDATE_REACHABLE_EXTRA_MS);
    expect(answeredRefreshes).toBeGreaterThanOrEqual(1);
    expect(hungClosedByClient).toBeGreaterThanOrEqual(1);
    expect(auth.hasVerifiedSession()).toBe(true);
    expect(auth.getCurrentUser()?.isAdmin).toBe(true);
  }, 30_000);

  it('a slow but alive refresh is not cut short (no retry with the already-rotated refresh token)', async () => {
    vi.stubEnv('DISABLE_PROXY', 'true');
    // Slower than the probe cap, well inside the refresh cap: GoTrue rotates the token on receipt, so aborting
    // here and retrying with the old token risks refresh-token reuse detection on a slow (proxied) link.
    const slowMs = AUTH_TIMEOUTS.AUTH_BACKEND_PROBE_MS + 1_500;
    const sentRefreshTokens: string[] = [];
    const s = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url?.startsWith('/auth/v1/token?grant_type=refresh_token')) {
          sentRefreshTokens.push(JSON.parse(body).refresh_token);
          setTimeout(() => {
            res.end(JSON.stringify({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', token_type: 'bearer',
              expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
          }, slowMs);
          return;
        }
        res.end(JSON.stringify({ id: user.id, username: 'slow-admin', is_admin: true }));
      });
    });
    servers.push(s);
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const address = s.address();
    if (!address || typeof address === 'string') throw new Error('stub missing port');
    state.values.set('auth.user', JSON.stringify({ ...user, username: 'slow-admin', isAdmin: true }));
    state.values.set('sb-127-auth-token', JSON.stringify({ access_token: 'expired-access', refresh_token: 'retained-refresh',
      expires_at: 1, token_type: 'bearer', user }));
    const { initSupabase } = await import('../../../../src/host/services/infra/supabaseService');
    client = initSupabase(`http://127.0.0.1:${address.port}`, 'local-anon');
    const { getAuthService } = await import('../../../../src/host/services/auth/authService');
    const auth = getAuthService();
    await auth.initialize();

    await expect(auth.revalidateSession()).resolves.toBe('verified');
    expect(sentRefreshTokens).toEqual(['retained-refresh']);
    expect(state.values.has('sb-127-auth-token')).toBe(true);
  }, 30_000);

  it('does not cap user-initiated GoTrue calls: a slow password sign-in still succeeds', async () => {
    vi.stubEnv('DISABLE_PROXY', 'true');
    // GoTrue behind a proxy can take several seconds for /token?grant_type=password (and /signup, /recover)
    const slowMs = AUTH_TIMEOUTS.SUPABASE_AUTH_REFRESH_MS + 1_500;
    const s = http.createServer((req, res) => {
      req.resume();
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/auth/v1/token?grant_type=password')) {
        setTimeout(() => {
          res.end(JSON.stringify({ access_token: 'slow-access', refresh_token: 'slow-refresh', token_type: 'bearer',
            expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
        }, slowMs);
        return;
      }
      res.end('{}');
    });
    servers.push(s);
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const address = s.address();
    if (!address || typeof address === 'string') throw new Error('stub missing port');

    const { initSupabase } = await import('../../../../src/host/services/infra/supabaseService');
    client = initSupabase(`http://127.0.0.1:${address.port}`, 'local-anon');
    const startedAt = Date.now();
    const { data, error } = await client.auth.signInWithPassword({ email: user.email, password: 'stub-password' });

    expect(error).toBeNull();
    expect(data.user?.id).toBe(user.id);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(slowMs);
  }, 30_000);

  it('bounds GoTrue requests sent through the proxy fetch too (hung tunnelled request is closed by the client)', async () => {
    let targetClosed = 0;
    const target = http.createServer((req) => {
      req.resume();
      req.socket.on('close', () => { targetClosed += 1; }); // accept, never answer
    });
    // Minimal CONNECT proxy: tunnels to the hanging target like a local proxy would.
    const proxy = net.createServer((socket) => {
      rawSockets.add(socket);
      socket.once('data', (head) => {
        const [host, port] = head.toString('latin1').split(' ')[1].split(':');
        const upstream = net.connect(Number(port), host, () => {
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          upstream.pipe(socket); socket.pipe(upstream);
        });
        rawSockets.add(upstream);
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
      });
    });
    servers.push(target, proxy);
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const targetAddress = target.address();
    const proxyAddress = proxy.address();
    if (!targetAddress || typeof targetAddress === 'string' || !proxyAddress || typeof proxyAddress === 'string') {
      throw new Error('stub missing port');
    }
    vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${proxyAddress.port}`);
    vi.stubEnv('HTTPS_PROXY', '');
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('DISABLE_PROXY', '');

    const { initSupabase } = await import('../../../../src/host/services/infra/supabaseService');
    client = initSupabase(`http://127.0.0.1:${targetAddress.port}`, 'local-anon');
    const startedAt = Date.now();
    const outcome = await Promise.race([
      client.auth.getUser('some-access-token').then(({ error }) => (error ? `error:${error.name}` : 'ok')),
      sleep(AUTH_TIMEOUTS.SUPABASE_AUTH_REFRESH_MS + 2_000).then(() => 'still-hanging'),
    ]);

    expect(outcome).toBe('error:AuthRetryableFetchError');
    expect(Date.now() - startedAt).toBeLessThan(AUTH_TIMEOUTS.SUPABASE_AUTH_REFRESH_MS + 2_000);
    await vi.waitFor(() => expect(targetClosed).toBeGreaterThanOrEqual(1));
  }, 30_000);
});
