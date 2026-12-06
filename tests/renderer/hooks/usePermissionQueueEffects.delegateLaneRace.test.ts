// N-FIX-E2E-NIGHTLY-F06-20261129
// 夜跑 2026-11-29 F06 第 2 次尝试：delegate_task 的后台 lane 首个审批 permission_request 到达后约 16ms，
// 前台 per-send 流关闭，httpTransport 合成 stream_end → clearForegroundPermissionRequestsForSession。
// 这时 useBackgroundTaskStore 可能还没刷到该任务（台账刷新 200ms 防抖），lane 卡被当前台卡清掉，
// 宿主却仍在等用户（db pendingApprovals 行 status=pending）。
// 走生产接线：applyPermissionQueueEvent + 真实 useAppStore / useBackgroundTaskStore，请求形状取自
// ~/work/e2e-nightly/runs/2026-11-29/F06-a2.sse（turnOrigin 只有 session-work-* 的 runId，无顶层 runId/agentId）。
import { beforeEach, describe, expect, it } from 'vitest';
import type { PermissionRequest } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import {
  applyPermissionQueueEvent,
  reconcilePermissionQueue,
} from '../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';

type PermissionQueueEventDeps = Parameters<typeof applyPermissionQueueEvent>[1];

const SESSION = 'session_1795961017590_3448f797';
const TASK_ID = 'session-work-1795961029961-gvqm07';

/** a2 抓包里的 lane 审批请求（宿主对后台 lane 请求带 backgroundLane 标记）。 */
function laneRequest(): PermissionRequest {
  return {
    id: 'perm-1c547691-07d3-4efe-8ef6-6e2f74dbe17a',
    type: 'command',
    tool: 'Bash',
    details: { command: 'curl -sSL https://example.org -o example-org.html && ls -l example-org.html' },
    sessionId: SESSION,
    parentToolUseId: 'call_3e10934058c14a3abe2307af',
    backgroundLane: true,
    turnOrigin: [{ senderKind: 'user', sessionId: SESSION, runId: TASK_ID, turnId: '3888b977-dae2-417d-8ab5-0465697bd34b' }],
    timestamp: 1795961032363,
  } as PermissionRequest;
}

function foregroundRequest(): PermissionRequest {
  return {
    ...laneRequest(),
    id: 'perm-foreground',
    backgroundLane: undefined,
    turnOrigin: [{ senderKind: 'user', sessionId: SESSION, runId: 'run-855e175e-e3c8-47a0-a39d-31c4fe42010a', turnId: 't1' }],
  };
}

function task(status: Task['status']): Task {
  return { id: TASK_ID, status, source: 'delegate', title: 't', createdAt: 1, updatedAt: 1, events: [], outputRefs: [] } as unknown as Task;
}

// 与 usePermissionQueueEffects.ts 里 ipcService.on('agent:event') 的 deps 组装同形。
function productionDeps(): PermissionQueueEventDeps {
  return {
    clearForegroundPermissionRequestsForSession: (sessionId) =>
      useAppStore.getState().clearForegroundPermissionRequestsForSession(sessionId),
    removePermissionRequestsForBackgroundRun: (identity) =>
      useAppStore.getState().removePermissionRequestsForBackgroundRun(identity),
    debug: () => {},
    enqueuePermissionRequest: (sessionId, request, options) =>
      useAppStore.getState().enqueuePermissionRequest(sessionId, request, options),
    getCurrentSessionId: () => SESSION,
    hasPermissionRequest: (requestId) => {
      const state = useAppStore.getState();
      if (state.pendingPermissionRequest?.id === requestId) return true;
      return Object.values(state.queuedPermissionRequests)
        .some((queue) => queue.some((request) => request.id === requestId));
    },
    getPendingPermissionRequest: () => useAppStore.getState().pendingPermissionRequest,
    markSessionUnread: () => {},
    now: () => 500,
    setLastEventAt: () => {},
    setPendingPermissionRequest: (request, sessionId) =>
      useAppStore.getState().setPendingPermissionRequest(request, sessionId),
    recordPermissionDecision: useAppStore.getState().recordPermissionDecision,
    dismissPermissionRequest: useAppStore.getState().dismissPermissionRequest,
  };
}

describe('delegate_task lane approval vs foreground stream_end (F06 a2 order)', () => {
  beforeEach(() => {
    useAppStore.setState({
      pendingPermissionRequest: null,
      pendingPermissionSessionId: null,
      queuedPermissionRequests: {},
      resolvedPermissionRequests: {},
    });
    useBackgroundTaskStore.setState({ tasks: [] });
  });

  it('keeps the lane card when stream_end lands before the background store lists the task', () => {
    const deps = productionDeps();
    applyPermissionQueueEvent({ type: 'permission_request', data: laneRequest(), sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest?.id).toBe('perm-1c547691-07d3-4efe-8ef6-6e2f74dbe17a');

    applyPermissionQueueEvent({ type: 'stream_end', data: { sessionId: SESSION }, sessionId: SESSION }, deps);

    expect(useAppStore.getState().pendingPermissionRequest?.id).toBe('perm-1c547691-07d3-4efe-8ef6-6e2f74dbe17a');
    expect(useAppStore.getState().pendingPermissionSessionId).toBe(SESSION);
  });

  it('keeps a queued lane card the same way', () => {
    const deps = productionDeps();
    useAppStore.getState().enqueuePermissionRequest(SESSION, laneRequest());
    applyPermissionQueueEvent({ type: 'stream_end', data: { sessionId: SESSION }, sessionId: SESSION }, deps);
    expect(useAppStore.getState().queuedPermissionRequests[SESSION]?.map((r) => r.id))
      .toEqual(['perm-1c547691-07d3-4efe-8ef6-6e2f74dbe17a']);
  });

  it.each([
    { source: 'delegate_task lane', identity: { backgroundLane: true as const } },
    { source: 'spawn_agent helper', identity: { agentId: 'subagent-bg-1', runId: 'reminder-helper-run' } },
  ])('restores a reminders_create card from a $source after foreground completion and a session switch', ({ identity }) => {
    const request: PermissionRequest & { details: { title: string } } = {
      ...foregroundRequest(),
      ...identity,
      id: 'perm-reminder',
      type: 'file_write',
      tool: 'reminders_create',
      details: { title: 'Send the weekly report' },
      turnOrigin: laneRequest().turnOrigin,
    };
    const deps = productionDeps();
    const navigate = (currentSessionId: string) => {
      const state = useAppStore.getState();
      reconcilePermissionQueue({
        currentSessionId,
        pendingPermissionRequest: state.pendingPermissionRequest,
        pendingPermissionSessionId: state.pendingPermissionSessionId,
        enqueuePermissionRequest: state.enqueuePermissionRequest,
        setPendingPermissionRequest: state.setPendingPermissionRequest,
        shiftQueuedPermissionRequest: state.shiftQueuedPermissionRequest,
      });
    };

    applyPermissionQueueEvent({ type: 'permission_request', data: request, sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'agent_complete', sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'stream_end', sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest).toEqual(request);

    navigate('another-session');
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
    expect(useAppStore.getState().queuedPermissionRequests[SESSION]).toEqual([request]);

    navigate(SESSION);
    expect(useAppStore.getState().pendingPermissionRequest).toEqual(request);
    expect(useAppStore.getState().pendingPermissionSessionId).toBe(SESSION);
    expect(useAppStore.getState().queuedPermissionRequests[SESSION] ?? []).toEqual([]);
  });

  it('keeps pending and queued connector view approvals through foreground completion', () => {
    const deps = productionDeps();
    const pending: PermissionRequest = { ...foregroundRequest(), id: 'connector-click', outsideAgentTurn: true, turnOrigin: undefined };
    const queued: PermissionRequest = { ...pending, id: 'second-connector-click' };
    applyPermissionQueueEvent({ type: 'permission_request', data: pending, sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'permission_request', data: queued, sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'permission_request', data: foregroundRequest(), sessionId: SESSION }, deps);

    applyPermissionQueueEvent({ type: 'agent_complete', data: null, sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'stream_end', data: null, sessionId: SESSION }, deps);

    expect(useAppStore.getState().pendingPermissionRequest?.id).toBe(pending.id);
    expect(useAppStore.getState().queuedPermissionRequests[SESSION]?.map(({ id }) => id)).toEqual([queued.id]);
    applyPermissionQueueEvent({ type: 'permission_request', data: { ...pending, resolved: true }, sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });

  it('still clears a genuine foreground card at stream_end', () => {
    const deps = productionDeps();
    applyPermissionQueueEvent({ type: 'permission_request', data: foregroundRequest(), sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest?.id).toBe('perm-foreground');
    applyPermissionQueueEvent({ type: 'stream_end', data: { sessionId: SESSION }, sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });

  it('removes the lane card on the lane subagent_run_end', () => {
    const deps = productionDeps();
    applyPermissionQueueEvent({ type: 'permission_request', data: laneRequest(), sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'stream_end', data: { sessionId: SESSION }, sessionId: SESSION }, deps);
    applyPermissionQueueEvent({
      type: 'subagent_run_end',
      data: { runId: TASK_ID, status: 'completed' },
      sessionId: SESSION,
    }, deps);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });

  it('removes the lane card at stream_end once the store knows the task is terminal', () => {
    const deps = productionDeps();
    useBackgroundTaskStore.setState({ tasks: [task('completed')] });
    applyPermissionQueueEvent({ type: 'permission_request', data: laneRequest(), sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'stream_end', data: { sessionId: SESSION }, sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });

  it('keeps the lane card when the store lists the task as running', () => {
    const deps = productionDeps();
    useBackgroundTaskStore.setState({ tasks: [task('running')] });
    applyPermissionQueueEvent({ type: 'permission_request', data: laneRequest(), sessionId: SESSION }, deps);
    applyPermissionQueueEvent({ type: 'stream_end', data: { sessionId: SESSION }, sessionId: SESSION }, deps);
    expect(useAppStore.getState().pendingPermissionRequest?.id).toBe('perm-1c547691-07d3-4efe-8ef6-6e2f74dbe17a');
  });
});
