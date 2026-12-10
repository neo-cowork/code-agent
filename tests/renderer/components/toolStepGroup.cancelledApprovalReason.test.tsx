// @vitest-environment jsdom
// ============================================================================
// 待确认步骤被机器取消后，聊天步骤的原因行说清为什么没执行
// （N-FIX-STEER-SUPERSEDED-STEP-SAYS-REJECTED）
// ----------------------------------------------------------------------------
// hermetic-protocol：真实 OrchestratorPermissionIsland + 真实 ToolExecutor（接线同
// src/web/routes/agent.ts：island.requestPermission 直接当审批处理器）+ 真实 web 前台
// 审批登记表的三个入口（/interrupt 的 supersedeForegroundInteractiveApprovals、
// /cancel 的 drainForegroundPermissionIsland、新 run 注册时整岛解除上一座岛），
// 岛发出的 permission_request 原样喂给渲染层真实的 applyPermissionQueueEvent（落进
// 真实 appStore），执行结果按 useTurnProjection 的字段映射做成步骤节点，渲染真实
// ToolStepGroup，断言原因行本身。落库形状由真实 settleSteerDuringToolExecution 产出。
// ============================================================================
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));
// 不往磁盘写诊断日志（同 messageProcessor.stopHook.test.ts 的替身）。
vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: {
    agent: vi.fn(),
    tool: vi.fn(),
    browser: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
}));

const i18nState = vi.hoisted(() => ({ lang: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh: zhTable } = await import('../../../src/renderer/i18n/zh');
  const { en: enTable } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => (i18nState.lang === 'en' ? { t: enTable, language: 'en' } : { t: zhTable, language: 'zh' }),
  };
});
vi.mock('../../../src/renderer/stores/sessionStore', () => {
  // 原因判据用 getState() 读正在看的会话；selector 形态给组件用。
  const sessionState = { currentSessionId: 'session-steer', messages: [] as [] };
  return {
    useSessionStore: Object.assign(
      (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
      { getState: () => sessionState },
    ),
  };
});
vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: [] }) => unknown) => selector({ tasks: [] }),
}));
vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({
  useAgentTreeSnapshot: () => ({ snapshot: null, refresh: vi.fn() }),
}));

import type { AgentEvent, AppSettings, Message, PermissionRequest, ToolCall, ToolResult } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract';
import type { TraceNode } from '../../../src/shared/contract/trace';
import type { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { settleSteerDuringToolExecution } from '../../../src/host/agent/runtime/staleIntentSteer';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import {
  drainForegroundPermissionIsland,
  registerForegroundPermissionIsland,
  supersedeForegroundInteractiveApprovals,
  unregisterForegroundPermissionIsland,
} from '../../../src/web/foregroundPermissionRegistry';
import { applyPermissionQueueEvent } from '../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const SESSION = 'session-steer';

const askEverySetting = (): AppSettings => ({
  permissions: {
    autoApprove: { read: false, write: false, execute: false, network: false },
    blockedCommands: [],
    devModeAutoApprove: false,
  },
} as unknown as AppSettings);

interface LedgerRow { id: string; status: string; feedback: string | null }

/** 前台交互审批的台账镜像（pending_approvals）：只记 insert / resolve，看第二张卡最后落成什么。 */
function ledgerRepo(rows: LedgerRow[]): PendingApprovalRepository {
  return {
    insert: (row: { id: string }) => { rows.push({ id: row.id, status: 'pending', feedback: null }); },
    resolve: (update: { id: string; status: string; feedback?: string | null }) => {
      const row = rows.find((candidate) => candidate.id === update.id && candidate.status === 'pending');
      if (!row) return 0;
      row.status = update.status;
      row.feedback = update.feedback ?? null;
      return 1;
    },
  } as unknown as PendingApprovalRepository;
}

/** 渲染层收 agent:event 的那条 reducer，依赖全接真实 appStore（同 usePermissionQueueEffects）。 */
function deliverToRenderer(event: AgentEvent): void {
  if (event.type !== 'permission_request') return;
  applyPermissionQueueEvent({ type: 'permission_request', data: event.data, sessionId: SESSION }, {
    clearForegroundPermissionRequestsForSession: (id) => useAppStore.getState().clearForegroundPermissionRequestsForSession(id),
    removePermissionRequestsForBackgroundRun: (identity) => useAppStore.getState().removePermissionRequestsForBackgroundRun(identity),
    debug: () => undefined,
    enqueuePermissionRequest: (...args) => useAppStore.getState().enqueuePermissionRequest(...args),
    getCurrentSessionId: () => SESSION,
    hasPermissionRequest: (requestId) => {
      const state = useAppStore.getState();
      return state.pendingPermissionRequest?.id === requestId
        || Object.values(state.queuedPermissionRequests).some((queue) => queue.some((request) => request.id === requestId));
    },
    getPendingPermissionRequest: () => useAppStore.getState().pendingPermissionRequest,
    markSessionUnread: () => undefined,
    now: Date.now,
    setLastEventAt: () => undefined,
    setPendingPermissionRequest: (...args) => useAppStore.getState().setPendingPermissionRequest(...args),
    recordPermissionDecision: (...args) => useAppStore.getState().recordPermissionDecision(...args),
    dismissPermissionRequest: (requestId) => useAppStore.getState().dismissPermissionRequest(requestId),
  });
}

interface PendingDelete {
  island: OrchestratorPermissionIsland;
  events: AgentEvent[];
  ledger: LedgerRow[];
  toolCallId: string;
  target: string;
  result: Promise<ToolResult>;
  request: PermissionRequest;
}

let workspace: string;

/** 和 web 前台 run 同一接线：岛登记进前台登记表，执行器的审批处理器就是 island.requestPermission。 */
async function startPendingDelete(toolCallId: string, island?: OrchestratorPermissionIsland, events: AgentEvent[] = [], ledger: LedgerRow[] = []): Promise<PendingDelete> {
  const target = path.join(workspace, `${toolCallId}.txt`);
  fs.writeFileSync(target, 'old draft');
  const ownIsland = island ?? new OrchestratorPermissionIsland({
    getSettings: askEverySetting,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: (event) => { events.push(event); deliverToRenderer(event); },
    injectedPendingApprovalRepo: ledgerRepo(ledger),
  });
  registerForegroundPermissionIsland(SESSION, ownIsland);
  const executor = new ToolExecutor({ workingDirectory: workspace, requestPermission: ownIsland.requestPermission.bind(ownIsland) });
  executor.setAuditEnabled(false);
  const result = executor.execute('Bash', { command: `rm ${path.basename(target)}`, description: `Delete ${path.basename(target)}` }, {
    sessionId: SESSION,
    currentToolCallId: toolCallId,
  }) as Promise<ToolResult>;
  await vi.waitFor(() => expect(ownIsland.listPendingRequests().some((request) => request.parentToolUseId === toolCallId)).toBe(true));
  const request = ownIsland.listPendingRequests().find((candidate) => candidate.parentToolUseId === toolCallId)!;
  return { island: ownIsland, events, ledger, toolCallId, target, result, request };
}

/** useTurnProjection 的 pushToolCallNode 同一套字段映射。 */
function toolNode(toolCallId: string, result: ToolResult, args: ToolCall['arguments']): TraceNode {
  return {
    id: `assistant-1-tc-${toolCallId}`,
    messageId: 'assistant-1',
    type: 'tool_call',
    content: '',
    timestamp: 1,
    toolCall: {
      id: toolCallId,
      name: 'Bash',
      args,
      result: result.output || result.error,
      success: result.success,
      duration: result.duration,
      metadata: result.metadata,
    },
  };
}

/** 渲染真实 ToolStepGroup，取这一步的组头和原因行（组头 data-testid 的兄弟节点），并展开取 ToolDetails 详情面板自身节点。 */
function renderStep(
  toolCallId: string,
  result: ToolResult,
  lang: 'zh' | 'en',
  args = { command: `rm ${toolCallId}.txt`, description: `Delete ${toolCallId}.txt` },
) {
  i18nState.lang = lang;
  const { container, getByTestId, unmount } = render(
    <ToolStepGroup nodes={[toolNode(toolCallId, result, args)]} sessionId={SESSION} />,
  );
  const head = getByTestId('tool-group-head-label');
  const step = {
    head: head.textContent ?? '',
    reason: head.nextElementSibling?.textContent ?? '',
    text: container.textContent ?? '',
  };
  if (head.closest('[aria-expanded]')?.getAttribute('aria-expanded') === 'false') fireEvent.click(head);
  const row = getByTestId('tool-call-row-Bash');
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  const panel = row.parentElement?.lastElementChild;
  const copyBtn = getByTestId('tool-error-copy');
  expect(panel).not.toBe(row);
  expect(panel?.contains(copyBtn)).toBe(true);
  const details = {
    text: panel!.textContent ?? '',
    copy: Boolean(panel!.querySelector('[data-testid="tool-error-copy"]')),
    retry: Boolean(panel!.querySelector('[data-testid="tool-error-retry"]')),
  };
  unmount();
  return { ...step, details };
}

async function persistSteeredResults(toolCalls: ToolCall[], toolResults: ToolResult[]) {
  const persisted: Message[] = [];
  await settleSteerDuringToolExecution({
    ctx: { onEvent: () => undefined } as unknown as RuntimeContext,
    contextAssembly: {
      generateId: () => 'tool-message-1',
      addAndPersistMessage: async (message) => { persisted.push(message); },
      pushPersistentSystemContext: () => undefined,
    },
    toolResults,
    toolCalls,
    applyDeferredSkillActivations: () => undefined,
  });
  return persisted[0]?.toolResults ?? [];
}

beforeAll(() => {
  getProtocolRegistry();
});

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'steer-cancelled-step-'));
  resetPolicyEngine();
  resetPermissionModeManager();
  getToolCache().clear();
  useAppStore.setState({ resolvedPermissionRequests: {}, queuedPermissionRequests: {}, pendingPermissionRequest: null, pendingPermissionSessionId: null });
});

afterEach(() => {
  cleanup();
  i18nState.lang = 'zh';
  drainForegroundPermissionIsland(SESSION);
  fs.rmSync(workspace, { recursive: true, force: true });
});

afterAll(() => {
  resetPolicyEngine();
  resetPermissionModeManager();
});

describe('改向作废第二张删除卡（/interrupt → supersedeForegroundInteractiveApprovals）', () => {
  it('直播与落库两条路：步骤仍是未执行，原因行说已被你的新消息取代，不说审批被拒绝', async () => {
    const pending = await startPendingDelete('call-delete-2');
    expect(pending.request).toMatchObject({ tool: 'Bash', sessionId: SESSION, parentToolUseId: 'call-delete-2' });

    supersedeForegroundInteractiveApprovals(SESSION);
    const live = await pending.result;

    // 岛发出的 SSE 帧与台账：第二张卡 resolved+superseded，镜像行 rejected/superseded。
    expect(pending.events).toContainEqual(expect.objectContaining({
      type: 'permission_request',
      data: expect.objectContaining({ id: pending.request.id, parentToolUseId: 'call-delete-2', resolved: true, decision: 'superseded' }),
    }));
    expect(pending.ledger).toEqual([{ id: pending.request.id, status: 'rejected', feedback: 'superseded' }]);
    // 直播 tool_call_end 的结果：机器取消、没派发，且不带 staleIntent。
    expect(live.success).toBe(false);
    expect(live.metadata).toMatchObject({
      executionStarted: false,
      denialSource: 'cancelled',
      hostReason: expect.objectContaining({ code: HostReasonCode.PermissionDeniedCancelled }),
    });
    expect(live.metadata?.staleIntent).toBeUndefined();
    expect(fs.existsSync(pending.target)).toBe(true);
    expect(useAppStore.getState().resolvedPermissionRequests[SESSION]).toEqual([
      expect.objectContaining({ parentToolUseId: 'call-delete-2', decision: 'superseded' }),
    ]);

    const zhLive = renderStep('call-delete-2', live, 'zh');
    expect(zhLive.head).toContain('未执行');
    expect(zhLive.reason).toBe('已被你的新消息取代');
    expect(zhLive.text).not.toContain('审批被拒绝');
    const enLive = renderStep('call-delete-2', live, 'en');
    expect(enLive.head).toContain(en.deliveryExperience.blocked);
    expect(enLive.reason).toBe('Superseded by your new message');
    expect(enLive.text).not.toContain('The approval was denied');

    // 展开这一步的详情卡：带调用 id（tool_call_end 的 toolCallId）也认得直播取代，不补「可以重试一次」。
    for (const [{ details }, table] of [[zhLive, zh], [enLive, en]] as const) {
      const cardText = details.text;
      expect(cardText).toContain(table.toolStepHumanize.notRunPrefix);
      expect(cardText).toContain(table.decisionCard.permission.settledSuperseded);
      expect(cardText).not.toContain(table.toolStepHumanize.cancelledWhileAwaitingApproval);
      expect(cardText).not.toContain(table.rendererHumanPipe.toolDetails.genericErrorDetail);
      expect(cardText).not.toContain(table.outcomeWords['failed-approval-denied'].timeline.reason);
      expect(details.copy).toBe(true);
      expect(details.retry).toBe(false);
    }

    // 落库：同一轮里改向被检测到，staleIntentSteer 把这批结果加 staleIntent 再写进对话记录。
    const call: ToolCall = { id: 'call-delete-2', name: 'Bash', arguments: { command: 'rm call-delete-2.txt' } };
    const [stored] = await persistSteeredResults([call], [{ ...live, toolCallId: call.id }]);
    expect(stored?.metadata).toMatchObject({ staleIntent: true, denialSource: 'cancelled', executionStarted: false });

    // 刷新页面后已决存证没了，只剩落库结果。
    useAppStore.setState({ resolvedPermissionRequests: {} });
    const zhStored = renderStep('call-delete-2', stored!, 'zh');
    expect(zhStored.head).toContain('未执行');
    expect(zhStored.reason).toBe('已被你的新消息取代');
    expect(zhStored.text).not.toContain('审批被拒绝');
    const enStored = renderStep('call-delete-2', stored!, 'en');
    expect(enStored.reason).toBe('Superseded by your new message');
    expect(enStored.text).not.toContain('The approval was denied');
    for (const [{ details }, table] of [[zhStored, zh], [enStored, en]] as const) {
      expect(details.text).toContain(table.toolStepHumanize.notRunPrefix);
      expect(details.text).toContain(table.decisionCard.permission.settledSuperseded);
      expect(details.text).not.toContain(table.toolStepHumanize.cancelledWhileAwaitingApproval);
      expect(details.copy).toBe(true);
      expect(details.retry).toBe(false);
    }
  });

  it('keeps retry for a command that ran and failed in a steered batch', async () => {
    const id = 'call-executed-failure';
    const args = { command: 'cat missing-weekly-report.txt', description: 'Read the weekly report' };
    const executor = new ToolExecutor({ workingDirectory: workspace, requestPermission: async () => true });
    executor.setAuditEnabled(false);
    const live = await executor.execute('Bash', args, { sessionId: SESSION, currentToolCallId: id });
    expect(live).toMatchObject({ success: false, metadata: { executionStarted: true } });

    const [stored] = await persistSteeredResults(
      [{ id, name: 'Bash', arguments: args }],
      [{ ...live, toolCallId: id }],
    );
    expect(stored).toMatchObject({ success: false, metadata: { executionStarted: true, staleIntent: true } });
    expect(renderStep(id, stored!, 'en', args).details.retry).toBe(true);
  });

  it('keeps retry for the denied step when a later step in the same steered batch is superseded', async () => {
    const denied = await startPendingDelete('call-batch-denied');
    expect(denied.island.handlePermissionResponse(denied.request.id, 'deny')).toBe('delivered');
    useAppStore.getState().recordPermissionDecision(denied.request, 'deny', SESSION);
    const deniedResult = await denied.result;

    const superseded = await startPendingDelete('call-batch-superseded', denied.island, denied.events, denied.ledger);
    supersedeForegroundInteractiveApprovals(SESSION);
    const supersededResult = await superseded.result;
    expect(useAppStore.getState().resolvedPermissionRequests[SESSION]).toEqual([
      expect.objectContaining({ parentToolUseId: denied.toolCallId, decision: 'deny' }),
      expect.objectContaining({ parentToolUseId: superseded.toolCallId, decision: 'superseded' }),
    ]);

    const calls = [denied, superseded].map(({ toolCallId, target }) => ({
      id: toolCallId,
      name: 'Bash',
      arguments: { command: `rm ${path.basename(target)}` },
    }));
    const [storedDenial, storedSupersession] = await persistSteeredResults(calls, [
      { ...deniedResult, toolCallId: denied.toolCallId },
      { ...supersededResult, toolCallId: superseded.toolCallId },
    ]);
    expect(storedDenial).toMatchObject({
      success: false,
      metadata: { staleIntent: true, denialSource: 'user', executionStarted: false },
    });
    expect(storedSupersession).toMatchObject({
      success: false,
      metadata: { staleIntent: true, denialSource: 'cancelled', executionStarted: false },
    });
    for (const { target } of [denied, superseded]) {
      expect(fs.readFileSync(target, 'utf8')).toBe('old draft');
    }

    useAppStore.setState({ resolvedPermissionRequests: {} });
    for (const [lang, table] of [['zh', zh], ['en', en]] as const) {
      const deniedDetails = renderStep(denied.toolCallId, storedDenial!, lang).details;
      expect(deniedDetails.text).toContain(table.outcomeWords['failed-approval-denied'].timeline.reason);
      expect(deniedDetails.text).not.toContain(table.decisionCard.permission.settledSuperseded);
      expect(deniedDetails.retry).toBe(true);

      const supersededDetails = renderStep(superseded.toolCallId, storedSupersession!, lang).details;
      expect(supersededDetails.text).toContain(table.toolStepHumanize.notRunPrefix);
      expect(supersededDetails.text).toContain(table.decisionCard.permission.settledSuperseded);
      expect(supersededDetails.text).not.toContain(table.toolStepHumanize.cancelledWhileAwaitingApproval);
      expect(supersededDetails.retry).toBe(false);
    }
  });
});

describe('整岛解除（drainPendingPermissions）：Stop 与新 run 注册时的新消息收口', () => {
  it('Stop（/cancel → drainForegroundPermissionIsland）：原因行说这一步取消了，不说拒绝、不说整次运行取消', async () => {
    const pending = await startPendingDelete('call-stop');
    drainForegroundPermissionIsland(SESSION);
    const live = await pending.result;

    // drain 的终态帧不带 decision：渲染层只收卡，不进已决存证。
    expect(pending.events).toContainEqual(expect.objectContaining({
      type: 'permission_request',
      data: expect.objectContaining({ id: pending.request.id, resolved: true }),
    }));
    expect(pending.events.some((event) => event.type === 'permission_request' && event.data.decision !== undefined)).toBe(false);
    expect(pending.ledger).toEqual([{ id: pending.request.id, status: 'rejected', feedback: 'run cancelled' }]);
    expect(useAppStore.getState().resolvedPermissionRequests[SESSION]).toBeUndefined();
    expect(live.metadata).toMatchObject({ executionStarted: false, denialSource: 'cancelled' });
    expect(fs.existsSync(pending.target)).toBe(true);

    const zhStep = renderStep('call-stop', live, 'zh');
    expect(zhStep.head).toContain('未执行');
    expect(zhStep.reason).toBe(zh.toolStepHumanize.cancelledWhileAwaitingApproval);
    expect(zhStep.text).not.toContain('审批被拒绝');
    expect(zhStep.text).not.toContain('本次运行已取消');
    const enStep = renderStep('call-stop', live, 'en');
    expect(enStep.reason).toBe(en.toolStepHumanize.cancelledWhileAwaitingApproval);
    expect(enStep.text).not.toContain('The approval was denied');
    expect(enStep.text).not.toContain('This run was cancelled');
    expect(enStep.details.text).toContain(en.toolStepHumanize.cancelledWhileAwaitingApproval);
    expect(enStep.details.retry).toBe(true);
  });

  it('同会话新 run 注册新岛（registerForegroundPermissionIsland）整岛解除上一座岛：同样说这一步取消了', async () => {
    const pending = await startPendingDelete('call-next-run');
    const nextIsland = new OrchestratorPermissionIsland({
      getSettings: askEverySetting,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: deliverToRenderer,
    });
    registerForegroundPermissionIsland(SESSION, nextIsland);
    const live = await pending.result;
    unregisterForegroundPermissionIsland(SESSION, nextIsland);

    expect(live.metadata).toMatchObject({ executionStarted: false, denialSource: 'cancelled' });
    expect(pending.ledger).toEqual([{ id: pending.request.id, status: 'rejected', feedback: 'run cancelled' }]);
    expect(renderStep('call-next-run', live, 'zh').reason).toBe('这一步在等你确认时已取消');
    expect(renderStep('call-next-run', live, 'en').reason).toBe('This step was cancelled while it waited for your approval');
  });
});

describe('单条解除（cancelPendingRequest）与真人拒绝', () => {
  it('cancelPendingRequest 解除的这一条：原因行说这一步取消了（生产里只有 MCP 应用界面放弃等待会叫它，见证据档）', async () => {
    const pending = await startPendingDelete('call-withdrawn');
    expect(pending.island.cancelPendingRequest(pending.request.id)).toBe(true);
    const live = await pending.result;

    expect(pending.events.some((event) => event.type === 'permission_request' && event.data.decision !== undefined)).toBe(false);
    expect(live.metadata).toMatchObject({ executionStarted: false, denialSource: 'cancelled' });
    const zhStep = renderStep('call-withdrawn', live, 'zh');
    expect(zhStep.reason).toBe('这一步在等你确认时已取消');
    expect(zhStep.text).not.toContain('审批被拒绝');
    expect(renderStep('call-withdrawn', live, 'en').reason).toBe('This step was cancelled while it waited for your approval');
  });

  it('真人在卡上点拒绝：原因行仍说审批被拒绝和下一步，取代/取消文案不出现', async () => {
    const pending = await startPendingDelete('call-user-denied');
    // PermissionCard 的点击路径：先把应答送到岛上，送达后由本机记已决存证（岛不回发终态帧）。
    const card = useAppStore.getState().pendingPermissionRequest;
    expect(card?.id).toBe(pending.request.id);
    expect(pending.island.handlePermissionResponse(pending.request.id, 'deny')).toBe('delivered');
    useAppStore.getState().recordPermissionDecision(card!, 'deny', SESSION);
    const live = await pending.result;

    expect(useAppStore.getState().resolvedPermissionRequests[SESSION]).toEqual([
      expect.objectContaining({ parentToolUseId: 'call-user-denied', decision: 'deny' }),
    ]);
    expect(live.metadata).toMatchObject({ denialSource: 'user', hostReason: expect.objectContaining({ code: HostReasonCode.PermissionDeniedByUser }) });
    const zhStep = renderStep('call-user-denied', live, 'zh');
    expect(zhStep.reason).toBe(`${zh.outcomeWords['failed-approval-denied'].timeline.reason}。${zh.decisionCard.permission.deniedNextStep}`);
    expect(zhStep.text).not.toContain('已被你的新消息取代');
    expect(zhStep.text).not.toContain(zh.toolStepHumanize.cancelledWhileAwaitingApproval);
    const enStep = renderStep('call-user-denied', live, 'en');
    expect(enStep.reason).toBe(`The approval was denied. ${en.decisionCard.permission.deniedNextStep}`);
    expect(enStep.details.text).toContain(en.outcomeWords['failed-approval-denied'].timeline.reason);
    expect(enStep.details.retry).toBe(true);
    expect(fs.existsSync(pending.target)).toBe(true);
  });
});
