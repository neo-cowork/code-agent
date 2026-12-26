// @vitest-environment jsdom
// ============================================================================
// N-WF-STALL-SPAWN-AGENT-RW1201：第二个窗口里，等审批的子代理行不被报「暂无进展」
// ----------------------------------------------------------------------------
// 整条链都是真的：host 的 AgentRunController 发出子代理的审批请求（发起窗口的响应流开着）→
// 真实的 SSE 广播写进「第二窗口」的连接 → 解析出那一帧 → 按 httpTransport 的方式按通道分发给
// 真实的 usePermissionQueueEffects（落进真实的 appStore）→ useSessionAgentRows +
// useAgentRowStallLevels 在假时钟下推进。
// 请求形状取自 2026-12-01 真跑里第二窗口收到的帧（agentId/runId/parentToolUseId/decisionTrace…）。
// ============================================================================
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';

const runtime = vi.hoisted(() => ({ snapshot: null as unknown }));
// 第二窗口的 ipcService.on 订阅表：按通道名分发，等同 httpTransport 对 /api/events 帧的处理
const ipcListeners = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (channel: string, callback: (payload: unknown) => void) => {
      const set = ipcListeners.get(channel) ?? new Set();
      set.add(callback);
      ipcListeners.set(channel, set);
      return () => { set.delete(callback); };
    },
    invoke: async () => undefined,
    isAvailable: () => false,
  },
}));

vi.mock('../../../src/renderer/components/features/expert/SessionMemberBar', () => ({
  useSessionMembers: () => [],
}));
vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({
  useAgentTreeSnapshot: () => ({ snapshot: runtime.snapshot, refresh: async () => {} }),
}));
vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: never[] }) => unknown) => selector({ tasks: [] }),
}));

import { AgentRunController } from '../../../src/web/routes/agentRunController';
import { __resetSSEReplayBufferForTests, registerSSEClient, sseClients } from '../../../src/web/helpers/sse';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import {
  listForegroundPermissionRequests,
  registerForegroundPermissionIsland,
  unregisterForegroundPermissionIsland,
} from '../../../src/web/foregroundPermissionRegistry';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { usePermissionQueueEffects } from '../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';
import { useAgentRowStallLevels } from '../../../src/renderer/hooks/useAgentRowStallLevels';
import { useSessionAgentRows } from '../../../src/renderer/hooks/useSessionAgentRows';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const SESSION_ID = 'session-1';
const AGENT_ID = 'agent_coder_bb642f63-c558-41c7-b5da-ded53b1eb92e';
const RUN_ID = 'run-56cfd376-a398-4dcc-99b6-fea948fdfc99';
const T0 = 1_796_131_980_000;

const childWriteApproval = {
  sessionId: SESSION_ID,
  agentId: AGENT_ID,
  runId: RUN_ID,
  parentToolUseId: 'call_e251e679e2f345e48ef17e19',
  forceConfirm: true,
  type: 'file_write',
  tool: 'Write',
  details: { path: '~/Documents/周报.md', contentLength: 1214, targetKind: 'regular', grantEligible: false },
  reason: 'protocol tool Write',
  reasonCode: 'file_write_outside_workspace',
  decisionTrace: {
    toolName: 'Write',
    finalOutcome: 'ask',
    steps: [{ layer: 'policy_enforcer', rule: 'tools.always_confirm', result: 'ask', durationMs: 1, timestamp: T0 + 3 }],
    totalDurationMs: 3,
  },
  ledgerRecordedByChild: true,
  turnOrigin: [{ senderKind: 'user', sessionId: SESSION_ID, runId: RUN_ID, turnId: 'turn-1' }],
  id: 'perm-1ccb2b10-dfb9-4237-be74-e328ad3511df',
  timestamp: T0 + 7,
};

function frameResponse(): { res: Response; frames: string[] } {
  const frames: string[] = [];
  return {
    frames,
    res: {
      writableEnded: false,
      destroyed: false,
      write: (chunk: string) => { frames.push(chunk); return true; },
      end: () => undefined,
    } as unknown as Response,
  };
}

type SecondWindowFrame = { channel: string; args: unknown };

/** 第二窗口真收到的 SSE 帧：取 `data:` 行解析出 {channel, args}（httpTransport 按 channel 分发的就是它）。 */
function secondWindowFrames(frames: string[]): SecondWindowFrame[] {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)) as SecondWindowFrame);
}

/** 与 httpTransport.dispatchSSEPayload 同口径：按通道名交给已订阅的监听器。 */
function deliverToSecondWindow(frame: SecondWindowFrame): void {
  act(() => { ipcListeners.get(frame.channel)?.forEach((listener) => listener(frame.args)); });
}

function agentNode(): AgentTreeNode {
  return {
    id: AGENT_ID, role: '编程员', status: 'running', statusLabel: '正在处理',
    children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [],
    sources: ['spawnGuard'], createdAt: T0, updatedAt: T0,
  };
}

function useRowLevel() {
  // 第二窗口里真实的审批队列接线（订阅同步通道、落进 appStore）
  const app = useAppStore();
  usePermissionQueueEffects({
    currentSessionId: SESSION_ID,
    pendingPermissionRequest: app.pendingPermissionRequest,
    pendingPermissionSessionId: app.pendingPermissionSessionId,
    enqueuePermissionRequest: app.enqueuePermissionRequest,
    setPendingPermissionRequest: app.setPendingPermissionRequest,
    shiftQueuedPermissionRequest: app.shiftQueuedPermissionRequest,
    lastEventAtRef: { current: 0 },
  } as never);
  const { rows } = useSessionAgentRows(SESSION_ID);
  const levels = useAgentRowStallLevels(rows);
  const row = rows.find((candidate) => candidate.key === AGENT_ID);
  return { hold: row?.hold, level: levels.get(AGENT_ID) };
}

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('第二个窗口的子代理行：等审批不被报「暂无进展」', () => {
  let secondWindow: ReturnType<typeof frameResponse>;
  let controller: AgentRunController;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(T0);
    const nodes = [agentNode()];
    runtime.snapshot = {
      generatedAt: T0, roots: nodes, nodes,
      summary: { total: 1, running: 1, completed: 0, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
    } satisfies AgentTreeSnapshot;
    ipcListeners.clear();
    useSessionStore.setState({ currentSessionId: SESSION_ID });
    useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {}, activeAgentId: null });
    secondWindow = frameResponse();
    registerSSEClient(secondWindow.res, true);
    controller = new AgentRunController({
      res: frameResponse().res, // 发起窗口的响应流（开着）
      runId: RUN_ID,
      sessionId: SESSION_ID,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      tryGetSessionManager: async () => null,
      mirrorToBroadcast: false,
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  it('第二窗口收到子代理的审批请求：静默 2 分钟 / 10 分钟都不出「暂无进展」，行保持 hold=approval', async () => {
    const { result } = renderHook(useRowLevel);

    controller.emitAgentEvent({ type: 'permission_request', data: childWriteApproval } as never);
    controller.flush();
    const frames = secondWindowFrames(secondWindow.frames);
    expect(frames.map((frame) => frame.channel)).toEqual(['agent:permission-sync', 'agent:event']);
    for (const frame of frames) deliverToSecondWindow(frame);

    expect(result.current.hold).toBe('approval');
    await tick(125_000);
    expect(result.current).toEqual({ hold: 'approval', level: 'none' });
    await tick(480_000);
    expect(result.current).toEqual({ hold: 'approval', level: 'none' });
  });

  it('对照：第二窗口什么都没收到（修复前的样子）→ 同一行 2 分钟后被报 quiet', async () => {
    const { result } = renderHook(useRowLevel);
    expect(secondWindowFrames(secondWindow.frames)).toEqual([]);
    await tick(125_000);
    expect(result.current).toEqual({ hold: undefined, level: 'quiet' });
  });

  it('发起窗口答了审批：第二窗口收到不带 decision 的 resolved，行放行并重开完整软阈值窗口', async () => {
    // 请求由真实权限岛发出（发起窗口的流开着），答复走真实 web handler（和点「允许」同一条链）
    const settings = { permissions: { autoApprove: { read: true, write: false, execute: false, network: false }, devModeAutoApprove: false } };
    const island = new OrchestratorPermissionIsland({
      getSettings: (() => settings) as never,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event) => controller.emitAgentEvent(event as never),
    });
    registerForegroundPermissionIsland(SESSION_ID, island);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    installPermissionResponseHandler({
      handlers,
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => SESSION_ID,
      listPendingPermissionRequests: listForegroundPermissionRequests,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    try {
      const { result } = renderHook(useRowLevel);
      const approval = island.requestPermission({
        type: 'file_write', tool: 'Write', sessionId: SESSION_ID, agentId: AGENT_ID, runId: RUN_ID, reason: 'gate', details: {},
      } as never);
      controller.flush();
      for (const frame of secondWindowFrames(secondWindow.frames)) deliverToSecondWindow(frame);
      await tick(125_000);
      expect(result.current).toEqual({ hold: 'approval', level: 'none' });

      const before = secondWindow.frames.length;
      const requestId = island.listPendingRequests()[0]!.id;
      await expect(handlers.get(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE)!(null, requestId, 'allow', SESSION_ID))
        .resolves.toMatchObject({ success: true });
      await expect(approval).resolves.toMatchObject({ approved: true });
      const resolved = secondWindowFrames(secondWindow.frames.slice(before));
      expect(resolved).toHaveLength(2);
      expect(resolved[0].channel).toBe('agent:permission-sync');
      // 紧跟一帧会话列表刷新：行上的「等你确认」由宿主重算。
      expect(resolved[1].channel).toBe('session:list-updated');
      const request = (resolved[0].args as { request: Record<string, unknown> }).request;
      expect(request).toMatchObject({ id: requestId, agentId: AGENT_ID, resolved: true });
      expect(request.decision).toBeUndefined();
      deliverToSecondWindow(resolved[0]);

      expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
      expect(result.current.hold).toBeUndefined();
      expect(result.current.level).toBe('none'); // 放行后重新计时，不是立刻亮提示
      await tick(125_000);
      expect(result.current.level).toBe('quiet');
    } finally {
      island.drainPendingPermissions();
      unregisterForegroundPermissionIsland(SESSION_ID, island);
    }
  });
});
