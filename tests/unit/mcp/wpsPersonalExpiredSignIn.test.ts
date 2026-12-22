// Evidence class: hermetic-protocol. Real MCPClient + reauthorizeLoginTarget against a local HTTP MCP server that
// accepts `initialize` with any token and answers a tool call with HTTP 200 and the 400006 body, as WPS does.
import fs from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => {
  const { mkdtempSync } = process.getBuiltinModule('node:fs');
  const { tmpdir } = process.getBuiltinModule('node:os');
  const { join } = process.getBuiltinModule('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'neo-wps-expired-'));
  process.env.CODE_AGENT_DATA_DIR = directory;
  return { directory, open: vi.fn(async (_url: string) => {}) };
});
// The shared setup points encrypted storage at one folder for every test file; use this file's own directory.
vi.unmock('electron');
vi.mock('../../../src/host/platform/nativeShell', () => ({ openExternal: fixture.open }));

import { MCPClient, type MCPServerConfig } from '../../../src/host/mcp/mcpClient';
import { reauthorizeLoginTarget } from '../../../src/host/permissions/envAssist/loginRecovery';
import { getConfigService } from '../../../src/host/services/core/configService';
import { WPS_PERSONAL } from '../../../src/shared/constants';
import { SIGN_IN_REQUIRED_TEXT, startFakeWpsServices, type FakeWpsServices } from './fakeWpsServices';

const kdocs: MCPServerConfig = {
  name: 'kdocs', type: 'http-streamable', serverUrl: WPS_PERSONAL.MCP_ENDPOINT, auth: 'wps-personal', enabled: true,
};
const storedToken = () => getConfigService().getIntegration('mcp_kdocs')?.Authorization;
const readCell = (server: string) => client.callTool('call-1', server, 'sheet.get_range_data', {});
let wps: FakeWpsServices;
let client: MCPClient;

beforeAll(async () => { wps = await startFakeWpsServices(); });
afterAll(async () => {
  await wps.close();
  await fs.rm(fixture.directory, { recursive: true, force: true });
});
beforeEach(async () => {
  client = new MCPClient();
  fixture.open.mockClear();
  wps.validTokens.clear();
  wps.toolCalls.length = 0;
  await getConfigService().setIntegration('mcp_kdocs', { Authorization: 'Bearer expired-token' });
});
afterEach(async () => {
  vi.useRealTimers();
  await client.disconnectAll();
});

describe('an expired WPS sign-in', () => {
  it('connects, then the 400006 tool result becomes "authorization required" and disconnects the server', async () => {
    client.addServer(kdocs);
    await client.connect(kdocs);
    expect(client.isConnected('kdocs')).toBe(true);

    const result = await readCell('kdocs');

    expect(result.success).toBe(false);
    expect(result.metadata).toEqual({ mcpAuthorizationRequired: true });
    expect(result.output).toBeUndefined();
    expect(client.isConnected('kdocs')).toBe(false);
    expect(client.getServerState('kdocs')).toMatchObject({
      status: 'error', error: expect.stringMatching(/^oauth-authorization-required/) as string,
    });
    expect(wps.toolCalls).toEqual(['sheet.get_range_data']);
  });

  it('asks to sign in again, without a request, when no token is stored', async () => {
    await getConfigService().deleteIntegration('mcp_kdocs');
    client.addServer(kdocs);
    const requests = wps.mcpHeaders.length;
    await expect(readCell('kdocs')).resolves.toMatchObject({ success: false, metadata: { mcpAuthorizationRequired: true } });
    expect(wps.mcpHeaders).toHaveLength(requests);
  });

  it("reauthorizeLoginTarget('kdocs') reruns the browser sign-in and reconnects without replaying the call", async () => {
    client.addServer(kdocs);
    await client.connect(kdocs);
    await readCell('kdocs');
    wps.toolCalls.length = 0;
    wps.validTokens.add('fresh-token');
    wps.answerExchangeWith({ body: { code: 200, data: { token: 'fresh-token' } } });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const relogin = reauthorizeLoginTarget('kdocs', undefined, { mcpClient: client });
    await vi.waitFor(() => expect(fixture.open).toHaveBeenCalledTimes(1));
    expect(storedToken()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(WPS_PERSONAL.POLL_INTERVAL_MS);
    vi.useRealTimers();

    await expect(relogin).resolves.toEqual({ success: true });
    expect(new URL(fixture.open.mock.calls[0][0]).pathname).toBe('/kdocs-auth/auth-guide');
    expect(storedToken()).toBe('Bearer fresh-token');
    expect(client.isConnected('kdocs')).toBe(true);
    expect(wps.toolCalls).toEqual([]);
    await expect(readCell('kdocs')).resolves.toMatchObject({ success: true });
  });

  it('leaves the same body from a server without this sign-in unchanged', async () => {
    const plain: MCPServerConfig = { name: 'plain-docs', type: 'http-streamable', serverUrl: wps.localUrl, enabled: true };
    client.addServer(plain);
    await client.connect(plain);

    const result = await readCell('plain-docs');

    expect(result).toMatchObject({ success: true, output: SIGN_IN_REQUIRED_TEXT });
    expect(result.metadata?.mcpAuthorizationRequired).toBeUndefined();
    expect(client.isConnected('plain-docs')).toBe(true);
  });
});
