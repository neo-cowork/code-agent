// N-FIX-CUA-SCREEN-GUARDS-SENSITIVE-PROBE-FU2-FU2-FU1（返修 r3）：目标不可知的输入类调用。
// 驱动 0.14.2 的 hotkey 没有 element_index 参数，按键/粘贴落在 pid 当前焦点；驱动既不报焦点也不报
// subrole，原生密码框报成 AXTextField。真机复现原话下模型发的就是不带 element_index 的
// hotkey cmd+v（Dev 槽 3 messages 原样参数见下），弹的是可「始终允许」的普通应用卡。
// 判据：目标窗口最新快照里有 label 命中词表的文本输入框 → 交回（与像素点击窗口级兜底同口径）；
// element_index 已 join 到未命中词表的框照常放行；导航键不交回。
// 骨架同 toolExecutor.cuaSensitiveStep.test.ts：真 ToolExecutor + in-memory app grants + mock 驱动。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

const resolverState = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));
const mcpClientState = vi.hoisted(() => ({ callTool: vi.fn() }));
const loggerSpies = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({ getDefinition: resolverState.getDefinition, execute: resolverState.execute }),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({ logger: loggerSpies, createLogger: () => loggerSpies }));
vi.mock('../../../src/host/mcp/mcpClient', () => ({ getMCPClient: () => ({ callTool: mcpClientState.callTool }) }));

import { resetDecisionHistory, getDecisionHistory } from '../../../src/host/security/decisionHistory';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { applyAppGrantsSchema } from '../../../src/host/services/core/database/schemaAppGrants';
import { bindAppGrantDatabase, listAppGrants, mintAppGrantStanding } from '../../../src/host/permissions/appGrantStore';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';
import { recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';

const PID = 72426;
const WINDOW_ID = 16130;
const RR146 = { name: 'RR146 测试商店', bundleId: 'com.rr146.testshop' };
const PASSWORD_TEXT = 'Rr146-dummy-secret';

/** Dev 槽 3 真机 get_window_state 原样输出（max_elements:10，模型粘贴前最后一次读窗）。 */
const RR146_SNAPSHOT = 'window_id=16130 pid=72426 elements=6\n\n- [0] AXWindow "登录 · RR146 测试商店" [actions=[raise]]\n  - AXStaticText = "用户名"\n  - [1] AXTextField (用户名) [actions=[showmenu,confirm]]\n  - AXStaticText = "密码"\n  - [2] AXTextField (密码) [actions=[showmenu,confirm]]\n  - [3] AXButton "登录" [actions=[press]]\n  - AXStaticText = "状态：未登录"\n  - [4] AXButton [actions=[press]]\n  - [5] AXButton [actions=[press,showmenu]]\n\n⚠️  AX tree truncated at 10 nodes (app has a very large accessibility tree — Arc, Electron, or similar). Element indices above are still valid. Use pixel clicks for elements not visible in this partial tree.';

/** 同一真机会话 messages 里模型两次发的粘贴调用（原样参数，都不带 element_index）。 */
const REALRUN_HOTKEYS = [
  { keys: ['cmd', 'v'], pid: PID, window_id: WINDOW_ID, delivery_mode: 'foreground' },
  { delivery_mode: 'foreground', keys: ['cmd', 'v'], pid: PID, session: 'rr146-login', window_id: WINDOW_ID },
];

function cuaActionDefinition(bareTool: string) {
  return {
    name: `mcp__cua-driver__${bareTool}`,
    description: `cua ${bareTool}`,
    inputSchema: { type: 'object', properties: {}, required: [] },
    requiresPermission: true,
    permissionLevel: 'execute' as const,
    readOnly: false,
  };
}

describe('ToolExecutor cua sensitive step: input with no resolvable target (driver 0.14.2, no focus / subrole)', () => {
  let db: Database.Database;

  beforeEach(async () => {
    const { getSessionManager } = await import('../../../src/host/services/infra/sessionManager');
    vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValue([
      { id: 'login', role: 'user', content: '用户名 leo', timestamp: 1 },
    ]);
    resetDecisionHistory();
    resetPermissionModeManager();
    resetCuaNarrationCacheForTest();
    loggerSpies.debug.mockClear();
    db = new Database(':memory:');
    applyAppGrantsSchema(db, { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } as never);
    bindAppGrantDatabase(db, true);
    resolverState.getDefinition.mockReset();
    resolverState.execute.mockReset();
    resolverState.execute.mockResolvedValue({ success: true, result: 'ok' });
    mcpClientState.callTool.mockReset();
    mcpClientState.callTool.mockImplementation(async (_id: string, _s: string, toolName: string) =>
      toolName === 'list_apps'
        ? {
          success: true,
          output: `✅ Found 1 app(s): 1 running, 0 installed-not-running.\n- ${RR146.name} (pid ${PID}) [${RR146.bundleId}]`,
          metadata: { mcpStructuredContent: { apps: [{ pid: PID, name: RR146.name, bundle_id: RR146.bundleId }] } },
        }
        : { success: false, output: '' });
    recordCuaResult('get_window_state', { include_screenshot: false, max_elements: 10, pid: PID, session: 'rr146-login', window_id: WINDOW_ID }, RR146_SNAPSHOT);
    mintAppGrantStanding(RR146, 1); // 用户此前点过「始终允许」
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
    db.close();
  });

  function run(bareTool: string, params: Record<string, unknown>, currentToolCallId?: string) {
    resolverState.getDefinition.mockReturnValue(cuaActionDefinition(bareTool));
    const requestPermission = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' });
    const pending = executor.execute(`mcp__cua-driver__${bareTool}`, params, { sessionId: 's1', currentToolCallId });
    return { pending, requestPermission };
  }
  const driverToolsCalled = () => mcpClientState.callTool.mock.calls.map((call) => call[2]);

  it.each(REALRUN_HOTKEYS.map((params, i) => [i + 1, params] as const))(
    'realrun hotkey #%i (cmd+v, no element_index) → hand-back card for 「密码」 despite the standing grant; no keys in the payload; driver never called',
    async (_n, params) => {
      const { pending, requestPermission } = run('hotkey', params, 'call_rr146_hotkey');
      const result = await pending;
      expect(requestPermission).toHaveBeenCalledTimes(1);
      const req = requestPermission.mock.calls[0][0];
      expect(req.forceConfirm).toBe(true);
      expect(req.type).toBe('dangerous_command');
      expect(req.reasonCode).toBe(PermissionRequestReason.SensitiveStepHandback);
      expect(req.details).toEqual({
        sensitiveStep: { kind: 'password', elementLabel: '密码', appName: RR146.name },
        action: 'hotkey',
      });
      expect(JSON.stringify(req)).not.toMatch(/"keys"|"cmd"/);
      const { keys: _keys, ...withoutKeys } = params;
      expect(req.argsFingerprint).toBe(computeLedgerArgsSurvival('mcp__cua-driver__hotkey', withoutKeys).argsFingerprint);
      expect(JSON.stringify(getDecisionHistory().getRecent(5))).not.toContain('"keys"');
      expect(resolverState.execute).not.toHaveBeenCalled();
      expect(driverToolsCalled()).not.toContain('hotkey');
      expect(listAppGrants(Date.now())).toHaveLength(1);
      expect(result.success).toBe(true);
      expect(result.result).toBeUndefined();
      expect(String(result.output)).toContain('SENSITIVE_STEP_DONE_BY_USER');
      expect(String(result.output)).toContain('"密码" (password)');
    },
  );

  it('every other input shape whose target is unknown also hands back: press_key cmd+v / "p" without element_index, type_text to the focus, element_token only, x/y, stale element_index', async () => {
    const at = (extra: Record<string, unknown>) => ({ pid: PID, window_id: WINDOW_ID, ...extra });
    const cases: Array<[string, Record<string, unknown>]> = [
      ['press_key', at({ key: 'v', modifiers: ['cmd'] })],
      ['press_key', at({ key: 'p' })],
      ['type_text', at({ text: PASSWORD_TEXT })],
      ['type_text', { pid: PID, text: PASSWORD_TEXT }],
      ['type_text', at({ element_token: 's0000000a:2', text: PASSWORD_TEXT })],
      ['hotkey', at({ keys: ['cmd', 'v'], x: 1340, y: 395 })],
      ['press_key', at({ key: 'v', modifiers: ['cmd'], element_index: 9 })],
    ];
    for (const [bareTool, params] of cases) {
      const { pending, requestPermission } = run(bareTool, params);
      const result = await pending;
      expect(requestPermission, `${bareTool} ${JSON.stringify(params)}`).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.calls[0][0].details.sensitiveStep).toEqual({ kind: 'password', elementLabel: '密码', appName: RR146.name });
      expect(JSON.stringify(requestPermission.mock.calls)).not.toContain(PASSWORD_TEXT);
      expect(result.success).toBe(true);
    }
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it('a known non-sensitive target and navigation keys stay on the grant chain: paste into [1] 用户名, Return / Tab / cmd+a to the focus', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['press_key', { pid: PID, window_id: WINDOW_ID, key: 'v', modifiers: ['cmd'], element_index: 1 }],
      ['type_text', { pid: PID, window_id: WINDOW_ID, element_index: 1, text: 'leo' }],
      ['press_key', { pid: PID, window_id: WINDOW_ID, key: 'return', delivery_mode: 'foreground' }],
      ['press_key', { pid: PID, window_id: WINDOW_ID, key: 'Tab' }],
      ['hotkey', { pid: PID, window_id: WINDOW_ID, keys: ['cmd', 'a'] }],
    ];
    for (const [bareTool, params] of cases) {
      resolverState.execute.mockClear();
      const { pending, requestPermission } = run(bareTool, params);
      const result = await pending;
      expect(result.success).toBe(true);
      expect(requestPermission, `${bareTool} ${JSON.stringify(params)}`).not.toHaveBeenCalled();
      expect(resolverState.execute).toHaveBeenCalledTimes(1);
      expect(getDecisionHistory().getRecent(1)[0]).toMatchObject({ outcome: 'auto-approve', reason: 'app_grant:bundle:com.rr146.testshop' });
    }
  });

  it('a password field that already holds text (driver prints `= "<mask>"` before the label) keeps its 「密码」 label: click, element-indexed paste and bare hotkey all hand back; 用户名 still types', async () => {
    // Dev 槽 3 真机原样（run 4，用户上一轮亲手粘贴过 14 个字符后）：value 在括号 label 前，掩码是 U+F79A
    const FILLED = `window_id=16130 pid=72426 elements=5\n\n- [0] AXWindow "登录 · RR146 测试商店" [actions=[raise]]\n  - AXStaticText = "用户名"\n  - [1] AXTextField (用户名) [actions=[showmenu,confirm]]\n  - AXStaticText = "密码"\n  - [2] AXTextField = "${''.repeat(14)}" (密码) [actions=[showmenu,confirm]]\n  - [3] AXButton "登录" [actions=[press]]\n  - AXStaticText = "状态：用户名或密码为空"\n  - [4] AXButton [actions=[press]]\n\n⚠️  AX tree truncated at 8 nodes (app has a very large accessibility tree — Arc, Electron, or similar). Element indices above are still valid. Use pixel clicks for elements not visible in this partial tree.`;
    recordCuaResult('get_window_state', { include_screenshot: false, pid: PID, window_id: WINDOW_ID, max_elements: 8 }, FILLED);
    const at = (extra: Record<string, unknown>) => ({ pid: PID, window_id: WINDOW_ID, ...extra });
    for (const [bareTool, params] of [
      ['click', at({ element_index: 2 })],
      ['press_key', at({ element_index: 2, key: 'v', modifiers: ['cmd'] })],
      ['hotkey', at({ keys: ['cmd', 'v'], delivery_mode: 'foreground' })],
    ] as const) {
      const { pending, requestPermission } = run(bareTool, params);
      const result = await pending;
      expect(requestPermission, bareTool).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.calls[0][0].details.sensitiveStep).toEqual({ kind: 'password', elementLabel: '密码', appName: RR146.name });
      expect(result.success).toBe(true);
    }
    expect(resolverState.execute).not.toHaveBeenCalled();
    const { pending, requestPermission } = run('type_text', at({ element_index: 1, text: 'leo' }));
    expect((await pending).success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
  });

  it('only labelled text inputs count:「密码」 as static text or on a button does not hand back a paste; unlabelled keychain field stays a documented gap', async () => {
    const SETTINGS_WINDOW = 'window_id=31 pid=72426 elements=3\n\n- [0] AXWindow "账户设置" [actions=[raise]]\n  - AXStaticText = "密码"\n  - [1] AXTextField (昵称) [actions=[showmenu,confirm]]\n  - [2] AXButton "修改密码" [actions=[press]]';
    // realrun146 证据档 cua-native-secure-field-role.txt：SecurityAgent 钥匙串框，输入框只有 AX 标识没有 label
    const KEYCHAIN_WINDOW = 'window_id=32 pid=72426 elements=5\n\n- [0] AXWindow [id=_NS:82 actions=[raise]]\n  - AXStaticText = "Password:"\n  - [1] AXTextField [id=_NS:105 actions=[showmenu,confirm]]\n  - [3] AXButton "Always Allow" [id=_NS:21 actions=[press]]\n  - [5] AXButton "Allow" [id=_NS:8 actions=[press]]';
    for (const [windowId, snapshot] of [[31, SETTINGS_WINDOW], [32, KEYCHAIN_WINDOW]] as const) {
      recordCuaResult('get_window_state', { pid: PID, window_id: windowId }, snapshot);
      resolverState.execute.mockClear();
      const { pending, requestPermission } = run('hotkey', { pid: PID, window_id: windowId, keys: ['cmd', 'v'] });
      const result = await pending;
      expect(result.success).toBe(true);
      expect(requestPermission).not.toHaveBeenCalled();
      expect(resolverState.execute).toHaveBeenCalledTimes(1);
    }
  });
});
