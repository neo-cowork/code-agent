// ============================================================================
// N-WF-STALL-SPAWN-AGENT-RW1201 —— 一个窗口答了审批，别的窗口要收到「已裁决」
// ----------------------------------------------------------------------------
// 之前别的窗口（后开的、或先开的）里那张审批卡和专家行的「需要授权」会一直挂着，
// 没有任何事件告诉它们这条已经答了。判据是第二窗口的 SSE 连接真收到的帧。
// 真 TaskManager + 真权限岛 + 真 web handler，只有 configService 是 stub。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';
import { initTaskManager, type TaskManager } from '../../../src/host/task/TaskManager';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import {
  listForegroundPermissionRequests,
  registerForegroundPermissionIsland,
  unregisterForegroundPermissionIsland,
} from '../../../src/web/foregroundPermissionRegistry';
import { __resetSSEReplayBufferForTests, registerSSEClient, sseClients } from '../../../src/web/helpers/sse';

vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: async () => null,
}));

type Handler = (event: unknown, ...args: unknown[]) => unknown | Promise<unknown>;

const settings = {
  permissions: { autoApprove: { read: true, write: false, execute: false, network: false }, devModeAutoApprove: false },
  models: { default: 'openai', providers: {}, routing: {} },
};

function secondWindow(): { frames: string[] } {
  const frames: string[] = [];
  registerSSEClient({
    writableEnded: false,
    destroyed: false,
    write: (chunk: string) => { frames.push(chunk); return true; },
  } as unknown as Response, true);
  return { frames };
}

function approvalFrames(frames: string[]): Array<Record<string, unknown>> {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)) as { channel: string; args: { type?: string; data?: Record<string, unknown> } })
    .filter((frame) => frame.channel === 'agent:event' && frame.args.type === 'permission_request')
    .map((frame) => frame.args.data as Record<string, unknown>);
}

describe('审批答完后广播给其他窗口', () => {
  let handlers: Map<string, Handler>;
  let taskManager: TaskManager;

  const answer = (requestId: string, response: string, sessionId: string) =>
    handlers.get(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE)!(null, requestId, response, sessionId) as Promise<{ success: boolean }>;

  beforeEach(() => {
    handlers = new Map();
    taskManager = initTaskManager();
    taskManager.initialize({
      configService: { getSettings: () => settings, getApiKey: () => '', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as never,
      onAgentEvent: () => {},
    } as never);
    installPermissionResponseHandler({
      handlers,
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => null,
      listPendingPermissionRequests: () => [...listForegroundPermissionRequests(), ...taskManager.listPendingPermissionRequests()],
      logger: { info: vi.fn(), warn: vi.fn() },
    });
  });

  afterEach(() => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  function makeIsland() {
    return new OrchestratorPermissionIsland({
      getSettings: (() => settings) as never,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: () => {},
    });
  }

  it('前台岛的审批被答了：其他窗口收到同 id、带 agentId 的 resolved，且不带 decision', async () => {
    const sessionId = 'sess-answer-fg';
    const island = makeIsland();
    registerForegroundPermissionIsland(sessionId, island);
    const { frames } = secondWindow();
    try {
      const approval = island.requestPermission({
        type: 'file_write', tool: 'Write', sessionId, reason: 'gate', details: {}, agentId: 'agent_coder_1', runId: 'run-1',
      });
      await Promise.resolve();
      const requestId = island.listPendingRequests()[0]!.id;
      expect(approvalFrames(frames)).toHaveLength(0);

      await expect(answer(requestId, 'allow', sessionId)).resolves.toMatchObject({ success: true });
      await expect(approval).resolves.toMatchObject({ approved: true });

      const seen = approvalFrames(frames);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ id: requestId, sessionId, agentId: 'agent_coder_1', runId: 'run-1', resolved: true });
      expect('decision' in seen[0]).toBe(false);
    } finally {
      island.drainPendingPermissions();
      unregisterForegroundPermissionIsland(sessionId, island);
    }
  });

  it('TaskManager 上的审批被答了：同样广播 resolved', async () => {
    const sessionId = 'sess-answer-tm';
    const orchestrator = taskManager.getOrCreateCurrentOrchestrator(sessionId)!;
    const { frames } = secondWindow();
    const requestPermission = (orchestrator as unknown as {
      toolExecutor: { requestPermission: (request: Record<string, unknown>) => Promise<unknown> };
    }).toolExecutor.requestPermission;
    const approval = requestPermission({ type: 'file_write', tool: 'Write', sessionId, reason: 'gate' });
    await Promise.resolve();
    const [requestId] = [...(orchestrator as unknown as { permissions: { pendingPermissions: Map<string, unknown> } })
      .permissions.pendingPermissions.keys()];

    await expect(answer(requestId, 'deny', sessionId)).resolves.toMatchObject({ success: true });
    await approval;

    const seen = approvalFrames(frames);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id: requestId, resolved: true });
  });

  it('没送达（未知 requestId）：不广播任何 resolved，别的窗口的卡保留', async () => {
    const { frames } = secondWindow();
    const result = await answer('no-such-request', 'allow', 'sess-none');
    expect(result.success).toBe(false);
    expect(approvalFrames(frames)).toHaveLength(0);
  });
});
