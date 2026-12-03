import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerMcpHandlers } from '../../../src/host/ipc/mcp.ipc';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { loadMcpConfigFiles } from '../../../src/host/mcp/mcpConfigFile';
import { getMcpOAuthCoordinator } from '../../../src/host/mcp/mcpOAuthCoordinator';
import { startFakeOAuthMcpServer, type FakeOAuthMcpServer } from './fakeOAuthMcpServer';

const fixtureUi = vi.hoisted(() => ({ open: vi.fn(), consent: vi.fn() }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({}), onSettingsUpdated: vi.fn(), getIntegration: () => null }),
}));
vi.mock('../../../src/host/platform/nativeShell', () => ({ openExternal: fixtureUi.open }));
vi.mock('../../../src/host/mcp/mcpOAuthConsent', () => ({
  requestMcpOAuthConsent: fixtureUi.consent,
  cancelPendingMcpOAuthConsent: vi.fn(),
}));
vi.mock('../../../src/host/services/core/secureStorage', () => {
  const values = new Map<string, string>();
  return { getSecureStorage: () => ({
    get: (key: string) => values.get(key),
    set: (key: string, value: string) => values.set(key, value),
    delete: (key: string) => values.delete(key),
  }) };
});

const serverName = 'oauth-notes';
const client = getMCPClient();
let fake: FakeOAuthMcpServer;
let directory: string;
let configPath: string;
let browserOpened: Promise<string>;

async function invoke(action: string, payload?: unknown) {
  const ipcMain = { handle: vi.fn() };
  registerMcpHandlers(ipcMain as never);
  const handler = ipcMain.handle.mock.calls[0][1] as (
    event: unknown, request: { action: string; payload?: unknown },
  ) => Promise<unknown>;
  return handler({}, { action, payload });
}

function beginEnable() {
  const result = invoke('setServerEnabled', { serverName, enabled: true });
  return result;
}

async function expectEnabled(enabled: boolean) {
  const disk = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
    servers: Array<{ enabled: boolean }>;
  };
  expect(disk.servers[0]?.enabled).toBe(enabled);
  expect(client.getServerState(serverName)?.config.enabled).toBe(enabled);
  expect(client.isConnected(serverName)).toBe(enabled);
}

beforeEach(async () => {
  browserOpened = new Promise((resolve) => {
    fixtureUi.open.mockReset().mockImplementation(async (url: string) => resolve(url));
  });
  fixtureUi.consent.mockReset().mockResolvedValue({ granted: true });
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-oauth-enable-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', directory);
  configPath = path.join(directory, 'mcp.json');
  fake = await startFakeOAuthMcpServer();
  await fs.writeFile(configPath, JSON.stringify({
    servers: [{ name: serverName, type: 'http-streamable', serverUrl: fake.url, auth: 'oauth', enabled: false }],
  }));
  for (const config of await loadMcpConfigFiles()) client.addServer(config);
});

afterEach(async () => {
  getMcpOAuthCoordinator().cancelAll();
  await client.waitForPendingOAuthAuthorization(serverName);
  await client.removeServer(serverName);
  await fake.close();
  vi.unstubAllEnvs();
  await fs.rm(directory, { recursive: true, force: true });
});

describe('first enable of OAuth MCP through IPC', () => {
  it('keeps the IPC request pending after Unauthorized and persists enabled after browser approval', async () => {
    const result = beginEnable();
    const settled = vi.fn();
    void result.then(settled);
    const url = await browserOpened;
    expect(fake.authorizeScopes).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
    expect(client.getServerState(serverName)?.status).toBe('connecting');
    await expectEnabled(false);

    expect((await fetch(url)).ok).toBe(true);
    await expect(result).resolves.toMatchObject({ success: true, data: { status: 'connected' } });
    await expectEnabled(true);
  });

  it('accepts a browser callback that arrives before the SDK returns Unauthorized', async () => {
    fixtureUi.open.mockImplementation(async (url: string) => {
      expect((await fetch(url)).ok).toBe(true);
    });
    await expect(beginEnable()).resolves.toMatchObject({
      success: true, data: { status: 'connected' },
    });
    await expectEnabled(true);
  });

  it('persists enable and disable for a connector added in this session', async () => {
    await client.removeServer(serverName);
    await fs.writeFile(configPath, '{}');
    await expect(invoke('addServer', {
      scope: 'user',
      config: { name: serverName, type: 'http', url: fake.url, auth: 'oauth' },
    })).resolves.toMatchObject({ success: true });
    expect(client.getServerState(serverName)?.config.scope).toBe('runtime');

    fixtureUi.open.mockImplementation(async (url: string) => {
      expect((await fetch(url)).ok).toBe(true);
    });
    await expect(beginEnable()).resolves.toMatchObject({ success: true, data: { status: 'connected' } });
    await expectEnabled(true);
    await expect(invoke('setServerEnabled', { serverName, enabled: false })).resolves.toMatchObject({
      success: true, data: { status: 'disabled' },
    });
    await expectEnabled(false);
  });

  it('declines consent and stays off without an error response', async () => {
    fixtureUi.consent.mockResolvedValue({ granted: false, permissionDecisionReason: 'Declined' });
    await expect(beginEnable()).resolves.toEqual({
      success: true, data: { success: true, status: 'authorization_not_completed' },
    });
    await expectEnabled(false);
    expect(fixtureUi.open).not.toHaveBeenCalled();
    expect(client.getServerState(serverName)?.error).toBeUndefined();
  });

  it.each(['Cancel connection', 'switching off'])('%s cancels sign-in and rejects a late callback', async (action) => {
    const result = beginEnable();
    const url = await browserOpened;
    const authorization = await fetch(url, { redirect: 'manual' });
    const callback = authorization.headers.get('location');
    expect(callback).toBeTruthy();

    if (action === 'Cancel connection') {
      await expect(invoke('cancelServerInstall', { serverName })).resolves.toMatchObject({
        success: true, data: { cancelled: true },
      });
    } else {
      await expect(invoke('setServerEnabled', { serverName, enabled: false })).resolves.toMatchObject({
        success: true, data: { status: 'disabled' },
      });
    }
    await expect(result).resolves.toMatchObject({
      success: true, data: { status: 'authorization_not_completed' },
    });
    await expectEnabled(false);
    await expect(fetch(callback!)).rejects.toThrow();
    await client.waitForPendingOAuthAuthorization(serverName);
    await expectEnabled(false);
  });

  it.each([
    { label: 'plain-text 403', response: { status: 403, body: 'Forbidden' }, loggedBody: 'Forbidden' },
    {
      label: 'JSON 400 carrying a secret',
      response: { status: 400, body: JSON.stringify({ error: 'invalid_client_metadata', client_secret: 'leaked-secret-value' }) },
      loggedBody: { error: 'invalid_client_metadata', client_secret: '***REDACTED***' },
    },
  ])('reports a rejected client registration ($label) as registration_rejected and logs it', async ({ response, loggedBody }) => {
    fake.rejectRegistration(response);
    const consoleErrorSpy = vi.spyOn(console, 'error');
    try {
      await expect(beginEnable()).resolves.toEqual({
        success: true, data: { success: true, status: 'registration_rejected' },
      });
      await expectEnabled(false);
      expect(fake.registerCount).toBe(1);
      expect(fixtureUi.consent).not.toHaveBeenCalled();
      expect(fixtureUi.open).not.toHaveBeenCalled();
      const logs = consoleErrorSpy.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].includes(`MCP OAuth dynamic client registration rejected for ${serverName}`),
      );
      expect(logs).toHaveLength(1);
      expect(logs[0][1]).toEqual({ reason: 'mcp-oauth-registration-rejected', status: response.status, body: loggedBody });
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('leaked-secret-value');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
