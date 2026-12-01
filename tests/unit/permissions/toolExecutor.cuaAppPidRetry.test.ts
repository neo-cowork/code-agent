// N-COMPUTERUSE-CUADRIVER-APPGRANT-FU1：模型给 click / type_text 漏了 pid 时的恢复路径。
// 经生产入口 ToolExecutor.execute 走一整串：无 pid → 拒绝（不碰驱动、不执行）→ list_apps
// （元数据工具永不问）→ 带 pid 重试（会话授权命中，免卡直通）。
// 只 mock 驱动边界：getMCPClient().callTool（只读反查）与 getToolResolver().execute（真实派发）；
// ToolExecutor、appGrantStore（内存 SQLite）、decisionHistory 都是真的。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

const resolverState = vi.hoisted(() => ({
  getDefinition: vi.fn(),
  execute: vi.fn(),
}));

const mcpClientState = vi.hoisted(() => ({
  callTool: vi.fn(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: resolverState.getDefinition,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({ callTool: mcpClientState.callTool }),
}));

import { resetDecisionHistory, getDecisionHistory } from '../../../src/host/security/decisionHistory';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { applyAppGrantsSchema } from '../../../src/host/services/core/database/schemaAppGrants';
import { bindAppGrantDatabase, mintAppGrantSession } from '../../../src/host/permissions/appGrantStore';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';

const logger = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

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
    resolverState.getDefinition.mockReset();
    resolverState.getDefinition.mockImplementation((name: string) => {
      const bare = name.replace(/^mcp__cua-driver__/, '');
      return cuaDefinition(bare, bare !== 'list_apps');
    });
    resolverState.execute.mockReset();
    resolverState.execute.mockResolvedValue({ success: true, result: 'ok' });
    mcpClientState.callTool.mockReset();
    mcpClientState.callTool.mockImplementation(
      async (_id: string, _server: string, toolName: string) =>
        toolName === 'list_apps' ? CALCULATOR_LIST_APPS : { success: false, output: '' },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
    db.close();
  });

  const listAppsLookups = () =>
    mcpClientState.callTool.mock.calls.filter((call) => call[2] === 'list_apps');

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
    expect(resolverState.execute).not.toHaveBeenCalled();
    expect(mcpClientState.callTool).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(getDecisionHistory().getRecent(1)[0]).toMatchObject({ reason: 'cua-app-target-unresolved' });

    // b. list_apps：元数据工具永不问，真实派发一次
    const listed = await executor.execute('mcp__cua-driver__list_apps', {}, { sessionId: 's1' });
    expect(listed.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(resolverState.execute.mock.calls[0][0]).toBe('mcp__cua-driver__list_apps');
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
    expect(resolverState.execute).toHaveBeenCalledTimes(2);
    expect(resolverState.execute.mock.calls[1][0]).toBe(actionName);
    expect(resolverState.execute.mock.calls[1][1]).toMatchObject({ pid: 111 });
  });
});
