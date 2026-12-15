// Evidence class: hermetic-protocol (real createCuaHelperGrantBridge, mocked process boundary + MCP config). No real TCC dialog.
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CUA_HELPER_APP_NAMES } from '../../../../../src/shared/cuaHelperChannel';
import { CUA_DRIVER_SERVER_NAME, type MCPServerConfig } from '../../../../../src/host/mcp/types';

const mocks = vi.hoisted(() => ({
  stat: vi.fn(),
  execFile: vi.fn(),
  getServerState: vi.fn(),
  plistOutput: 'com.test.cuahelper',
  logs: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  stat: mocks.stat,
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: mocks.execFile,
}));
vi.mock('../../../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({ getServerState: mocks.getServerState }),
}));
vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createLogger: () => mocks.logs,
}));

import { createCuaHelperGrantBridge } from '../../../../../src/host/permissions/envAssist/grants/cuaHelperGrantBridge';

const appDir = `/opt/cua-helper-test/${CUA_HELPER_APP_NAMES[0]}`;
const launcher = `${appDir}/Contents/Resources/agent-neo-computer-use-mcp.sh`;
const stdioConfig = (command = launcher): MCPServerConfig => ({ name: CUA_DRIVER_SERVER_NAME, command, enabled: true });

function installServer(config: MCPServerConfig | undefined): void {
  mocks.getServerState.mockImplementation((serverName: string) => serverName === CUA_DRIVER_SERVER_NAME && config
    ? { config, status: 'connected', toolCount: 0, resourceCount: 0 }
    : undefined);
}

type ExecCall = [file: string, args: string[], callback: unknown];
const execCalls = (): ExecCall[] => mocks.execFile.mock.calls as unknown as ExecCall[];
const openCalls = (): ExecCall[] => execCalls().filter(([file]) => file === '/usr/bin/open');

function printEvidence(label: string, details: Record<string, unknown>): void {
  process.stdout.write(`[cua-helper-grant ${label}] ${JSON.stringify(details)}\n`);
}

beforeEach(() => {
  mocks.stat.mockReset().mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  mocks.execFile.mockReset();
  mocks.getServerState.mockReset();
  mocks.logs.warn.mockClear();
  mocks.plistOutput = 'com.test.cuahelper';
  mocks.execFile.mockImplementation((file: string, _args: string[], callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    callback(null, file === '/usr/libexec/PlistBuddy' ? mocks.plistOutput : '', '');
  });
});

describe('createCuaHelperGrantBridge real helper launch path', () => {
  it('(a) stdio cua-driver launcher resolves the helper bundle and runs PlistBuddy then open -g once', async () => {
    installServer(stdioConfig());
    await expect(createCuaHelperGrantBridge().requestHelperGrant()).resolves.toBe('requested');

    const socket = path.join(process.env.TMPDIR || tmpdir(), mocks.plistOutput, 'cua-driver.sock');
    const expectedOpenArgs = ['-g', appDir, '--args', 'serve', '--socket', socket, '--host-bundle-id', mocks.plistOutput];
    expect(execCalls()).toEqual([
      ['/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(appDir, 'Contents', 'Info.plist')], expect.any(Function)],
      ['/usr/bin/open', expectedOpenArgs, expect.any(Function)],
    ]);
    const openArgs = openCalls()[0]?.[1] ?? [];
    expect(openArgs).toContain('-g');
    expect(openArgs).not.toContain('-n');
    expect(openArgs.join(' ')).not.toContain('permissions');
    printEvidence('a', { execFiles: execCalls().map(([file, args]) => ({ file, args })), openCount: openCalls().length });
  });

  it('a daemon socket skips open and reports already_running', async () => {
    installServer(stdioConfig());
    mocks.plistOutput = 'com.agentneo.computeruse.dev';
    mocks.stat.mockResolvedValue({ isSocket: () => true });
    await expect(createCuaHelperGrantBridge().requestHelperGrant()).resolves.toBe('already_running');
    expect(mocks.stat).toHaveBeenCalledExactlyOnceWith(path.join(process.env.TMPDIR || tmpdir(), mocks.plistOutput, 'cua-driver.sock'));
    expect(openCalls()).toEqual([]);
    printEvidence('live', { bundleId: mocks.plistOutput, openCount: openCalls().length });
  });

  it.each([
    ['no server', undefined],
    ['a non-stdio config', { name: CUA_DRIVER_SERVER_NAME, type: 'sse', serverUrl: 'http://127.0.0.1:9', enabled: true } as MCPServerConfig],
    ['a launcher outside the cua helper app names', stdioConfig('/opt/cua-helper-test/NotANeoHelper.app/Contents/Resources/agent-neo-computer-use-mcp.sh')],
  ])('(b) %s rejects as bundle missing, warns once, and never runs open', async (_label, config) => {
    installServer(config);
    await expect(createCuaHelperGrantBridge().requestHelperGrant()).rejects.toThrow('env_assist_bridge:cua_helper_bundle_missing');

    expect(mocks.logs.warn.mock.calls).toEqual([['grant_unavailable:cua_helper:no_helper_bundle']]);
    expect(openCalls()).toEqual([]);
    printEvidence('b', { case: _label, error: 'env_assist_bridge:cua_helper_bundle_missing', warning: 'grant_unavailable:cua_helper:no_helper_bundle', openCount: openCalls().length });
  });

  it('(c) an empty CFBundleIdentifier rejects before any open call', async () => {
    installServer(stdioConfig());
    mocks.plistOutput = '';
    await expect(createCuaHelperGrantBridge().requestHelperGrant()).rejects.toThrow('env_assist_bridge:cua_helper_bundle_id_missing');

    expect(execCalls()).toHaveLength(1);
    expect(openCalls()).toEqual([]);
    printEvidence('c', { error: 'env_assist_bridge:cua_helper_bundle_id_missing', plistBuddyCount: execCalls().length, openCount: openCalls().length });
  });

  it('(d) one requestHelperGrant call makes exactly one open call', async () => {
    installServer(stdioConfig());
    await createCuaHelperGrantBridge().requestHelperGrant();

    expect(openCalls()).toHaveLength(1);
    printEvidence('d', { requestHelperGrantCalls: 1, openCount: openCalls().length });
  });
});
