// 浏览器已交给用户之后，下一轮模型 first-byte timeout 必须走生产 startBackgroundTask
// 和真指挥台，收成「等你接手」，而不是 task_error。没有活着的接管停靠时仍按失败收。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyAgentError } from '../../../../src/shared/utils/agentErrorClassification';
import type { AgentEvent, Message } from '../../../../src/shared/contract';

const harness = vi.hoisted(() => {
  const parkMessages: Message[] = [
    { id: 'u', role: 'user', content: 'Sign in', timestamp: 1 },
    { id: 'calls', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'fill', name: 'Browser', arguments: {} }] },
    { id: 'results', role: 'tool', content: '', timestamp: 3, toolResults: [
      { toolCallId: 'fill', success: false, metadata: { code: 'SECRET_REF_ORIGIN_MISMATCH', surfaceSessionState: 'waiting_human' } },
    ] },
  ];
  return { fault: '', park: () => {}, messages: [] as Message[], parkMessages };
});

vi.mock('../../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    constructor(private readonly deps: { onEvent(event: AgentEvent): Promise<void> }) {}
    setSessionId(): void {}
    setMessages(messages: Message[]): void { harness.messages = messages; }
    setWorkingDirectory(): void {}
    setWorkspaceScopeAuthority(): void {}
    getMessages(): Message[] { return harness.messages; }
    getPendingPermissionRequests(): [] { return []; }
    async cancel(): Promise<void> {}
    async sendMessage(): Promise<void> {
      harness.messages = harness.parkMessages;
      await this.deps.onEvent({ type: 'error', data: { message: harness.fault, code: 'RUN_FAILED' } });
      await this.deps.onEvent({ type: 'error', data: { message: harness.fault } });
      harness.park();
      throw new Error(harness.fault);
    }
  },
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => null,
    getMessages: async () => [],
    addMessageToSession: async () => undefined,
    updateSession: async () => undefined,
  }),
}));

import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '../../../../src/shared/constants';
import { TaskManager } from '../../../../src/host/task/TaskManager';
import type { TaskManagerEvent } from '../../../../src/host/task/TaskManager';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { clearSessionCommandTaskMarker } from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { getKeptBrowserRegistry } from '../../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import { browserPool } from '../../../../src/host/services/infra/browserPool';
import { notificationService } from '../../../../src/host/services/infra/notificationService';

const SCOPE = createWorkspaceScope('park-timeout-project', [{
  sourceId: 'park-timeout-source',
  path: '/tmp/park-timeout-project',
  role: 'primary',
  access: 'read_write',
}]);

function spawnInput(sessionId: string) {
  return {
    sessionId,
    title: '登录后继续',
    shortName: '登录',
    laneKey: `lane-${sessionId}`,
    submissionKey: `submission-${sessionId}`,
    prompt: 'Sign in and continue',
    workspaceScope: SCOPE,
  };
}

describe('parked browser handoff survives a model timeout', () => {
  let alive: { mockRestore: () => void };
  let notify: { mockRestore: () => void };
  let retract: { mockRestore: () => void };
  const parks: Array<{ sessionId: string; serviceKey: string }> = [];

  beforeEach(() => {
    harness.messages = [];
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    alive = vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
    notify = vi.spyOn(notificationService, 'notifyNeedsInput').mockImplementation(() => {});
    retract = vi.spyOn(notificationService, 'retractNeedsInput').mockImplementation(() => {});
  });

  afterEach(() => {
    const registry = getKeptBrowserRegistry();
    for (const park of parks) registry.markClosed(park.sessionId, park.serviceKey);
    parks.length = 0;
    alive.mockRestore();
    notify.mockRestore();
    retract.mockRestore();
  });

  async function runTimeout(sessionId: string, serviceKey: string, registerPark: boolean, fault = 'Provider API first-byte timeout (30000ms)') {
    const manager = new TaskManager();
    harness.fault = fault;
    const errors: AgentEvent[] = [];
    manager.initialize({
      configService: {
        getSettings: () => ({}),
        getApiKey: () => '',
        getServiceApiKey: () => '',
        isDevModeAutoApproveEnabled: () => false,
      } as never,
      onAgentEvent: (_, event) => { if (event.type === 'error') errors.push(event); },
    });
    const events: TaskManagerEvent[] = [];
    manager.on('event', (event: TaskManagerEvent) => { events.push(event); });
    const wake = vi.fn();
    const center = new SessionCommandCenter(manager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: wake,
      persistMemberInput: vi.fn(),
    });
    const registry = getKeptBrowserRegistry();
    let taskId = '';
    try {
      harness.park = () => {
        if (!registerPark) return;
        parks.push({ sessionId, serviceKey });
        registry.register({
          conversationId: sessionId,
          serviceKey,
          url: 'http://example.test/login',
          title: 'Login',
          reason: 'takeover',
          browserService: { listTabs: () => [{}] },
        });
      };
      const spawned = await center.spawn(spawnInput(sessionId));
      if (spawned.outcome !== 'started') throw new Error(`unexpected admission ${spawned.outcome}`);
      taskId = spawned.task.id;
      await vi.waitFor(() => {
        const task = center.list(sessionId).find((item) => item.id === taskId);
        expect(task?.status === 'completed' || task?.status === 'failed').toBe(true);
      });
      return { events, center, wake, taskId, errors };
    } finally {
      if (taskId) clearSessionCommandTaskMarker(taskId);
      center.dispose();
    }
  }

  it.each([
    ['first-byte timeout', 'Provider API first-byte timeout (30000ms)', 'network'],
    ['HTTP 502', 'Bad Gateway', 'generic'],
  ])('%s before registration reaches chat only without a live takeover', async (_, fault, category) => {
    const failed = await runTimeout('no-park', 'unused', false, fault);
    expect(failed.events.map(event => event.type)).toContain('task_error');
    expect(failed.errors.map(event => event.data)).toEqual([{ message: fault, code: 'RUN_FAILED' }, { message: fault }]);
    expect(failed.errors.map(event => classifyAgentError(event.data)?.category)).toEqual([category, category]);
    const waiting = await runTimeout('late-park', 'late-browser', true, fault);
    expect(waiting.events.map(event => event.type)).toContain('task_waiting_for_user');
    expect(waiting.errors).toEqual([]);
  });

  it('emits task_waiting_for_user and projects the handoff after first-byte timeout', async () => {
    const sessionId = 'park-timeout-with-park';
    const serviceKey = 'park-timeout-browser';
    const { events, center, wake, taskId } = await runTimeout(sessionId, serviceKey, true);
    const task = center.list(sessionId).find((item) => item.id === taskId);
    const ledger = getBackgroundTaskLedger().getTask(taskId);
    expect(events.map((event) => event.type)).toContain('task_waiting_for_user');
    expect(events.map((event) => event.type)).not.toContain('task_error');
    expect(events.find((event) => event.type === 'task_waiting_for_user')?.data).toMatchObject({ serviceKey });
    expect(task).toMatchObject({
      status: 'completed',
      browserTakeoverWaiting: true,
      browserTakeoverServiceKey: serviceKey,
    });
    expect(ledger?.failure?.reason).toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect(ledger?.failure?.message ?? '').not.toContain('first-byte timeout');
    expect(wake).toHaveBeenCalledWith(expect.objectContaining({ browserTakeoverWaiting: true }), 'completed');
  });

  it('keeps task_error when the same timeout has no live takeover park', async () => {
    const sessionId = 'park-timeout-without-park';
    const { events, center, taskId } = await runTimeout(sessionId, 'unused-browser', false);
    const task = center.list(sessionId).find((item) => item.id === taskId);
    const ledger = getBackgroundTaskLedger().getTask(taskId);
    expect(events.map((event) => event.type)).toContain('task_error');
    expect(events.map((event) => event.type)).not.toContain('task_waiting_for_user');
    expect(task?.status).toBe('failed');
    expect(task?.browserTakeoverWaiting).toBeUndefined();
    expect(ledger?.failure?.reason).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect(ledger?.failure?.message).toContain('first-byte timeout');
  });
});
