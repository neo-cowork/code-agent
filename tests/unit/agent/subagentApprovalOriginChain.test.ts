// ============================================================================
// 子代理审批溯源全链（N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1）
// 生产链路逐跳真实组件，不用任何手工替身：
//   subagentToolRuntime 的真 ToolExecutor（ledgerOrigin:'subagent'，skill 边界 ask）
//     → subagentExecutionContext 的真 mapper（createProtocolSubagentExecutionContext）
//     → shadowAdapter 的真 buildCanUseToolFromLegacy
//     → 真 OrchestratorPermissionIsland.requestPermission（orchestrator 边界本体；
//       legacyCtx.requestPermission 只是「父会话把审批交给 island」的边界适配）。
// 断言：reasonCode（Bash buildPermissionRequest 的 ShellHighRisk）与
// ledgerOrigin:'subagent'、skillBoundary 一路不丢，到达 orchestrator 请求与
// 「Approval request raised」日志；渲染端 permission_request 事件不带 origin。
// ============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';

const loggerState = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const resolverState = vi.hoisted(() => ({
  getDefinition: vi.fn(),
  execute: vi.fn(),
}));

const mcpClientState = vi.hoisted(() => ({
  callTool: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: vi.fn(() => loggerState),
  logger: loggerState,
  default: loggerState,
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn() },
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: resolverState.getDefinition,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({ callTool: mcpClientState.callTool }),
}));

vi.mock('../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({
    isCacheable: () => false,
    get: () => null,
    set: vi.fn(),
  }),
}));

vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../src/host/agent/confirmationGate', () => ({
  getConfirmationGate: () => ({
    buildPreview: () => null,
    assessRiskLevel: () => 'low',
    shouldConfirm: () => false,
  }),
}));

vi.mock('../../../src/host/security/writeIsolation', () => ({
  getWriteIsolationManager: () => ({
    acquire: vi.fn(async () => () => {}),
  }),
  getWriteIsolationScope: () => null,
}));

import type { PermissionRequest } from '../../../src/shared/contract/permission';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';
import type { PermissionRequestData } from '../../../src/host/tools/types';
import type { ToolContext as LegacyToolContext } from '../../../src/host/tools/types';
import type { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { createProtocolSubagentExecutionContext } from '../../../src/host/agent/subagentExecutionContext';
import { buildCanUseToolFromLegacy } from '../../../src/host/tools/dispatch/shadowAdapter';
import type { ToolContext as ProtocolToolContext } from '../../../src/host/protocol/tools';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';

type PermissionEvent = { type: string; data: PermissionRequest & { id: string } };

function makeProtocolCtx(sessionId: string, toolCallId: string): ProtocolToolContext {
  return {
    runId: 'run-parent-1',
    sessionId,
    workspace: '/tmp/workbench',
    workingDir: '/tmp/workbench',
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: vi.fn(),
    modelConfig: { provider: 'mock', model: 'model-a' },
    resolver: { getDefinition: vi.fn() },
    currentToolCallId: toolCallId,
  } as unknown as ProtocolToolContext;
}

function approvalRaisedLog(): Record<string, unknown> {
  const call = loggerState.info.mock.calls.find(([message]) => message === 'Approval request raised');
  if (!call) throw new Error('Approval request raised log line not found');
  return call[1] as Record<string, unknown>;
}

describe('子代理审批溯源全链（真 executor → 真 mapper → 真 shadowAdapter → 真 island）', () => {
  beforeEach(() => {
    resetPermissionModeManager();
    resetDecisionHistory();
    loggerState.info.mockClear();
    loggerState.warn.mockClear();
    loggerState.debug.mockClear();
    loggerState.error.mockClear();
    resolverState.getDefinition.mockReset();
    resolverState.execute.mockReset();
    resolverState.execute.mockResolvedValue({ success: true, result: 'ok' });
    mcpClientState.callTool.mockReset();
  });

  it.each([
    {
      caseId: 'without-source',
      name: 'reasonCode 与 ledgerOrigin=subagent 到达 orchestrator 请求与审批日志',
      boundary: { skillName: 'deploy-helper', allowedTools: ['Read'] },
      boundaryKeys: ['skillName', 'allowedTools'],
    },
    {
      caseId: 'with-source',
      name: 'skillBoundary.source=user 到达 orchestrator 请求与审批日志',
      boundary: { skillName: 'deploy-helper', allowedTools: ['Read'], source: 'user' as const },
      boundaryKeys: ['skillName', 'allowedTools', 'source'],
    },
  ])('$name [$caseId]', async ({ caseId, boundary, boundaryKeys }) => {
    const sessionId = `s-sub-origin-chain-${caseId}`;
    const toolCallId = `call-sub-${caseId}`;
    resolverState.getDefinition.mockReturnValue({
      name: 'Bash',
      description: 'bash test tool',
      inputSchema: { type: 'object', properties: {}, required: [] },
      requiresPermission: true,
      permissionLevel: 'execute' as const,
      readOnly: false,
    });

    const events: PermissionEvent[] = [];
    const insert = vi.fn();
    const island = new OrchestratorPermissionIsland({
      getSettings: () => ({
        permissions: {
          autoApprove: { read: false, write: false, execute: false, network: false },
          blockedCommands: [],
          devModeAutoApprove: false,
        },
      } as never),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event) => events.push(event as PermissionEvent),
      injectedPendingApprovalRepo: { insert, resolve: vi.fn(() => 1) } as unknown as PendingApprovalRepository,
    });

    // orchestrator 边界：父会话 legacy ctx 的 requestPermission 就是真 island 的公开入口。
    const orchestratorRequests: PermissionRequestData[] = [];
    const legacyCtx = {
      workingDirectory: '/tmp/workbench',
      requestPermission: async (request: PermissionRequestData) => {
        orchestratorRequests.push(request);
        const result = await island.requestPermission(request as unknown as Omit<PermissionRequest, 'id' | 'timestamp'>);
        return result.approved;
      },
    } as unknown as LegacyToolContext;

    // 生产链路第 2 跳：真 mapper（createProtocolSubagentExecutionContext）
    const subagentContext = createProtocolSubagentExecutionContext(
      makeProtocolCtx(sessionId, toolCallId),
      // 生产链路第 3 跳：真 adapter（buildCanUseToolFromLegacy）
      buildCanUseToolFromLegacy(legacyCtx, 'Bash'),
    );

    // 生产链路第 1 跳：真 ToolExecutor（subagentToolRuntime 构造，ledgerOrigin:'subagent'）
    getPermissionModeManager().setSessionMode(sessionId, 'acceptEdits', false);
    const { executor } = createSubagentToolRuntime({
      context: subagentContext,
      sessionId,
      effectiveMode: 'acceptEdits',
      identity: { agentId: 'agent-1', runId: `run-sub-${caseId}`, parentToolUseId: toolCallId },
      allowedToolNames: new Set(['Bash']),
      checkToolExecution: () => true,
    });

    const execPromise = executor.execute(
      'Bash',
      { command: 'echo approval-origin-probe' },
      {
        sessionId,
        currentToolCallId: toolCallId,
        // 边界外工具（GAP-001）：仅在执行边界提供 source 时记录它。
        skillToolBoundary: boundary,
      },
    );

    let event: PermissionEvent | undefined;
    for (let i = 0; i < 50 && !event; i += 1) {
      event = events.find((e) => e.type === 'permission_request');
      if (!event) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!event) throw new Error('no permission_request event from the subagent chain');
    expect(island.handlePermissionResponse(event.data.id, 'deny')).toBe('delivered');
    await execPromise;

    // ② orchestrator 请求：ledgerOrigin:'subagent'、skillBoundary、reasonCode 非空
    expect(orchestratorRequests.length).toBe(1);
    const orchestratorRequest = orchestratorRequests[0];
    expect(orchestratorRequest.origin).toEqual({
      ledgerOrigin: 'subagent',
      skillBoundary: boundary,
    });
    expect(Object.keys(orchestratorRequest.origin?.skillBoundary ?? {})).toEqual(boundaryKeys);
    expect(orchestratorRequest.reasonCode).toBe(PermissionRequestReason.ShellHighRisk);
    expect(orchestratorRequest.decisionTrace?.steps.map((s) => `${s.layer}:${s.rule}`))
      .toContain('permission_classifier:skill.allowed-tools-boundary');

    // ② 审批日志：同一份溯源进「Approval request raised」
    const log = approvalRaisedLog();
    expect(log.ledgerOrigin).toBe('subagent');
    expect(log.skillBoundary).toStrictEqual(boundary);
    expect(log.reasonCode).toBe(PermissionRequestReason.ShellHighRisk);
    expect(log.commandSummary).toContain('echo approval-origin-probe');
    expect((log.decisionRuleIds as string[]).length).toBeGreaterThan(0);

    // ④ 渲染端事件不带 origin；交互镜像台账载荷同样不带
    expect('origin' in event.data).toBe(false);
    expect(insert).toHaveBeenCalledOnce();
    const mirrorPayload = (insert.mock.calls[0] as unknown as [{ payload: Record<string, unknown> }])[0].payload;
    expect('origin' in mirrorPayload).toBe(false);
  });
});
