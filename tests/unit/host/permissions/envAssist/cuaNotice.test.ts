// Evidence class: hermetic-protocol (fake MCP session, real helper bridge with native boundaries mocked). A headless run cannot trigger real TCC.
import path from 'node:path';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { envAssistZh } from '../../../../../src/renderer/i18n/envAssist';
import { createShellPermissionGuide, type PermissionGuide } from '../../../../../src/host/permissions/envAssist/grants/permissionGuide';
import { createCuaHelperGrantBridge } from '../../../../../src/host/permissions/envAssist/grants/cuaHelperGrantBridge';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AgentEvent, Message, ToolResult } from '../../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(), info: vi.fn(),
  app: '/opt/Agent Neo Computer Use Dev.app',
  messages: [] as Message[],
  structured: { accessibility: true, screen_recording: false, screen_recording_capturable: false, direct_capture_status: 'unknown', source: 'helper' } as Record<string, unknown>,
  calls: [] as Array<{ server: string; tool: string; args: Record<string, unknown> }>,
  status: 'connected',
}));
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), execFile: mocks.execFile }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => mocks.messages,
    addMessageToSession: async (_s: string, m: Message) => {
      const index = mocks.messages.findIndex((existing) => existing.id === m.id);
      if (index === -1) mocks.messages.push(m);
      else mocks.messages[index] = m;
    },
  }),
}));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn() }));
vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(), createLogger: () => ({ warn: vi.fn(), debug: vi.fn(), info: mocks.info, error: vi.fn() }),
}));
vi.mock('../../../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    getServerState: () => ({
      status: mocks.status,
      config: { name: 'cua-driver', command: mocks.app + '/Contents/Resources/agent-neo-computer-use-mcp.sh', enabled: true },
    }),
    callTool: async (_id: string, server: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> => {
      mocks.calls.push({ server, tool, args });
      return { toolCallId: _id, success: true, output: 'ok', metadata: { mcpStructuredContent: mocks.structured } };
    },
  }),
}));

import { MCPToolRegistry } from '../../../../../src/host/mcp/mcpToolRegistry';
import { ensureFailedToolResultError } from '../../../../../src/host/tools/toolResultError';
import { publishEnvAssistToolNotice } from '../../../../../src/host/permissions/envAssist/toolNotice';
import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';
import { ENV_ASSIST_CLICK_TTL_MS } from '../../../../../src/shared/constants/envAssist';

/** Real mapping: MCPToolRegistry.callExternalTool (SDK result -> ToolResult) then the resolver's ensureFailedToolResultError. */
async function deniedCuaResult(tool: string, text: string): Promise<ToolResult> {
  const client = { callTool: async () => ({ isError: true, content: [{ type: 'text', text }], structuredContent: undefined }) };
  const mapped = await new MCPToolRegistry().callExternalTool('call-1', 'cua-driver', tool, {}, client as never);
  return ensureFailedToolResultError(`mcp__cua-driver__${tool}`, { ...mapped, error: mapped.error }) as ToolResult;
}

async function publish(toolName: string, result: ToolResult, runId = 'r') {
  const events: AgentEvent[] = [];
  await publishEnvAssistToolNotice({ toolName, result, sessionId: 's', runId, onEvent: (e) => events.push(e) });
  return events.filter((e) => e.type === 'env_assist_notice').map((e) => e.data as EnvAssistNotice);
}

beforeEach(() => {
  mocks.messages.length = 0; mocks.calls.length = 0; mocks.status = 'connected';
  mocks.structured = { accessibility: true, screen_recording: false, screen_recording_capturable: false, direct_capture_status: 'unknown', source: 'helper' };
});

describe('cua permission denial -> env_assist_notice', () => {
  it('①a screen-capture denial emits one needs_user notice with a helper target', async () => {
    const result = await deniedCuaResult('get_window_state', 'Screen Recording permission not granted for Agent Neo Computer Use.');
    expect(result.error).toMatch(/without an error message/); // generic backfill: the denial text lives in output
    const notices = await publish('mcp__cua-driver__get_window_state', result);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ phase: 'needs_user', class: 'perm_screen_recording', target: { id: 'helperScreen' }, action: { kind: 'request_grant', payload: { pane: 'screenCapture' } } });
  });
  it('①b an accessibility denial maps to the accessibility pane', async () => {
    mocks.structured = { accessibility: false, screen_recording: true, source: 'helper' };
    const result = await deniedCuaResult('click', 'Accessibility permission not granted.');
    const notices = await publish('mcp__cua-driver__click', result);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ phase: 'needs_user', class: 'perm_accessibility', target: { id: 'helperComputer' }, action: { payload: { pane: 'accessibility' } } });
  });
  it('model-visible error keeps the existing guidance and leaks no raw text', async () => {
    const result = await deniedCuaResult('get_window_state', 'Screen Recording permission not granted for Agent Neo Computer Use.');
    await publish('mcp__cua-driver__get_window_state', result);
    expect(result.error).toContain('Model guidance (not user copy): A permission card has already been shown to the user.');
    expect(result.error).toContain('The card has an allow button.');
    expect(result.error).not.toMatch(/Agent Neo Computer Use|get_window_state|com\.agentneo/);
    expect(result.output).toBeUndefined();
  });
  it('③ probe is the helper identity: check_permissions with prompt:false, never prompt:true', async () => {
    await publish('mcp__cua-driver__get_window_state', await deniedCuaResult('get_window_state', 'Screen Recording permission not granted'));
    expect(mocks.calls).toEqual([{ server: 'cua-driver', tool: 'check_permissions', args: { prompt: false, probe_direct_capture: false } }]);
    expect(mocks.calls.some((c) => c.args.prompt === true)).toBe(false);
  });
  it('probe unavailable still shows the card from the error text; non-permission failures and Neo-own text do not', async () => {
    mocks.status = 'disconnected';
    const notices = await publish('mcp__cua-driver__get_window_state', await deniedCuaResult('get_window_state', 'Screen Recording permission not granted'));
    expect(notices).toHaveLength(1);
    expect(mocks.calls).toHaveLength(0);
    expect(await publish('mcp__cua-driver__click', await deniedCuaResult('click', 'stale element index'))).toHaveLength(0);
    expect(await publish('mcp__cua-driver__click', await deniedCuaResult('click', '另一个会话正在使用计算机'))).toHaveLength(0);
  });
  it('probe says everything is granted -> no stale card', async () => {
    mocks.structured = { accessibility: true, screen_recording: true };
    expect(await publish('mcp__cua-driver__get_window_state', await deniedCuaResult('get_window_state', 'Screen Recording permission denied'))).toHaveLength(0);
  });
});

describe('② act on a cua notice uses the helper bridge only', () => {
  let handler: HandlerFn | undefined;
  const shell = { passive: 0, prompting: 0 };
  const passiveBridge = new Proxy({}, { get: () => async () => { shell.passive++; return true; } }) as unknown as PassiveBridge;
  const grantBridge = new Proxy({}, { get: () => async () => { shell.prompting++; } }) as unknown as PromptingBridge;

  let runSeq = 0;
  async function setup(screenAfterGrant: boolean, pane: 'screenCapture' | 'accessibility' = 'screenCapture', now?: () => number, guide?: PermissionGuide) {
    shell.passive = 0; shell.prompting = 0;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
    const screen = pane === 'screenCapture';
    mocks.structured = { accessibility: screen, screen_recording: !screen };
    const tool = screen ? 'get_window_state' : 'click';
    const denial = screen ? 'Screen Recording permission not granted' : 'Accessibility permission not granted';
    const republish = async () => publish(`mcp__cua-driver__${tool}`, await deniedCuaResult(tool, denial), `run-${++runSeq}`);
    const [notice] = await republish();
    const helperGrant = vi.fn(async () => {
      mocks.structured = { accessibility: screen, screen_recording: !screen || screenAfterGrant };
      return 'requested' as const;
    });
    const open = vi.fn(async () => true);
    registerEnvAssistHandlers({
      available: () => true, open, now,
      findNotice: async (id) => mocks.messages.find((message) => message.id === `env-assist:${id}`)?.metadata?.envAssist,
      passiveBridge, grantBridge, cuaHelperGrantBridge: { requestHelperGrant: helperGrant }, guide,
    });
    const act = () => handler!({} as never, { action: 'act', payload: { noticeId: notice.id, actionKind: 'request_grant', payload: { pane } } });
    return { act, helperGrant, open, notice, republish };
  }

  it('granted: one helper call, zero shell calls, re-check reads the helper, second click rejected', async () => {
    const { act, helperGrant, open } = await setup(true);
    mocks.calls.length = 0;
    expect(await act()).toMatchObject({ data: { status: 'checked', outcome: { status: 'granted' } } });
    expect(helperGrant).toHaveBeenCalledTimes(1);
    expect(shell).toEqual({ passive: 0, prompting: 0 });
    expect(mocks.calls.map((c) => c.args)).toEqual([{ prompt: false, probe_direct_capture: false }]);
    expect(open).not.toHaveBeenCalled();
    expect(await act()).toMatchObject({ data: { status: 'rejected' } });
    expect(helperGrant).toHaveBeenCalledTimes(1);
  });
  it('still denied after the one helper action: falls back to the settings pane', async () => {
    const { act, helperGrant, open } = await setup(false);
    expect(await act()).toMatchObject({ data: { status: 'opened', outcome: { status: 'denied' } } });
    expect(helperGrant).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledExactlyOnceWith('screenCapture');
    expect(shell).toEqual({ passive: 0, prompting: 0 });
  });

  it('drag panel: offers the helper icon (not Neo), replaces plain Settings, and closes once the helper reads granted', async () => {
    const post = vi.fn(async () => ({ opened: true }));
    const guide = createShellPermissionGuide({ post } as never, async () => '/A/Helper.app');
    const { act, open, notice } = await setup(false, 'screenCapture', undefined, guide);
    expect(await act()).toMatchObject({ data: { status: 'opened', outcome: { status: 'denied' } } });
    expect(post.mock.calls).toEqual([['/v1/guide/show', { pane: 'screenCapture', appPath: '/A/Helper.app' }]]);
    expect(open).not.toHaveBeenCalled();

    mocks.structured = { accessibility: true, screen_recording: true };
    await handler!({} as never, { action: 'recheck', payload: { noticeId: notice.id } });
    expect(post).toHaveBeenLastCalledWith('/v1/guide/hide', { pane: 'screenCapture' });
  });
  it.each([
    ['the helper bundle is missing', async (): Promise<string | null> => null, async (): Promise<unknown> => ({ opened: true }), 0],
    ['the shell fails', async (): Promise<string | null> => '/A/Helper.app', async (): Promise<unknown> => { throw new Error('bridge_unreachable'); }, 1],
  ] as const)('drag panel: plain Settings opens when %s', async (_why, appDir, reply, posts) => {
    const post = vi.fn(reply);
    const { act, open } = await setup(false, 'screenCapture', undefined, createShellPermissionGuide({ post } as never, appDir));
    expect(await act()).toMatchObject({ data: { status: 'opened' } });
    expect(post).toHaveBeenCalledTimes(posts);
    expect(open).toHaveBeenCalledExactlyOnceWith('screenCapture');
  });

  it.each([
    { pane: 'screenCapture', expired: false },
    { pane: 'accessibility', expired: true },
  ] as const)('re-arms the reused $pane card for a new run and still rejects duplicate clicks', async ({ pane, expired }) => {
    const now = vi.fn(() => 0);
    if (expired) now.mockReturnValueOnce(0).mockReturnValueOnce(ENV_ASSIST_CLICK_TTL_MS);
    const { act, helperGrant, open, notice, republish } = await setup(false, pane, now);
    const firstGrants = expired ? 0 : 1;
    expect(await act()).toMatchObject({ data: { status: 'opened', outcome: { status: 'denied' } } });
    expect(helperGrant).toHaveBeenCalledTimes(firstGrants);
    expect(await act()).toMatchObject({ data: { status: 'rejected' } });
    expect(open).toHaveBeenCalledExactlyOnceWith(pane);

    const [reused] = await republish();
    expect(reused.id).toBe(notice.id);
    expect(reused.runId).not.toBe(notice.runId);
    expect(mocks.messages).toHaveLength(1);
    expect(helperGrant).toHaveBeenCalledTimes(firstGrants);
    expect(open).toHaveBeenCalledTimes(1);

    expect(await act()).toMatchObject({ data: { status: 'opened', outcome: { status: 'denied' } } });
    expect(await act()).toMatchObject({ data: { status: 'rejected' } });
    expect(helperGrant).toHaveBeenCalledTimes(firstGrants + 1);
    expect(open.mock.calls).toEqual([[pane], [pane]]);
    expect(shell).toEqual({ passive: 0, prompting: 0 });
  });
});

describe.each([
  { pane: 'screenCapture', target: 'helperScreen', label: '允许查看屏幕', denial: 'Screen Recording permission not granted' },
  { pane: 'accessibility', target: 'helperComputer', label: '允许操作电脑', denial: 'Accessibility permission not granted' },
] as const)('real helper bridge $pane', ({ pane, target, label, denial }) => {
  // Short, isolated paths stay below the macOS Unix socket path limit.
  let socketRoot: string;
  beforeEach(() => {
    socketRoot = mkdtempSync('/tmp/neo-cua-');
    vi.stubEnv('TMPDIR', socketRoot);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(socketRoot, { recursive: true, force: true });
  });

  it.each([
    { live: false, available: true, status: 'checked' },
    { live: true, available: true, status: 'opened' },
    { live: true, available: false, status: 'not_available' },
  ] as const)('live=$live settings=$available -> $status', async ({ live, available, status }) => {
    const user = '看一下我屏幕上现在开着哪些窗口';
    const bundle = 'com.agentneo.computeruse.dev';
    const run = [pane, live, available].join('-');
    const tool = 'get_window_state';
    const name = 'mcp__cua-driver__get_window_state';
    const grant = () => { mocks.structured = { accessibility: true, screen_recording: true }; };
    mocks.structured = { accessibility: pane !== 'accessibility', screen_recording: pane !== 'screenCapture' };
    const client = {
      callTool: async () => {
        const ok = mocks.structured.accessibility && mocks.structured.screen_recording;
        return { isError: !ok, content: [{ type: 'text', text: ok ? 'Finder' : denial }] };
      },
    };
    const registry = new MCPToolRegistry();
    const request = async () => {
      const result = await registry.callExternalTool('call-1', 'cua-driver', tool, {}, client as never);
      return ensureFailedToolResultError(name, result) as ToolResult;
    };
    const result = await request();
    expect(result.success).toBe(false);
    const notices = await publish(name, result, run);
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice).toMatchObject({
      phase: 'needs_user', target: { id: target },
      action: { kind: 'request_grant', labelKey: `env.allow.${target}`, payload: { pane } },
    });
    expect(envAssistZh.allow[target]).toBe(label);
    expect(result.error).toContain('In one short sentence');
    if (!live) process.stdout.write('[3a] ' + JSON.stringify({ user, pane, cards: notices.length, label, action: notice.action, error: result.error }) + '\n');

    const socket = path.join(socketRoot, bundle, 'cua-driver.sock');
    const connected = vi.fn();
    if (live) {
      mkdirSync(path.dirname(socket));
      const server = createServer((peer) => { connected(); peer.end(); });
      server.listen(socket);
      await once(server, 'listening');
      onTestFinished(() => { server.close(); });
    }
    mocks.execFile.mockReset().mockImplementation((file: string, _args: string[], callback: (err: null, output: string) => void) => {
      if (!live && file === '/usr/bin/open') grant();
      callback(null, file === '/usr/libexec/PlistBuddy' ? bundle : '');
    });
    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_channel, fn) => { handler = fn; });
    const open = vi.fn(async () => true);
    registerEnvAssistHandlers({
      available: () => available, open, cuaHelperGrantBridge: createCuaHelperGrantBridge(),
      findNotice: async (id) => mocks.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
    });
    const act = async (expected: string) => {
      mocks.info.mockClear();
      const response = await handler!({} as never, { action: 'act', payload: {
        noticeId: notice.id, actionKind: 'request_grant', payload: { pane },
      } });
      expect(response).toMatchObject({ data: { status: expected } });
      const logs = mocks.info.mock.calls.filter(([message]) => message === 'Env-assist act settled');
      const route = !live && expected === 'rejected' ? 'rejected_input' : 'helper';
      const outcome = expected === 'rejected' ? null : live ? 'denied' : 'granted';
      expect(logs).toEqual([['Env-assist act settled', expect.objectContaining({
        noticeId: notice.id, pane, status: expected, route, outcome,
      })]]);
      process.stdout.write('[3e] ' + JSON.stringify({ count: logs.length, record: logs[0] }) + '\n');
    };
    await act(status);
    await act('rejected');
    const launches = mocks.execFile.mock.calls.filter(([file]) => file === '/usr/bin/open').map(([, args]) => args);
    expect(launches).toEqual(live ? [] : [[
      '-g', mocks.app, '--args', 'serve', '--socket', path.join(process.env.TMPDIR || tmpdir(), bundle, 'cua-driver.sock'),
      '--host-bundle-id', bundle,
    ]]);
    if (live) await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
    expect(mocks.execFile.mock.calls.filter(([file]) => file === '/usr/libexec/PlistBuddy')).toHaveLength(1);
    expect(open.mock.calls).toEqual(live && available ? [[pane]] : []);
    process.stdout.write((live ? '[3c] ' : '[3b] ') + JSON.stringify({ pane, live, available, launches, settings: open.mock.calls, status, duplicate: 'rejected' }) + '\n');

    grant();
    const replay = await request();
    expect(replay.success).toBe(true);
    expect(replay.output).toContain('Finder');
    const again = await publish(name, replay, run + '-retry');
    expect(again).toHaveLength(0);
    expect(mocks.messages).toHaveLength(1);
    process.stdout.write('[3d] ' + JSON.stringify({ pane, tool, success: replay.success, output: replay.output, notices: again.length }) + '\n');
  });
});
