// ============================================================================
// 「Approval request raised」审批溯源日志（N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1）
// 判据：① 日志带脱敏 commandSummary（buildParkedArgsPreview 同源）/ decisionRuleIds
//       （decisionTrace.steps 的 <layer>:<rule>，截 8 条，无 trace 时空数组）/ skillBoundary
//       （skillName/allowedTools/strict/source）/ ledgerOrigin / reasonCode；
// ② origin（host 内部字段）不进 permission_request 事件、不进 pending_approvals 载荷；
// ③ 无 origin / 无 decisionTrace 时字段退化为 null / []。
// 全部走公开入口 OrchestratorPermissionIsland.requestPermission（真 orchestratorPermissions）。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loggerState = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: vi.fn(() => loggerState),
  logger: loggerState,
  default: loggerState,
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn() },
}));

import type { AppSettings } from '../../../src/shared/contract';
import type { DecisionLayer } from '../../../src/shared/contract/decisionTrace';
import type { PermissionRequest, PermissionRequestOrigin } from '../../../src/shared/contract/permission';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';
import type { ToolApprovalPayload } from '../../../src/shared/contract/pendingApproval';
import type { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';

const SECRET_TOKEN = 'sk-proj-TESTSECRET0123456789abcdef';
const SECRET_COMMAND = `curl -sS -H "Authorization: Bearer ${SECRET_TOKEN}" https://api.example.com/v1/data`;

const settings = (overrides: Partial<AppSettings['permissions']> = {}): AppSettings => ({
  permissions: {
    autoApprove: { read: false, write: false, execute: false, network: false },
    blockedCommands: [],
    devModeAutoApprove: false,
    ...overrides,
  },
} as AppSettings);

function makeRepo() {
  const insert = vi.fn();
  return {
    repo: { insert, resolve: vi.fn(() => 1) } as unknown as PendingApprovalRepository,
    insert,
  };
}

type PermissionEvent = { type: string; data: PermissionRequest & { id: string } };

function makeIsland(events: PermissionEvent[], insert: ReturnType<typeof vi.fn>) {
  return new OrchestratorPermissionIsland({
    getSettings: () => settings(),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: (event) => events.push(event as PermissionEvent),
    injectedPendingApprovalRepo: { insert, resolve: vi.fn(() => 1) } as unknown as PendingApprovalRepository,
  });
}

/** 真 orchestrator 侧「Approval request raised」日志对象（首个命中）。 */
function approvalRaisedLog(): Record<string, unknown> {
  const call = loggerState.info.mock.calls.find(([message]) => message === 'Approval request raised');
  if (!call) throw new Error('Approval request raised log line not found');
  return call[1] as Record<string, unknown>;
}

/** 10 步 decisionTrace（证明 decisionRuleIds 截 8）。 */
function tenStepTrace(): NonNullable<PermissionRequest['decisionTrace']> {
  const step = (layer: DecisionLayer, rule: string, index: number) => ({
    layer,
    rule,
    result: 'ask' as const,
    reason: `trace step ${index}`,
    durationMs: 1,
    timestamp: 1700000000000 + index,
  });
  return {
    toolName: 'Bash',
    finalOutcome: 'ask',
    totalDurationMs: 10,
    steps: [
      step('policy_enforcer', 'P:shell_policy', 1),
      step('guard_fabric', 'G:topology_ask', 2),
      step('permission_classifier', 'B1:shell_high_risk', 3),
      step('permission_classifier', 'B1:network_egress', 4),
      step('permission_classifier', 'R:five', 5),
      step('permission_classifier', 'R:six', 6),
      step('permission_classifier', 'R:seven', 7),
      step('permission_classifier', 'R:eight', 8),
      step('permission_classifier', 'R:nine', 9),
      step('plugin_hook', 'H:permission_request', 10),
    ],
  };
}

function bashAskRequest(sessionId: string, overrides: {
  origin?: PermissionRequestOrigin;
  decisionTrace?: NonNullable<PermissionRequest['decisionTrace']>;
} = {}): Omit<PermissionRequest, 'id' | 'timestamp'> {
  return {
    sessionId,
    parentToolUseId: 'toolu_origin_log_1',
    type: 'command',
    tool: 'Bash',
    reason: 'Execute shell command',
    reasonCode: PermissionRequestReason.ShellHighRisk,
    details: { command: SECRET_COMMAND },
    ...(overrides.decisionTrace !== undefined ? { decisionTrace: overrides.decisionTrace } : {}),
    ...(overrides.origin !== undefined ? { origin: overrides.origin } : {}),
  };
}

const FULL_ORIGIN: PermissionRequestOrigin = {
  ledgerOrigin: 'desktop',
  skillBoundary: { skillName: 'deploy-helper', allowedTools: ['Read', 'Grep'], strict: true },
};

describe('Approval request raised 审批溯源日志', () => {
  beforeEach(() => {
    resetPermissionModeManager();
    loggerState.info.mockClear();
    loggerState.warn.mockClear();
    loggerState.debug.mockClear();
    loggerState.error.mockClear();
  });

  afterEach(() => {
    resetPermissionModeManager();
  });

  it('withdraws only the stopped child and refuses late approval', async () => {
    const events: PermissionEvent[] = [];
    const island = makeIsland(events, makeRepo().insert);
    const stop = new AbortController();
    const waiting = island.requestPermission(bashAskRequest('child'), stop.signal);
    const direct = island.requestPermission(bashAskRequest('direct'));
    const cards = events.filter(e => e.type === 'permission_request');
    expect(cards).toHaveLength(2);
    stop.abort();
    stop.abort();
    expect(await waiting).toMatchObject({ approved: false, denialSource: 'cancelled' });
    expect(island.handlePermissionResponse(cards[0].data.id, 'allow')).not.toBe('delivered');
    expect(island.handlePermissionResponse(cards[1].data.id, 'deny')).toBe('delivered');
    expect((await direct).approved).toBe(false);
  });

  it('交互路径：日志带脱敏命令摘要 / 规则 id（截 8）/ skillBoundary / ledgerOrigin / reasonCode', async () => {
    const events: PermissionEvent[] = [];
    const { insert } = makeRepo();
    const island = makeIsland(events, insert);

    const promise = island.requestPermission(
      bashAskRequest('s-origin-log', { origin: FULL_ORIGIN, decisionTrace: tenStepTrace() }),
    );
    const event = events.find((e) => e.type === 'permission_request');
    if (!event) throw new Error('no permission_request event');
    expect(island.handlePermissionResponse(event.data.id, 'deny')).toBe('delivered');
    const result = await promise;
    expect(result.approved).toBe(false);

    const log = approvalRaisedLog();
    // ① 命令摘要：脱敏（buildParkedArgsPreview 同源），正文可辨、密钥不留明文
    expect(log.commandSummary).toContain('curl');
    expect(log.commandSummary).toContain('***REDACTED***');
    expect(log.commandSummary).not.toContain(SECRET_TOKEN);
    // ① 规则 id：decisionTrace.steps 的 <layer>:<rule>，截 8 条
    expect(log.decisionRuleIds).toEqual([
      'policy_enforcer:P:shell_policy',
      'guard_fabric:G:topology_ask',
      'permission_classifier:B1:shell_high_risk',
      'permission_classifier:B1:network_egress',
      'permission_classifier:R:five',
      'permission_classifier:R:six',
      'permission_classifier:R:seven',
      'permission_classifier:R:eight',
    ]);
    // ① skill 边界与执行器来源（本用例的边界未提供 source）
    expect(log.skillBoundary).toEqual({ skillName: 'deploy-helper', allowedTools: ['Read', 'Grep'], strict: true });
    expect(log.ledgerOrigin).toBe('desktop');
    expect(log.reasonCode).toBe(PermissionRequestReason.ShellHighRisk);
    // ④ 渲染端 permission_request 事件不含 host 内部溯源字段
    expect('origin' in event.data).toBe(false);
    expect('commandSummary' in event.data).toBe(false);
    expect('decisionRuleIds' in event.data).toBe(false);
  });

  it('日志保留 skillBoundary.source，事件与台账载荷不带 origin', async () => {
    const events: PermissionEvent[] = [];
    const { insert } = makeRepo();
    const island = makeIsland(events, insert);
    const skillBoundary = {
      skillName: 'deploy-helper',
      allowedTools: ['Read', 'Grep'],
      strict: true,
      source: 'user' as const,
    };

    const promise = island.requestPermission(
      bashAskRequest('s-origin-source', { origin: { ...FULL_ORIGIN, skillBoundary } }),
    );
    const event = events.find((e) => e.type === 'permission_request');
    if (!event) throw new Error('no permission_request event');
    expect(island.handlePermissionResponse(event.data.id, 'deny')).toBe('delivered');
    await promise;

    expect(approvalRaisedLog().skillBoundary).toStrictEqual(skillBoundary);
    expect('origin' in event.data).toBe(false);
    expect(insert).toHaveBeenCalledOnce();
    const payload = (insert.mock.calls[0] as unknown as [{ payload: ToolApprovalPayload }])[0].payload;
    expect('origin' in payload).toBe(false);
  });

  it('无人值守停车路径：日志同样带全溯源，台账载荷与事件不带 origin（④）', async () => {
    const events: PermissionEvent[] = [];
    const { insert } = makeRepo();
    const island = makeIsland(events, insert);
    getPermissionModeManager().markUnattendedSession('s-origin-parked');

    const promise = island.requestPermission(
      bashAskRequest('s-origin-parked', { origin: FULL_ORIGIN, decisionTrace: tenStepTrace() }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(insert).toHaveBeenCalledOnce();
    const payload = (insert.mock.calls[0] as unknown as [{ payload: ToolApprovalPayload }])[0].payload;
    expect('origin' in payload).toBe(false);
    expect(JSON.stringify(payload)).not.toContain('"origin"');
    const event = events.find((e) => e.type === 'permission_request');
    if (!event) throw new Error('no permission_request event');
    expect('origin' in event.data).toBe(false);

    const log = approvalRaisedLog();
    expect(log.ledgerOrigin).toBe('desktop');
    expect(log.skillBoundary).toEqual(FULL_ORIGIN.skillBoundary);
    expect(log.commandSummary).not.toContain(SECRET_TOKEN);
    expect((log.decisionRuleIds as string[]).length).toBe(8);

    expect(island.resolveParkedApproval(event.data.id, 'deny')).toBe(true);
    const result = await promise;
    expect(result.approved).toBe(false);
  });

  it('无 origin / 无 decisionTrace 的请求：ledgerOrigin / skillBoundary 退化 null，decisionRuleIds 空数组（③）', async () => {
    const events: PermissionEvent[] = [];
    const { insert } = makeRepo();
    const island = makeIsland(events, insert);

    const promise = island.requestPermission(bashAskRequest('s-origin-absent'));
    const event = events.find((e) => e.type === 'permission_request');
    if (!event) throw new Error('no permission_request event');
    expect(island.handlePermissionResponse(event.data.id, 'deny')).toBe('delivered');
    await promise;

    const log = approvalRaisedLog();
    expect(log.decisionRuleIds).toEqual([]);
    expect(log.skillBoundary).toBeNull();
    expect(log.ledgerOrigin).toBeNull();
    expect('origin' in event.data).toBe(false);
    // reasonCode 在主路径本来就随请求上抛，不因溯源字段缺席而丢
    expect(log.reasonCode).toBe(PermissionRequestReason.ShellHighRisk);
  });

  it('有 origin 但无 decisionTrace：规则 id 空数组、溯源字段仍在（③）', async () => {
    const events: PermissionEvent[] = [];
    const { insert } = makeRepo();
    const island = makeIsland(events, insert);

    const promise = island.requestPermission(
      bashAskRequest('s-origin-notrace', { origin: { ledgerOrigin: 'subagent' } }),
    );
    const event = events.find((e) => e.type === 'permission_request');
    if (!event) throw new Error('no permission_request event');
    expect(island.handlePermissionResponse(event.data.id, 'deny')).toBe('delivered');
    await promise;

    const log = approvalRaisedLog();
    expect(log.decisionRuleIds).toEqual([]);
    expect(log.skillBoundary).toBeNull();
    expect(log.ledgerOrigin).toBe('subagent');
  });
});
