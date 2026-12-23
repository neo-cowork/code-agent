import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getMCPClient, type MCPClient } from '../../../src/host/mcp/mcpClient';
import { CuaMcpDriverPort } from '../../../src/host/mcp/cuaMcpDriverPort';
import { CuaStateAdapter } from '../../../src/host/mcp/cuaStateAdapter';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';

const FAKE_CUA_DRIVER = path.resolve(__dirname, '../../fixtures/mcp/fake-cua-driver.mjs');
const ENV_KEYS = ['CODE_AGENT_CU_LOCK_PATH', 'CODE_AGENT_CUA_STATE_V2', 'CODE_AGENT_ENABLE_CUA'] as const;

describe('scroll amounts on the wire to cua-driver', () => {
  const previousEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  let tempDir: string;
  let driverLog: string;
  let stateFile: string;
  let client: MCPClient;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-cua-scroll-'));
    driverLog = path.join(tempDir, 'driver.jsonl');
    stateFile = path.join(tempDir, 'driver-state.json');
    process.env.CODE_AGENT_CU_LOCK_PATH = path.join(tempDir, 'computer-use.lock');
    process.env.CODE_AGENT_ENABLE_CUA = '1';
    delete process.env.CODE_AGENT_CUA_STATE_V2;
    client = getMCPClient();
    await client.disconnectAll();
    await client.removeServer(CUA_DRIVER_SERVER_NAME).catch(() => undefined);
    client.addServer({
      name: CUA_DRIVER_SERVER_NAME,
      type: 'stdio',
      command: process.execPath,
      args: [FAKE_CUA_DRIVER],
      env: { FAKE_CUA_DRIVER_JSONL: driverLog, FAKE_CUA_DRIVER_STATE_FILE: stateFile },
      enabled: true,
      lazyLoad: false,
    });
    await client.ensureConnected(CUA_DRIVER_SERVER_NAME);
  });

  afterEach(async () => {
    await client.disconnectAll();
    await client.removeServer(CUA_DRIVER_SERVER_NAME).catch(() => undefined);
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function driverScrolls(): Array<Record<string, unknown>> {
    if (!fs.existsSync(driverLog)) return [];
    return fs.readFileSync(driverLog, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { toolName: string; args: Record<string, unknown> })
      .filter((entry) => entry.toolName === 'scroll')
      .map((entry) => entry.args);
  }

  const rawScroll = (amount?: number) => client.callTool(
    'raw-scroll', CUA_DRIVER_SERVER_NAME, 'scroll',
    { pid: 42, window_id: 7, direction: 'down', x: 10, y: 10, ...(amount === undefined ? {} : { amount }) },
    { sessionId: 'raw-session' },
  );

  it('bounds a raw scroll of 500 and tells the caller what was applied', async () => {
    const result = await rawScroll(500);
    expect(driverScrolls()).toEqual([{ pid: 42, window_id: 7, direction: 'down', x: 10, y: 10, amount: 4 }]);
    expect(result.success).toBe(true);
    expect(result.output).toContain('ok');
    expect(result.output).toContain('500 was read as pixels and sent as 4 wheel notches');
  });

  it('passes amounts already in notches, and omitted ones, through unchanged', async () => {
    const outputs = [await rawScroll(3), await rawScroll(50), await rawScroll()].map((result) => result.output);
    expect(driverScrolls().map((args) => args.amount)).toEqual([3, 50, undefined]);
    expect(outputs).toEqual(['ok', 'ok', 'ok']);
  });

  it('never sends an invalid amount', async () => {
    const result = await rawScroll(0);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('positive number of wheel notches') });
    expect(driverScrolls()).toEqual([]);
  });

  it('keeps a refused background scroll an error, names foreground, and never switches by itself', async () => {
    fs.writeFileSync(stateFile, JSON.stringify({ phase: 'unlocked', backgroundScrollRefused: true }));
    const raw = await rawScroll(3);
    expect(raw.success).toBe(false);
    expect(raw.output).toContain('Foreground delivery is the alternative');

    process.env.CODE_AGENT_CUA_STATE_V2 = '1';
    const adapter = new CuaStateAdapter(new CuaMcpDriverPort());
    const context = { sessionId: 'stateful-session', toolCallId: 'stateful-scroll' };
    fs.rmSync(process.env.CODE_AGENT_CU_LOCK_PATH ?? '', { force: true });
    const observed = await adapter.execute({ operation: 'observe', target: { pid: 42, windowId: 7 } }, context);
    if (observed.response.operation !== 'observe') throw new Error('expected observe');
    const acted = await adapter.execute({
      operation: 'act',
      stateId: observed.response.state.stateId,
      mutation: { kind: 'scroll', direction: 'down', elementRef: 'e1' },
    }, context);
    expect(acted.response).toMatchObject({
      result: {
        delivery: 'rejected',
        overall: 'failed',
        error: { kind: 'provider_error', message: expect.stringContaining('Foreground delivery is the alternative') },
      },
    });
    expect(driverScrolls()).toHaveLength(2);
    expect(driverScrolls().some((args) => args.delivery_mode === 'foreground')).toBe(false);
  });
});
