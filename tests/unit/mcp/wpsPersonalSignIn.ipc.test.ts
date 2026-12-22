// Evidence class: hermetic-protocol. Real mcp IPC routes, MCPClient, config file, config service and encrypted
// storage in a temporary data directory; only the network (fakeWpsServices) and openExternal are faked.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => {
  const { mkdtempSync } = process.getBuiltinModule('node:fs');
  const { tmpdir } = process.getBuiltinModule('node:os');
  const { join } = process.getBuiltinModule('node:path');
  // Read once and cached by the platform layer, so it must exist before the first import.
  const directory = mkdtempSync(join(tmpdir(), 'neo-wps-sign-in-'));
  process.env.CODE_AGENT_DATA_DIR = directory;
  return { directory, open: vi.fn(async (_url: string) => {}) };
});
// The shared setup points encrypted storage at one folder for every test file; use this file's own directory.
vi.unmock('electron');
vi.mock('../../../src/host/platform/nativeShell', () => ({ openExternal: fixture.open }));

import { registerMcpHandlers } from '../../../src/host/ipc/mcp.ipc';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { requireStoredWpsPersonalToken } from '../../../src/host/mcp/wpsPersonalSignIn';
import { getConfigService } from '../../../src/host/services/core/configService';
import { WPS_PERSONAL, WPS_PERSONAL_SIGN_IN_ERRORS } from '../../../src/shared/constants';
import { findRecommendedMcpServer } from '../../../src/shared/constants/mcpCatalog';
import { startFakeWpsServices, type FakeWpsServices } from './fakeWpsServices';

const TOKEN = 'fixture-wps-token-value';
const SECRET_REF = 'secureref:mcp_kdocs.Authorization';
const configPath = path.join(fixture.directory, 'mcp.json');
const client = getMCPClient();
let wps: FakeWpsServices;
let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

type Reply = { success: boolean; data?: Record<string, unknown> & Array<Record<string, unknown>>; error?: { code: string; message: string } };

async function invoke(action: string, payload?: unknown): Promise<Reply> {
  const ipcMain = { handle: vi.fn() };
  registerMcpHandlers(ipcMain as never);
  const handler = ipcMain.handle.mock.calls[0][1] as (event: unknown, request: unknown) => Promise<Reply>;
  return handler({}, { action, payload });
}

/** What the editor sends when the user adds the card and saves it unchanged. */
function addKdocs(overrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const { type, url, auth, headers } = findRecommendedMcpServer('kdocs')!.connection!;
  return invoke('addServer', { scope: 'user', config: { name: 'kdocs', type, url, auth, headers, ...overrides }, ...extra });
}

const enable = () => invoke('setServerEnabled', { serverName: 'kdocs', enabled: true });

/** Start something that signs in and move the clock through `polls` waits instead of sitting through them. */
async function throughPolls<T>(start: () => Promise<T>, polls: number): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const opened = fixture.open.mock.calls.length;
  const result = start();
  await vi.waitFor(() => expect(fixture.open.mock.calls.length).toBeGreaterThan(opened));
  await vi.advanceTimersByTimeAsync(WPS_PERSONAL.POLL_INTERVAL_MS * polls);
  vi.useRealTimers();
  return result;
}
const storedToken = () => getConfigService().getIntegration('mcp_kdocs')?.Authorization;
const summary = async () => (await invoke('getServerStates')).data!.find(
  (state) => (state.config as { name: string }).name === 'kdocs',
);

async function expectSwitch(enabled: boolean) {
  const raw = await fs.readFile(configPath, 'utf8');
  const [entry] = (JSON.parse(raw) as { servers: Array<{ enabled: boolean; headers: Record<string, string> }> }).servers;
  expect(entry.enabled).toBe(enabled);
  expect(entry.headers).toEqual({ [WPS_PERSONAL.SKILL_VERSION_HEADER]: '1.6.14', Authorization: SECRET_REF });
  expect(raw).not.toContain(TOKEN);
  expect(client.getServerState('kdocs')?.config.enabled).toBe(enabled);
  expect(client.isConnected('kdocs')).toBe(enabled);
}

beforeAll(async () => { wps = await startFakeWpsServices(); });
afterAll(async () => {
  await wps.close();
  await fs.rm(fixture.directory, { recursive: true, force: true });
});
beforeEach(async () => {
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
  fixture.open.mockReset().mockResolvedValue(undefined);
  wps.validTokens.clear();
  wps.exchangeCodes.length = 0;
  wps.mcpHeaders.length = 0;
  wps.answerExchangeWith({ body: { code: 202, message: 'waiting for login' } });
  await fs.writeFile(configPath, '{}');
});
afterEach(async () => {
  vi.useRealTimers();
  await invoke('removeServer', { serverName: 'kdocs' });
  // No outcome may leak the token, the one-time code or the page address into a log line.
  const logged = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
  consoleSpies.forEach((spy) => spy.mockRestore());
  expect(logged).not.toContain(TOKEN);
  expect(logged).not.toContain('auth_code=');
  for (const code of wps.exchangeCodes) expect(logged).not.toContain(code);
});

describe('turning on Kingsoft Docs through setServerEnabled', () => {
  it('202 then 200: opens the page once, polls with the same code, connects and turns the switch on', async () => {
    wps.validTokens.add(TOKEN);
    wps.answerExchangeWith(
      { body: { code: 202, message: 'waiting for login' } },
      { body: { code: 200, data: { token: TOKEN, expires_in: 31536000 } } },
    );
    expect((await addKdocs()).success).toBe(true);
    await expectSwitch(false);
    expect(await summary()).toMatchObject({ authMode: 'oauth', hasOAuthTokens: false });

    await expect(throughPolls(enable, 2)).resolves.toMatchObject({ success: true, data: { status: 'connected' } });
    await expectSwitch(true);

    expect(fixture.open).toHaveBeenCalledTimes(1);
    const page = new URL(fixture.open.mock.calls[0][0]);
    expect(page.origin + page.pathname).toBe('https://mcp-center.wps.cn/kdocs-auth/auth-guide');
    const code = page.searchParams.get('auth_code');
    expect(code).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(wps.exchangeCodes).toEqual([code, code]);
    expect(storedToken()).toBe(`Bearer ${TOKEN}`);
    expect(wps.mcpHeaders[0]).toEqual({ authorization: `Bearer ${TOKEN}`, skillVersion: '1.6.14' });
    const state = await summary();
    expect(state).toMatchObject({ authMode: 'oauth', hasOAuthTokens: true, config: { auth: 'wps-personal' } });
    expect(JSON.stringify(state)).not.toContain(TOKEN);

    // Off and on again: the stored sign-in is reused.
    await invoke('setServerEnabled', { serverName: 'kdocs', enabled: false });
    await expect(enable()).resolves.toMatchObject({ data: { status: 'connected' } });
    expect(fixture.open).toHaveBeenCalledTimes(1);
  });

  it('keeps polling over 5xx and dropped connections, and reads a token at the top level', async () => {
    wps.answerExchangeWith(
      { status: 502 },
      'network-error',
      { body: { code: 503, message: 'busy' } },
      { body: { code: 200, token: TOKEN, expires_in: 31536000 } },
    );
    await addKdocs();
    await expect(throughPolls(enable, 4)).resolves.toMatchObject({ data: { status: 'connected' } });
    expect(wps.exchangeCodes).toHaveLength(4);
    await expectSwitch(true);
  });

  it.each([
    { label: '409 cancelled in the browser', code: 409, status: 'authorization_not_completed', reason: 'declined_in_browser' },
    { label: '403 enterprise account', code: 403, status: 'personal_account_required', reason: 'enterprise_account' },
    { label: 'any other code', code: 400, status: 'authorization_not_completed', reason: 'exchange_code_400_http_200' },
  ])('$label returns $status and leaves the switch off', async ({ code, status, reason }) => {
    wps.answerExchangeWith({ body: { code, message: 'no' } });
    await addKdocs();
    await expect(throughPolls(enable, 1)).resolves.toEqual({ success: true, data: { success: true, status } });
    await expectSwitch(false);
    expect(storedToken()).toBeUndefined();
    expect(wps.mcpHeaders).toEqual([]);
    expect(JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls))).toContain(reason);
  });

  it('gives up after 300 seconds without an answer and leaves the switch off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await addKdocs();
    const result = enable();
    const settled = vi.fn();
    void result.then(settled);
    await vi.waitFor(() => expect(fixture.open).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(WPS_PERSONAL.SIGN_IN_TIMEOUT_MS - WPS_PERSONAL.POLL_INTERVAL_MS);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WPS_PERSONAL.POLL_INTERVAL_MS);
    await expect(result).resolves.toMatchObject({ success: true, data: { status: 'authorization_not_completed' } });
    vi.useRealTimers();
    expect(wps.exchangeCodes).toHaveLength(150);
    await expectSwitch(false);
  });

  it.each(['cancelServerInstall', 'switching off', 'signOutServer'])('%s stops the sign-in and ignores a later token', async (action) => {
    await addKdocs();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const result = enable();
    await vi.waitFor(() => expect(wps.exchangeCodes.length).toBeGreaterThan(0), { timeout: 5_000 });
    wps.answerExchangeWith({ body: { code: 200, data: { token: TOKEN } } });
    if (action === 'switching off') await invoke('setServerEnabled', { serverName: 'kdocs', enabled: false });
    else await invoke(action, { serverName: 'kdocs' });
    await expect(result).resolves.toMatchObject({ success: true, data: { status: 'authorization_not_completed' } });
    const polls = wps.exchangeCodes.length;
    await vi.advanceTimersByTimeAsync(WPS_PERSONAL.POLL_INTERVAL_MS * 3);
    expect(wps.exchangeCodes).toHaveLength(polls);
    expect(storedToken()).toBeUndefined();
    await expectSwitch(false);
  });
});

describe('the stored Kingsoft Docs sign-in', () => {
  async function signedIn() {
    wps.validTokens.add(TOKEN);
    wps.answerExchangeWith({ body: { code: 200, data: { token: TOKEN } } });
    await addKdocs();
    await throughPolls(enable, 1);
    expect(storedToken()).toBe(`Bearer ${TOKEN}`);
    fixture.open.mockClear();
  }

  it('signOutServer deletes the token and disconnects; reconnecting asks for a new sign-in', async () => {
    await signedIn();
    await expect(invoke('signOutServer', { serverName: 'kdocs' })).resolves.toMatchObject({
      success: true, data: { success: true, hadOAuthTokens: true },
    });
    expect(storedToken()).toBeUndefined();
    expect(client.isConnected('kdocs')).toBe(false);
    expect(await summary()).toMatchObject({ authMode: 'oauth', hasOAuthTokens: false });

    await expect(throughPolls(() => invoke('reconnectServer', { serverName: 'kdocs' }), 1)).resolves.toMatchObject({ data: { success: true } });
    expect(fixture.open).toHaveBeenCalledTimes(1);
    expect(client.isConnected('kdocs')).toBe(true);
  });

  it('switching off stops a sign-in that Reconnect started and ignores a later token', async () => {
    await signedIn();
    await invoke('signOutServer', { serverName: 'kdocs' });
    wps.answerExchangeWith({ body: { code: 202 } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const reconnect = invoke('reconnectServer', { serverName: 'kdocs' });
    await vi.waitFor(() => expect(fixture.open).toHaveBeenCalledTimes(1));

    await invoke('setServerEnabled', { serverName: 'kdocs', enabled: false });
    wps.answerExchangeWith({ body: { code: 200, data: { token: TOKEN } } });
    await vi.advanceTimersByTimeAsync(WPS_PERSONAL.POLL_INTERVAL_MS * 3);

    await expect(reconnect).resolves.toMatchObject({ data: { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED } });
    expect(storedToken()).toBeUndefined();
    await expectSwitch(false);
  });

  it('a business account on Reconnect is reported as such', async () => {
    await signedIn();
    await invoke('signOutServer', { serverName: 'kdocs' });
    wps.answerExchangeWith({ body: { code: 403 } });
    await expect(throughPolls(() => invoke('reconnectServer', { serverName: 'kdocs' }), 1)).resolves.toMatchObject({
      data: { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.ENTERPRISE_ACCOUNT },
    });
    expect(storedToken()).toBeUndefined();
  });

  it('removeServer deletes the token and the config entry', async () => {
    await signedIn();
    await expect(invoke('removeServer', { serverName: 'kdocs' })).resolves.toMatchObject({ success: true });
    expect(storedToken()).toBeUndefined();
    expect(client.getServerState('kdocs')).toBeUndefined();
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toEqual({ servers: [] });
  });

  it('reauthorizeServer drops the old token first, so a cancelled re-login leaves nothing usable', async () => {
    await signedIn();
    wps.answerExchangeWith({ body: { code: 409 } });
    await expect(throughPolls(() => invoke('reauthorizeServer', { serverName: 'kdocs' }), 1)).resolves.toMatchObject({
      success: true, data: { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED },
    });
    expect(fixture.open).toHaveBeenCalledTimes(1);
    expect(storedToken()).toBeUndefined();
    expect(client.isConnected('kdocs')).toBe(false);
  });
});

describe('stopping Kingsoft Docs after the token arrived but before the connection is up', () => {
  const stop = {
    'signing out': () => invoke('signOutServer', { serverName: 'kdocs' }),
    'switching off': () => invoke('setServerEnabled', { serverName: 'kdocs', enabled: false }),
    removing: () => invoke('removeServer', { serverName: 'kdocs' }),
  };
  const signInAnswer = { body: { code: 200, data: { token: TOKEN } } };

  /** Stop while the handshake is open, then let its late answer arrive: nothing may come back. */
  async function stopThenAnswer(
    action: keyof typeof stop,
    handshake: ReturnType<FakeWpsServices['holdHandshake']>,
    connecting: Promise<Reply>,
  ): Promise<Reply> {
    await handshake.reached;
    await expect(stop[action]()).resolves.toMatchObject({ success: true });
    const requests = wps.mcpHeaders.length;
    handshake.answer();
    const reply = await connecting;
    expect(client.isConnected('kdocs')).toBe(false);
    expect(wps.mcpHeaders).toHaveLength(requests);
    expect(storedToken()).toBe(action === 'switching off' ? `Bearer ${TOKEN}` : undefined);
    return reply;
  }

  it.each(['signing out', 'switching off', 'removing'] as const)('%s cancels the connection started by the switch', async (action) => {
    await addKdocs();
    wps.answerExchangeWith(signInAnswer);
    const handshake = wps.holdHandshake();

    const reply = await stopThenAnswer(action, handshake, throughPolls(enable, 1));

    expect(reply).toMatchObject({ data: { status: 'authorization_not_completed' } });
    if (action === 'removing') expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toEqual({ servers: [] });
    else await expectSwitch(false);
  });

  it.each([
    ['signing out', 'reauthorizeServer'], ['switching off', 'reauthorizeServer'], ['removing', 'reauthorizeServer'],
    ['signing out', 'reconnectServer'],
  ] as const)('%s cancels the connection started by %s', async (action, start) => {
    await addKdocs();
    wps.answerExchangeWith(signInAnswer);
    await throughPolls(enable, 1);
    fixture.open.mockClear();
    const handshake = wps.holdHandshake();
    const connecting = start === 'reauthorizeServer'
      ? throughPolls(() => invoke(start, { serverName: 'kdocs' }), 1)
      : invoke(start, { serverName: 'kdocs' });

    const reply = await stopThenAnswer(action, handshake, connecting);

    expect(reply).toMatchObject({ data: { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED } });
  });

  it('a connection opened by a chat stops sending the token once the user signs out', async () => {
    await addKdocs();
    wps.answerExchangeWith(signInAnswer);
    await throughPolls(enable, 1);
    await client.disconnect('kdocs');
    const handshake = wps.holdHandshake();
    const connecting = client.ensureConnected('kdocs');
    await handshake.reached;
    await invoke('signOutServer', { serverName: 'kdocs' });
    const requests = wps.mcpHeaders.length;
    handshake.answer();
    await connecting;

    await expect(client.callTool('call-1', 'kdocs', 'sheet.get_range_data', {})).resolves.toMatchObject({
      success: false, metadata: { mcpAuthorizationRequired: true },
    });
    expect(wps.mcpHeaders).toHaveLength(requests);
    expect(wps.toolCalls).toEqual([]);
  });

  it.each([
    ['signing out and reconnecting', ['signOutServer', 'reconnectServer']],
    ['signing in again', ['reauthorizeServer']],
  ] as const)('a connection a chat opened for one account stays out after %s with another', async (_label, actions) => {
    const otherToken = 'fixture-other-wps-account';
    wps.validTokens.add(TOKEN).add(otherToken);
    await addKdocs();
    wps.answerExchangeWith(signInAnswer);
    await throughPolls(enable, 1);
    await client.disconnect('kdocs');
    const handshake = wps.holdHandshake();
    const connecting = client.ensureConnected('kdocs');
    await handshake.reached;
    wps.mcpHeaders.length = 0;

    wps.answerExchangeWith({ body: { code: 200, data: { token: otherToken } } });
    const signInAgain = async () => {
      let reply: Reply | undefined;
      for (const action of actions) reply = await invoke(action, { serverName: 'kdocs' });
      return reply;
    };
    await expect(throughPolls(signInAgain, 1)).resolves.toMatchObject({ data: { success: true } });
    handshake.answer();
    await connecting;

    await expect(client.callTool('call-1', 'kdocs', 'sheet.get_range_data', {})).resolves.toMatchObject({ success: true });
    expect(client.getServerState('kdocs')).toMatchObject({ status: 'connected' });
    expect(new Set(wps.mcpHeaders.map((sent) => sent.authorization))).toEqual(new Set([`Bearer ${otherToken}`]));
  });

  it('a second connection attempt that starts after the account changed is refused', async () => {
    const config = {
      name: 'kdocs', type: 'http-streamable', serverUrl: WPS_PERSONAL.MCP_ENDPOINT, auth: 'wps-personal', enabled: true,
      headers: { Authorization: `Bearer ${TOKEN}` },
    } as const;
    const send = vi.fn(async () => new Response('{}'));
    await getConfigService().setIntegration('mcp_kdocs', { Authorization: `Bearer ${TOKEN}` });
    const guarded = requireStoredWpsPersonalToken(config, send);
    await guarded(WPS_PERSONAL.MCP_ENDPOINT);
    expect(send).toHaveBeenCalledTimes(1);

    await getConfigService().setIntegration('mcp_kdocs', { Authorization: 'Bearer fixture-other-wps-account' });
    await expect(guarded(WPS_PERSONAL.MCP_ENDPOINT)).rejects.toMatchObject({ status: 401 });
    expect(() => requireStoredWpsPersonalToken(config, send)).toThrow('has to sign in again');
    expect(send).toHaveBeenCalledTimes(1);
    await getConfigService().deleteIntegration('mcp_kdocs');
  });

  it('turning the switch on after WPS rejected the sign-in drops the old token first', async () => {
    await addKdocs();
    wps.answerExchangeWith(signInAnswer);
    await throughPolls(enable, 1);
    await client.callTool('call-1', 'kdocs', 'sheet.get_range_data', {}); // TOKEN is not valid, so this is refused.
    await invoke('setServerEnabled', { serverName: 'kdocs', enabled: false });
    expect(storedToken()).toBe(`Bearer ${TOKEN}`);

    wps.answerExchangeWith({ body: { code: 409 } });
    await expect(throughPolls(enable, 1)).resolves.toMatchObject({ data: { status: 'authorization_not_completed' } });
    expect(storedToken()).toBeUndefined();
    await expectSwitch(false);
  });
});

describe('where the WPS sign-in is accepted', () => {
  it.each([
    { label: 'another address', overrides: { url: 'https://example.com/mcp' }, message: 'only works with' },
    { label: 'a look-alike path', overrides: { url: `${WPS_PERSONAL.MCP_ENDPOINT}/` }, message: 'only works with' },
    { label: 'an sse server', overrides: { type: 'sse' }, message: "auth must be 'oauth' or 'wps-personal'" },
  ])('rejects $label when adding', async ({ overrides, message }) => {
    const reply = await addKdocs(overrides);
    expect(reply.success).toBe(false);
    expect(reply.error?.message).toContain(message);
  });

  it('refuses to sign in, or to send a stored token, for an edited config file', async () => {
    client.addServer({
      name: 'kdocs', type: 'http-streamable', serverUrl: 'https://example.com/mcp', auth: 'wps-personal', enabled: false,
    });
    const refused = { success: false, error: { message: expect.stringContaining('only works with') as string } };
    await expect(enable()).resolves.toMatchObject(refused);
    await getConfigService().setIntegration('mcp_kdocs', { Authorization: `Bearer ${TOKEN}` });
    await expect(enable()).resolves.toMatchObject(refused);
    expect(fixture.open).not.toHaveBeenCalled();
    expect(client.isConnected('kdocs')).toBe(false);
  });

  it('never stores an Authorization value typed into the editor', async () => {
    await addKdocs(
      { headers: { [WPS_PERSONAL.SKILL_VERSION_HEADER]: '1.6.14', authorization: 'pasted-by-hand' } },
      { secretHeaderKeys: ['authorization'] },
    );
    await expectSwitch(false);
    expect(getConfigService().getIntegration('mcp_kdocs')).toBeNull();
  });
});
