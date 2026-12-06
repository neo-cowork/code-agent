// ============================================================================
// N-PERM-CONNECTOR-RW-FU1 — 飞书只读授权链无头验收（owner decision A，2026-11-29）
//
// 一条验收流把四个条款钉在一起：
//   ① 定时任务（async_agent 拓扑）读飞书不出卡：requestPermission 直接
//      { approved: true, approvalSource: 'unattended-readonly' }，零 permission_request
//      事件、零授权行；有人值守会话（topology 'main'，会话 origin 指向 automation、
//      kind='cron'——生产 cronAgentSession 的形状）恰好一张卡，
//      details.connectorAccess={lark,read}、purpose=自动化标题、
//      startedByAutomation=true、scheduledTaskName=自动化标题。
//   ② 卡上答 allow_24h 后，另一个只读工具经 ToolExecutor 真链路执行时不再进审批：
//      pre-ask 命中 tool_grant:24h，注入的 requestPermission 零调用；tool_permission_grants
//      恰一行 connector-read:lark 且 expiresAt-grantedAt === TIER_24H_MS。
//   ③ listGrants 列得出飞书行（connectorAccess 'read'、source '24h'），revokeGrant
//      撤销后下一个读调用重新出卡。
//   ④ 全程没有 access:'write' 请求；写工具 calendarEvent_create 不吃读授权。
//
// 真对象：OrchestratorPermissionIsland / toolGrantStore（in-memory better-sqlite3 +
// applyToolGrantsSchema）/ grantLedger / RECOMMENDED_MCP_SERVERS / ToolExecutor 外层
// pre-ask（toolExecutor.ts:2257 的 resolvePreAskGrant 真实调用方）。
// 只 mock platform/logger/notification/database-session/mcp 通道，方式同
// connectorToolAccess.test.ts + toolExecutor.mcpDirect.test.ts。
// ============================================================================

import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { AgentEvent, PermissionRequest, PermissionResponse } from '../../../src/shared/contract';
import type { SessionOrigin } from '../../../src/shared/contract/session';

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  session: null as { title?: string; origin?: SessionOrigin } | null,
  automation: null as { title: string } | null,
}));
const ledger = vi.hoisted(() => ({
  appendPermissionDecision: vi.fn(),
  appendToolExecutionBegin: vi.fn(),
  appendToolExecutionComplete: vi.fn(),
}));
const mcp = vi.hoisted(() => ({
  getToolDefinitions: vi.fn(),
  parseMCPToolName: vi.fn(),
  callTool: vi.fn(),
  getServerState: vi.fn(),
  wasServerReaped: vi.fn(),
  ensureConnected: vi.fn(),
}));

vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => state.db,
    getSession: () => state.session,
    getRecentMessages: () => [],
    appendPermissionDecision: ledger.appendPermissionDecision,
    appendToolExecutionBegin: ledger.appendToolExecutionBegin,
    appendToolExecutionComplete: ledger.appendToolExecutionComplete,
  }),
}));
vi.mock('../../../src/host/services/sessionAutomation/sessionAutomationService', () => ({
  getSessionAutomationService: () => ({
    getBySourceRefId: () => state.automation,
    matchStandingGrant: () => false,
    listStandingGrantEntries: () => [],
  }),
}));
vi.mock('../../../src/host/mcp', () => ({
  getMCPClient: () => ({
    getToolDefinitions: mcp.getToolDefinitions,
    parseMCPToolName: mcp.parseMCPToolName,
    callTool: mcp.callTool,
    getServerState: mcp.getServerState,
    wasServerReaped: mcp.wasServerReaped,
    ensureConnected: mcp.ensureConnected,
  }),
}));
vi.mock('../../../src/host/tools/protocolRegistry', () => ({
  getProtocolRegistry: () => ({ getSchemas: () => [], has: () => false, resolve: vi.fn() }),
  isProtocolToolName: () => false,
  resetProtocolRegistry: () => {},
}));
vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({ getAllToolMeta: () => ({}) }),
}));

import { FEISHU_READONLY_TOOLS } from '../../../src/shared/constants/feishu';
import { TOOL_GRANT_TIERS } from '../../../src/shared/constants/timeouts';
import { RECOMMENDED_MCP_SERVERS } from '../../../src/shared/constants/mcpCatalog';
import { classifyConnectorTool } from '../../../src/host/permissions/connectorToolAccess';
import { applyToolGrantsSchema } from '../../../src/host/services/core/database/schemaToolGrants';
import { bindToolGrantDatabase, listToolGrants } from '../../../src/host/permissions/toolGrantStore';
import { resolvePreAskGrant } from '../../../src/host/permissions/preAskGrant';
import { listGrants, revokeGrant } from '../../../src/host/permissions/grantLedger';
import { resetConfirmationGate } from '../../../src/host/agent/confirmationGate';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getDenialRegistry } from '../../../src/host/security/denialRegistry';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { resetToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const READ_LIST = 'mcp__lark__calendar_v4_calendarEvent_list';
const READ_FREEBUSY = 'mcp__lark__calendar_v4_freebusy_list';
const WRITE_CREATE = 'mcp__lark__calendar_v4_calendarEvent_create';
const SESSION = 'session-feishu-read';
const AUTOMATION_TITLE = 'weekly schedule digest';
const larkCatalogEntry = RECOMMENDED_MCP_SERVERS.find((entry) => entry.id === 'lark');

const islands: OrchestratorPermissionIsland[] = [];

function makeIsland(topology: 'main' | 'async_agent', events: PermissionRequest[]): OrchestratorPermissionIsland {
  const island = new OrchestratorPermissionIsland({
    getSettings: () => ({
      ...DEFAULT_SETTINGS,
      permissions: {
        ...DEFAULT_SETTINGS.permissions,
        autoApprove: { read: false, write: false, execute: false, network: false },
        blockedCommands: [],
      },
    }),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => topology,
    hasApprovalUi: () => true,
    onEvent: (event: AgentEvent) => {
      if (event.type === 'permission_request') events.push(event.data as PermissionRequest);
    },
  });
  islands.push(island);
  return island;
}

/** 有人值守：发起一次读请求 → 恰好一张卡 → 用给定应答裁决 → 返回发出的请求。 */
async function attendedAsk(
  island: OrchestratorPermissionIsland,
  events: PermissionRequest[],
  tool: string,
  response: PermissionResponse,
): Promise<PermissionRequest> {
  const before = events.length;
  const pending = island.requestPermission({ tool, type: 'mcp', sessionId: SESSION, runId: 'weekly-run', details: {} });
  expect(events).toHaveLength(before + 1);
  const card = events[events.length - 1];
  expect(island.handlePermissionResponse(card.id, response)).toBe('delivered');
  await expect(pending).resolves.toMatchObject({ approved: true });
  return card;
}

/** ① attended + ②③④ 共用的授权前置：答 allow_24h，铸出 connector-read:lark 行。 */
async function attendAndGrant24h(events: PermissionRequest[]): Promise<OrchestratorPermissionIsland> {
  // 生产 cron 会话的 origin 形状（cronAgentSession.ts:65-76）：kind 必填。
  // 少了 kind，withUserRequestQuote 不置 startedByAutomation/scheduledTaskName，
  // 卡面会多出生产上被来源行顶掉的「用途：」行（PR#4190 review I1）。
  state.session = {
    title: '日程汇总',
    origin: { kind: 'cron', id: 'automation-weekly-digest', name: AUTOMATION_TITLE },
  };
  state.automation = { title: AUTOMATION_TITLE };
  const island = makeIsland('main', events);
  const card = await attendedAsk(island, events, READ_LIST, 'allow_24h');
  expect(card.details.connectorAccess).toEqual({ connectorId: 'lark', connectorName: '飞书', access: 'read' });
  expect(card.details.purpose).toBe(AUTOMATION_TITLE);
  expect(card.details.startedByAutomation).toBe(true);
  expect(card.details.scheduledTaskName).toBe(AUTOMATION_TITLE);
  expect(card.details.userRequest).toBeUndefined();
  return island;
}

function grantRows(): Array<Record<string, unknown>> {
  return state.db!
    .prepare('SELECT tool_key, tool_name, target, granted_at, expires_at FROM tool_permission_grants')
    .all() as Array<Record<string, unknown>>;
}

describe('Feishu read-only grant chain acceptance (N-PERM-CONNECTOR-RW-FU1)', () => {
  beforeEach(() => {
    state.db = new Database(':memory:');
    applyToolGrantsSchema(state.db, { info: vi.fn() } as never);
    bindToolGrantDatabase(state.db, true);
    state.session = null;
    state.automation = null;
    resetPermissionModeManager();
    resetDecisionHistory();
    resetConfirmationGate();
    getDenialRegistry().clearAll();
    resetToolResolver();
    ledger.appendPermissionDecision.mockReset();
    ledger.appendToolExecutionBegin.mockReset();
    ledger.appendToolExecutionComplete.mockReset();
    mcp.getToolDefinitions.mockReset();
    mcp.getToolDefinitions.mockReturnValue([READ_LIST, READ_FREEBUSY, WRITE_CREATE].map((name) => ({
      name,
      description: `[MCP:lark] ${name}`,
      inputSchema: { type: 'object', properties: {}, required: [] },
      requiresPermission: true,
      permissionLevel: 'network',
    })));
    mcp.parseMCPToolName.mockImplementation((name: string) => (
      name.startsWith('mcp__lark__') ? { serverName: 'lark', toolName: name.slice('mcp__lark__'.length) } : null
    ));
    mcp.callTool.mockReset();
    mcp.callTool.mockResolvedValue({ toolCallId: 'call-1', success: true, output: 'ok', duration: 5 });
    mcp.getServerState.mockReset().mockReturnValue(undefined);
    mcp.wasServerReaped.mockReset().mockReturnValue(false);
    mcp.ensureConnected.mockReset().mockResolvedValue(false);
  });
  afterEach(() => {
    for (const island of islands.splice(0)) island.drainPendingPermissions('deny');
    bindToolGrantDatabase(null, true);
    state.db?.close();
    state.db = null;
    state.session = null;
    state.automation = null;
    resetPermissionModeManager();
    resetConfirmationGate();
    getDenialRegistry().clearAll();
  });

  it('① scheduled task reads Feishu without a card; attended conversation gets exactly one read card', async () => {
    expect(larkCatalogEntry?.name).toBe('飞书');
    expect(larkCatalogEntry?.readOnlyTools).toEqual([...FEISHU_READONLY_TOOLS]);

    // Scheduled path (decision A): async_agent topology → auto-approve, zero cards, zero grants.
    const scheduledEvents: PermissionRequest[] = [];
    const scheduledIsland = makeIsland('async_agent', scheduledEvents);
    const scheduledPending = scheduledIsland.requestPermission({
      tool: READ_LIST, type: 'mcp', sessionId: 'cron-feishu-digest', runId: 'cron-run', details: {},
    });
    const settled = await Promise.race([
      scheduledPending.then((result) => ({ resolved: true as const, result })),
      new Promise<{ resolved: false }>((resolve) => setTimeout(() => resolve({ resolved: false }), 500)),
    ]);
    expect(settled).toEqual({ resolved: true, result: { approved: true, approvalSource: 'unattended-readonly' } });
    expect(scheduledEvents).toHaveLength(0);
    expect(listToolGrants()).toHaveLength(0);
    expect(grantRows()).toHaveLength(0);

    // Attended path: exactly one card, connectorAccess read, purpose = automation title.
    const events: PermissionRequest[] = [];
    const island = await attendAndGrant24h(events);
    expect(island).toBeTruthy();
    const card = events[0];
    process.stdout.write(`attended card: ${JSON.stringify(card)}\n`);
  });

  it('② after allow_24h a different read tool never reaches approval (pre-ask hit, tool_grant:24h)', async () => {
    const events: PermissionRequest[] = [];
    await attendAndGrant24h(events);

    // The executor shares the same minted grant store. Its island auto-denies any card —
    // under a correct read grant no card may exist at all.
    const execEvents: PermissionRequest[] = [];
    const execIsland = new OrchestratorPermissionIsland({
      getSettings: () => ({
        ...DEFAULT_SETTINGS,
        permissions: {
          ...DEFAULT_SETTINGS.permissions,
          autoApprove: { read: false, write: false, execute: false, network: false },
          blockedCommands: [],
        },
      }),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event: AgentEvent) => {
        if (event.type !== 'permission_request') return;
        execEvents.push(event.data as PermissionRequest);
        if (!event.data.resolved) queueMicrotask(() => execIsland.handlePermissionResponse(event.data.id, 'deny'));
      },
    });
    islands.push(execIsland);
    const askSpy = vi.fn((request: Parameters<OrchestratorPermissionIsland['requestPermission']>[0]) =>
      execIsland.requestPermission(request));
    const executor = new ToolExecutor({ workingDirectory: process.cwd(), requestPermission: askSpy });
    executor.setAuditEnabled(false);

    const execPending = executor.execute(READ_FREEBUSY, { calendar_id: 'primary' }, {
      sessionId: SESSION, runId: 'weekly-run-2', currentToolCallId: 'call-freebusy-1',
    });
    const outcome = await Promise.race([
      execPending.then((result) => ({ resolved: true as const, result })),
      new Promise<{ resolved: false }>((resolve) => setTimeout(() => resolve({ resolved: false }), 500)),
    ]);
    expect(outcome.resolved).toBe(true);
    if (outcome.resolved) expect(outcome.result.success).toBe(true);

    expect(askSpy).not.toHaveBeenCalled();
    expect(execEvents).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(mcp.callTool).toHaveBeenCalledTimes(1);
    expect(ledger.appendPermissionDecision).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: READ_FREEBUSY, reason: 'tool_grant:24h' }),
    );

    const rows = grantRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool_key: 'connector-read:lark', tool_name: 'connector-read:lark', target: null });
    expect(Number(rows[0].expires_at) - Number(rows[0].granted_at)).toBe(TOOL_GRANT_TIERS.TIER_24H_MS);
    process.stdout.write(`tool_permission_grants row: ${JSON.stringify(rows[0])}\n`);
  });

  it('③ listGrants shows the Feishu read row; revokeGrant removes it and the next read asks again', async () => {
    const events: PermissionRequest[] = [];
    const island = await attendAndGrant24h(events);

    const row = listGrants().find((grant) => grant.connectorAccess === 'read');
    expect(row).toMatchObject({ label: '飞书', connectorAccess: 'read', source: '24h', kind: 'tool-timed' });
    expect(row?.expiresAt).toBeGreaterThan(Date.now());
    process.stdout.write(`listGrants row: ${JSON.stringify(row)}\n`);

    expect(revokeGrant(row!.id)).toBe(true);
    expect(listGrants().find((grant) => grant.id === row!.id)).toBeUndefined();
    expect(
      resolvePreAskGrant({ toolName: READ_LIST, sessionId: SESSION, runId: 'weekly-run-3', standingGrantTarget: null, computerApp: null, blocked: false }),
    ).toBeNull();

    // The next read call must emit a fresh permission_request again.
    const again = island.requestPermission({ tool: READ_LIST, type: 'mcp', sessionId: SESSION, runId: 'weekly-run-3', details: {} });
    expect(events).toHaveLength(2);
    expect(events[1].details.connectorAccess?.access).toBe('read');
    expect(island.handlePermissionResponse(events[1].id, 'deny')).toBe('delivered');
    await expect(again).resolves.toMatchObject({ approved: false });
  });

  it('④ no card ever carries write access; the write tool is not covered by the read grant', async () => {
    const events: PermissionRequest[] = [];
    await attendAndGrant24h(events);

    for (const event of events) expect(event.details.connectorAccess?.access).toBe('read');
    expect(classifyConnectorTool(WRITE_CREATE)?.access).toBe('write');
    expect(
      resolvePreAskGrant({ toolName: WRITE_CREATE, sessionId: SESSION, runId: 'weekly-run-4', standingGrantTarget: null, computerApp: null, blocked: false }),
    ).toBeNull();
    for (const bare of FEISHU_READONLY_TOOLS) {
      const runtime = `mcp__lark__${bare.replace(/\./g, '_')}`;
      expect(classifyConnectorTool(runtime)?.access).toBe('read');
    }
  });
});
