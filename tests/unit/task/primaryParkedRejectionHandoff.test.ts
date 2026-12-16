// 主跑转后台后，模型超时先抛、agent_complete 的落库还没写完。拒绝兜底必须等这条收口，
// 不能先把仍在跑的后台行写成失败。没有接管、以及撞顶，仍按失败收。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';

const TIMEOUT = 'Provider API first-byte timeout (30000ms)';

const harness = vi.hoisted(() => ({
  sessionId: '',
  mode: 'race' as 'race' | 'max',
  parkMessages: [] as Message[],
  persistEntered: false,
  releasePersist: () => {},
  persistGate: Promise.resolve() as Promise<void>,
  onEvent: undefined as ((event: { type: string; data: unknown }) => Promise<unknown> | unknown) | undefined,
}));

vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    constructor(config: { onEvent?: typeof harness.onEvent }) {
      harness.onEvent = config.onEvent;
    }
    setSessionId(): void {}
    setMessages(): void {}
    setWorkingDirectory(): void {}
    setWorkspaceScopeAuthority(): void {}
    getMessages(): Message[] { return harness.parkMessages; }
    getPendingPermissionRequests(): [] { return []; }
    async cancel(): Promise<void> {}
    async sendMessage(): Promise<void> {
      const { getBackgroundTaskManager } = await import('../../../src/host/session/backgroundTaskManager');
      expect(await getBackgroundTaskManager().moveToBackground(harness.sessionId)).toBe(true);
      if (harness.mode === 'max') {
        await harness.onEvent?.({
          type: 'error',
          data: { message: 'turn limit', code: 'MAX_ITERATIONS_REACHED', terminal: true },
        });
        throw new Error('turn limit');
      }
      await harness.onEvent?.({
        type: 'error',
        data: { message: TIMEOUT, code: 'RUN_FAILED', terminal: true },
      });
      void harness.onEvent?.({ type: 'agent_complete', data: null });
      throw new Error(TIMEOUT);
    }
  },
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ id: harness.sessionId, title: '登录', status: 'running' }),
    getMessages: async () => harness.parkMessages,
    getSessionTitle: () => '登录',
    addMessageToSession: async () => undefined,
    updateMessage: async () => undefined,
    updateSession: async () => {
      if (harness.persistEntered) return;
      harness.persistEntered = true;
      await harness.persistGate;
    },
  }),
}));

import { BACKGROUND_TASK_BROWSER_TAKEOVER, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../src/shared/constants';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { getBackgroundTaskManager, resetBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { getKeptBrowserRegistry } from '../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import { notificationService } from '../../../src/host/services/infra/notificationService';

const PARK_MESSAGES: Message[] = [
  { id: 'u', role: 'user', content: 'Sign in', timestamp: 1 },
  { id: 'calls', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'fill', name: 'Browser', arguments: {} }] },
  { id: 'results', role: 'tool', content: '', timestamp: 3, toolResults: [
    { toolCallId: 'fill', success: false, metadata: { code: 'SECRET_REF_ORIGIN_MISMATCH', surfaceSessionState: 'waiting_human' } },
  ] },
];

function row(sessionId: string) {
  return getBackgroundTaskManager().getAllTasks().find((task) => task.sessionId === sessionId);
}

describe('primary rejection waits for a live browser takeover', () => {
  const parks: Array<{ sessionId: string; serviceKey: string }> = [];

  afterEach(() => {
    harness.releasePersist();
    const registry = getKeptBrowserRegistry();
    for (const park of parks) registry.markClosed(park.sessionId, park.serviceKey);
    parks.length = 0;
    resetBackgroundTaskManager();
    vi.restoreAllMocks();
  });

  function arm(sessionId: string, serviceKey: string, registerPark: boolean): void {
    harness.sessionId = sessionId;
    harness.parkMessages = PARK_MESSAGES;
    harness.persistEntered = false;
    let releasePersist = () => {};
    harness.persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });
    harness.releasePersist = releasePersist;
    vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
    vi.spyOn(notificationService, 'notifyNeedsInput').mockImplementation(() => {});
    vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => {});
    vi.spyOn(notificationService, 'retractNeedsInput').mockImplementation(() => {});
    if (!registerPark) return;
    parks.push({ sessionId, serviceKey });
    getKeptBrowserRegistry().register({
      conversationId: sessionId,
      serviceKey,
      url: 'http://example.test/login',
      title: 'Login',
      reason: 'takeover',
      browserService: { listTabs: () => [{}] },
    });
  }

  function manager(): TaskManager {
    const taskManager = new TaskManager();
    taskManager.initialize({
      configService: {
        getSettings: () => ({}),
        getApiKey: () => '',
        getServiceApiKey: () => '',
        isDevModeAutoApproveEnabled: () => false,
      } as never,
      onAgentEvent: () => {},
    });
    return taskManager;
  }

  it('keeps the running row until terminal persistence settles the takeover', async () => {
    const sessionId = 'primary-park-race';
    const serviceKey = 'primary-park-browser';
    harness.mode = 'race';
    arm(sessionId, serviceKey, true);
    const background = getBackgroundTaskManager();
    const markFailed = vi.spyOn(background, 'markFailed');
    const taskManager = manager();
    const started = taskManager.startTask(sessionId, 'Sign in');
    await vi.waitFor(() => expect(harness.persistEntered).toBe(true));
    expect(row(sessionId)?.status).toBe('running');
    expect(markFailed).not.toHaveBeenCalled();
    harness.releasePersist();
    await started;
    await taskManager.whenAgentEventsSettled(sessionId);
    expect(markFailed).not.toHaveBeenCalled();
    expect(row(sessionId)).toMatchObject({
      status: 'completed',
      completionMessage: BACKGROUND_TASK_BROWSER_TAKEOVER,
    });
  });

  it('still fails when the same timeout has no live takeover park', async () => {
    const sessionId = 'primary-park-race-none';
    harness.mode = 'race';
    arm(sessionId, 'unused', false);
    const background = getBackgroundTaskManager();
    const markFailed = vi.spyOn(background, 'markFailed');
    const taskManager = manager();
    const started = taskManager.startTask(sessionId, 'Sign in');
    await vi.waitFor(() => expect(harness.persistEntered).toBe(true));
    expect(row(sessionId)?.status).toBe('running');
    expect(markFailed).not.toHaveBeenCalled();
    harness.releasePersist();
    await started;
    await taskManager.whenAgentEventsSettled(sessionId);
    expect(markFailed).toHaveBeenCalled();
    expect(row(sessionId)?.status).toBe('failed');
    expect(row(sessionId)?.completionMessage).toContain('first-byte timeout');
    expect(row(sessionId)?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
  });

  it('keeps a max-iterations rejection failed while the park is live', async () => {
    const sessionId = 'primary-park-max';
    const serviceKey = 'primary-park-max-browser';
    harness.mode = 'max';
    arm(sessionId, serviceKey, true);
    const taskManager = manager();
    await taskManager.startTask(sessionId, 'Sign in');
    await taskManager.whenAgentEventsSettled(sessionId);
    expect(row(sessionId)?.status).toBe('failed');
    expect(row(sessionId)?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect(RUN_ERROR_CODE_MAX_ITERATIONS).toBe('MAX_ITERATIONS_REACHED');
  });
});
