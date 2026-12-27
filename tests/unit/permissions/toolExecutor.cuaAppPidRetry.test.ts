// N-COMPUTERUSE-CUADRIVER-APPGRANT-FU1：模型给 click / type_text 漏了 pid 时的恢复路径。
// 经生产入口 ToolExecutor.execute 走一整串：无 pid → 拒绝（不碰驱动、不执行）→ list_apps
// （元数据工具永不问）→ 带 pid 重试（会话授权命中，免卡直通）。
// 驱动反查与动作派发都走到 MCP client 边界。
// ToolExecutor、appGrantStore（内存 SQLite）、decisionHistory 都是真的。
// N-FIX-COMPUTERUSE-TARGET-APP-LEASE-FU1：加备忘录一例（应用包本地化名），并逐项钉住
// 拒绝码、驱动派发计数、授权命中与重试 pid——步骤行上说的「正在操作：备忘录」与这里放行
// 直达的是同一个应用。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { NOTES_CLICK, NOTES_LIST_APPS, NOTES_PID, NOTES_PLISTS } from '../../fixtures/cuaRunningAppEvents';

const callTool = vi.hoisted(() => vi.fn());

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: execFileMock,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    callTool,
    getToolDefinitions: () => [
      cuaDefinition('click', true), cuaDefinition('type_text', true), cuaDefinition('list_apps', false),
      cuaDefinition('list_windows', false), cuaDefinition('press_key', true),
    ],
    parseMCPToolName: registry.parseMCPToolName.bind(registry),
  }),
}));

import { resetDecisionHistory, getDecisionHistory } from '../../../src/host/security/decisionHistory';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { applyAppGrantsSchema } from '../../../src/host/services/core/database/schemaAppGrants';
import { bindAppGrantDatabase, mintAppGrantSession } from '../../../src/host/permissions/appGrantStore';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getConfigService } from '../../../src/host/services/core/configService';

import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import * as runningApps from '../../../src/host/mcp/cuaRunningApps';
import { CUA_OBSERVATION_TTL_MS } from '../../../src/shared/constants/cuaSensitiveStep';
import { modelVisibleToolOutput } from '../../../src/host/tools/toolResultMessageContent';

const registry = new MCPToolRegistry();
const logger = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

function setUiLanguage(language: 'zh' | 'en') {
  const config = getConfigService();
  const settings = config.getSettings();
  vi.spyOn(config, 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language } });
}

/** plutil -convert json -o - <file> 的输出（OS 边界），按文件路径给。 */
function mockBundlePlists(plists: Record<string, unknown>) {
  execFileMock.mockImplementation((
    _file: string,
    args: string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    const plist = plists[args[4]];
    if (plist === undefined) callback(new Error('Unreadable plist'), '', '');
    else callback(null, JSON.stringify(plist), '');
  });
}

/** 与 mcpToolRegistry.mapCuaToolPermission 同口径：动作类要审批，只读元数据类不要。 */
function cuaDefinition(bareTool: string, requiresPermission: boolean) {
  return {
    name: `mcp__cua-driver__${bareTool}`,
    description: `cua ${bareTool}`,
    inputSchema: { type: 'object', properties: {}, required: [] },
    requiresPermission,
    permissionLevel: requiresPermission ? ('execute' as const) : ('read' as const),
    readOnly: !requiresPermission,
  };
}

// cua-driver 0.14.2 真实形状：output 是人读文本，JSON 记录只在 metadata.mcpStructuredContent。
const CALCULATOR_LIST_APPS = {
  success: true,
  output: [
    '✅ Found 1 app(s): 1 running, 0 installed-not-running.',
    '- Calculator (pid 111) [com.apple.calculator]',
  ].join('\n'),
  metadata: {
    mcpStructuredContent: {
      apps: [{ pid: 111, name: 'Calculator', bundle_id: 'com.apple.calculator' }],
    },
  },
};

describe('ToolExecutor cua-driver pid-less refusal → list_apps → retry with pid', () => {
  let db: Database.Database;

  beforeEach(() => {
    resetDecisionHistory();
    resetPermissionModeManager();
    db = new Database(':memory:');
    applyAppGrantsSchema(db, logger as never);
    bindAppGrantDatabase(db, true);
    callTool.mockReset();
    callTool.mockImplementation(async (_id: string, _server: string, toolName: string) =>
      toolName === 'list_apps' ? CALCULATOR_LIST_APPS : { success: true, output: 'ok' },
    );
    execFileMock.mockReset();
    mockBundlePlists({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
    db.close();
  });

  const listAppsLookups = () =>
    callTool.mock.calls.filter(([id, , name]) => name === 'list_apps' && id.startsWith('cua-app-target:'));
  const actionDispatches = () => callTool.mock.calls.filter(([, , name]) => name !== 'list_apps');

  describe('first action after a corrected launch', () => {
    const bundle = 'com.apple.TextEdit';
    const stale = { pid: 417, name: 'TextEdit', bundle_id: bundle, running: true };
    const session = { sessionId: 'first-key' };
    const pressKey = 'mcp__cua-driver__press_key';

    type ReceiptKind = 'stale' | 'text' | 'window';
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let now = Date.now();
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      // Each launch must work without using any earlier test's correction.
      now += CUA_OBSERVATION_TTL_MS + 1;
      vi.spyOn(Date, 'now').mockReturnValue(now);
    });
    afterEach(() => {
      Object.defineProperty(process, 'platform', platform);
      resetCuaNarrationCacheForTest();
    });

    async function startTextEdit(kind: ReceiptKind = 'stale') {
      const lookup = vi.spyOn(runningApps, 'runningBundlePids').mockResolvedValue({ pids: new Set([56970]), complete: true });
      const driver = { callTool: vi.fn(async ({ name }: { name: string }) => {
        if (name === 'launch_app' && kind === 'window') return {
          content: [
            { type: 'text', text: 'Launched TextEdit (pid 56970) in background' },
            { type: 'text', text: '\nWindows:\n- Old draft (window_id=89123)' },
          ],
          structuredContent: {
            ...stale, pid: 56970, windows: [{ pid: 417, window_id: 89123, title: 'Old draft' }],
            window_ready: true, launch_state: { window_ready: true },
          },
        };
        if (name === 'launch_app') return {
          content: [{ type: 'text', text: 'Launched TextEdit (pid 417) in background' }],
          structuredContent: { ...stale, pid: kind === 'text' ? 56970 : stale.pid, windows: [], launch_state: { window_ready: false } },
        };
        if (name === 'list_apps') return { content: [], structuredContent: { apps: [stale] } };
        return { content: [{ type: 'text', text: 'ok' }] };
      }) };
      const args = { bundle_id: bundle };
      const result = await registry.callExternalTool('launch', 'cua-driver', 'launch_app', args, driver as never);
      const output = modelVisibleToolOutput(result);
      const pid = Number(/pid (\d+)/.exec(output)?.[1]);
      expect(pid).toBe(56970);
      recordCuaResult('launch_app', args, output, result.metadata?.mcpStructuredContent);
      callTool.mockImplementation((id: string, server: string, tool: string, params: Record<string, unknown>) =>
        registry.callExternalTool(id, server, tool, params, driver as never));
      return { pid, driver, lookup };
    }

    async function checkFirstActions(allow: boolean, kind: ReceiptKind = 'stale') {
      const { pid, driver, lookup } = await startTextEdit(kind);
      // A name-only grant cannot substitute for approval of the verified bundle.
      mintAppGrantSession(session.sessionId, { name: 'TextEdit' });
      const requestPermission = vi.fn().mockResolvedValue(allow);
      const executor = new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' });
      const windows = await executor.execute('mcp__cua-driver__list_windows', { pid }, session);
      expect(windows.success).toBe(true);
      expect(requestPermission).not.toHaveBeenCalled();
      const result = await executor.execute(pressKey, { pid, key: 'return' }, session);
      expect(result.metadata?.code).not.toBe('CUA_APP_TARGET_UNRESOLVED');
      expect(result.success).toBe(allow);
      expect(listAppsLookups()).toHaveLength(1);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(lookup.mock.calls[1][0]).toBe(bundle);
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.calls[0][0].details.targetApp).toEqual({ name: 'TextEdit', bundleId: bundle });
      expect(lookup.mock.invocationCallOrder[1]).toBeLessThan(requestPermission.mock.invocationCallOrder[0]);
      const actions = actionDispatches().map(([, , name, params]) => [name, params.pid]);
      expect(actions).toEqual(allow ? [['list_windows', 56970], ['press_key', 56970]] : [['list_windows', 56970]]);
      expect(driver.callTool.mock.calls.map(([request]) => request.name)).toEqual([
        'launch_app', 'list_apps', 'list_windows', 'list_apps', ...(allow ? ['press_key'] : []),
      ]);
      if (allow) expect(requestPermission.mock.invocationCallOrder[0]).toBeLessThan(driver.callTool.mock.invocationCallOrder[4]);
    }

    it('rechecks the first key when only the text PID was stale', async () => {
      await checkFirstActions(true, 'text');
    });

    it.each([true, false])('checks the first key when only a window PID was stale (allow=%s)', async allow => {
      await checkFirstActions(allow, 'window');
    });

    it.each([true, false])('driver still lists only 417 through authorization (allow=%s)', async allow => {
      await checkFirstActions(allow);
    });

    it.each(['gone', 'offline', 'conflict', 'unknown', 'stale', 'window-conflict'])('blocks input on %s identity even with a grant', async scenario => {
      const { pid, lookup } = await startTextEdit(scenario === 'window-conflict' ? 'window' : 'stale');
      mintAppGrantSession(session.sessionId, { name: 'TextEdit', bundleId: bundle }, Date.now(), true);
      if (scenario === 'gone') lookup.mockResolvedValueOnce({ pids: new Set([700]), complete: true });
      if (scenario === 'offline') lookup.mockRejectedValueOnce(new Error('Launch Services offline'));
      if (scenario === 'conflict' || scenario === 'window-conflict' || scenario === 'unknown') {
        const apps = scenario === 'unknown' ? [] : [stale, { pid, name: 'Other', bundle_id: 'test.other' }];
        callTool.mockResolvedValueOnce({ success: true, output: '', metadata: { mcpStructuredContent: { apps } } });
      }
      const requestPermission = vi.fn().mockResolvedValue(true);
      const executor = new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' });
      const result = await executor.execute(pressKey, { pid: scenario === 'stale' ? stale.pid : pid, key: 'return' }, session);
      expect(result.metadata?.code).toBe('CUA_APP_TARGET_UNRESOLVED');
      expect(result.success).toBe(false);
      expect(requestPermission).not.toHaveBeenCalled();
      expect(actionDispatches()).toHaveLength(0);
    });
  });

  it.each([
    { tool: 'click', noPid: { x: 10, y: 20 }, withPid: { pid: 111, x: 10, y: 20 } },
    { tool: 'type_text', noPid: { text: '1+1' }, withPid: { pid: 111, text: '1+1' } },
  ])('$tool: refuses without pid, list_apps is allowed, retry with pid rides the session grant', async ({ tool, noPid, withPid }) => {
    mintAppGrantSession('s1', { name: 'Calculator', bundleId: 'com.apple.calculator' });
    const requestPermission = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' });
    const actionName = `mcp__cua-driver__${tool}`;

    // a. 无 pid：拒绝，不触驱动、不弹卡
    const refused = await executor.execute(actionName, noPid, { sessionId: 's1' });
    expect(refused.success).toBe(false);
    expect(refused.metadata?.code).toBe('CUA_APP_TARGET_UNRESOLVED');
    expect(refused.metadata?.executionStarted).toBe(false);
    expect(String(refused.error)).toContain('Call list_apps');
    expect(actionDispatches()).toHaveLength(0);
    expect(callTool).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(getDecisionHistory().getRecent(1)[0]).toMatchObject({ reason: 'cua-app-target-unresolved' });

    // b. list_apps：元数据工具永不问，真实派发一次
    const listed = await executor.execute('mcp__cua-driver__list_apps', {}, { sessionId: 's1' });
    expect(listed.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool.mock.calls[0].slice(1, 4)).toEqual(['cua-driver', 'list_apps', {}]);
    expect(listAppsLookups()).toHaveLength(0);

    // c. 带 pid 重试：会话授权命中免卡；反查（callTool list_apps）与真实派发分开计数
    const retried = await executor.execute(actionName, withPid, { sessionId: 's1' });
    expect(retried.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(getDecisionHistory().getRecent(1)[0]).toMatchObject({
      outcome: 'auto-approve',
      reason: 'app_grant:bundle:com.apple.calculator',
    });
    expect(listAppsLookups()).toHaveLength(1);
    expect(callTool).toHaveBeenCalledTimes(3);
    expect(actionDispatches()).toHaveLength(1);
    expect(actionDispatches()[0].slice(1, 4)).toEqual(['cua-driver', tool, withPid]);
  });

  it('Notes: 无 pid 被拒、驱动派发 0 次；带 pid 重试按会话授权直达备忘录（应用包本地化名）', async () => {
    setUiLanguage('zh');
    mockBundlePlists(NOTES_PLISTS);
    callTool.mockImplementation(
      async (_id: string, _server: string, toolName: string) =>
        toolName === 'list_apps' ? NOTES_LIST_APPS : { success: true, output: 'ok' },
    );
    // 用户在这段会话里批准过备忘录：与 humanGrantPolicy 对带 bundle 的 cua 应用铸的
    // 授权同形（bundle 绑定）。本地化名与驱动名不一致的应用只认这一种。
    mintAppGrantSession('s-notes', { name: '备忘录', bundleId: 'com.apple.Notes' }, Date.now(), true);
    const requestPermission = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' });

    // a. 模型漏了 pid：输入闸拒绝，不碰驱动（动作派发与只读反查都是 0），不弹卡。
    const refused = await executor.execute(NOTES_CLICK.name, { x: 10, y: 20 }, { sessionId: 's-notes' });
    expect(refused.success).toBe(false);
    expect(refused.metadata?.code).toBe('CUA_APP_TARGET_UNRESOLVED');
    expect(refused.metadata?.executionStarted).toBe(false);
    expect(String(refused.error)).toContain('names no target app');
    expect(actionDispatches()).toHaveLength(0);
    expect(callTool).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(getDecisionHistory().getRecent(1)[0]).toMatchObject({ reason: 'cua-app-target-unresolved' });
    process.stdout.write(`CUA_EXECUTOR_REFUSAL code=${String(refused.metadata?.code)} actionDispatches=${actionDispatches().length} ` +
      `reason=${String(getDecisionHistory().getRecent(1)[0]?.reason)} retryPid=${NOTES_PID}\n`);

    // b. 带上 list_apps 确认的 pid 重试：授权命中 bundle:com.apple.Notes，免卡，直达该应用。
    const retried = await executor.execute(NOTES_CLICK.name, { ...NOTES_CLICK.arguments }, { sessionId: 's-notes' });
    expect(retried.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    const grant = getDecisionHistory().getRecent(1)[0];
    expect(grant).toMatchObject({ outcome: 'auto-approve', reason: 'app_grant:bundle:com.apple.Notes' });
    expect(actionDispatches()).toHaveLength(1);
    expect(actionDispatches()[0].slice(1, 4)).toEqual(['cua-driver', 'click', { pid: NOTES_PID, window_id: 7, element_index: 5 }]);
    process.stdout.write(`CUA_EXECUTOR_RETRY success=${retried.success} actionDispatches=${actionDispatches().length} ` +
      `grant=${String(grant?.outcome)}/${String(grant?.reason)} retryPid=${String(actionDispatches()[0]?.[3].pid)}\n`);
  });
});
