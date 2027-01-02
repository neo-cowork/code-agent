// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RENDERER_POLLING } from '../../../src/shared/constants';
import type { Task, TaskNotification } from '../../../src/shared/contract/backgroundTask';

const backgroundTaskStore = vi.hoisted(() => ({
  tasks: [] as Task[],
  refreshTasks: vi.fn(async () => {}),
  drainNotifications: vi.fn<() => Promise<TaskNotification[]>>(async () => []),
  noteTaskSettled: vi.fn(),
  readRetryNonce: 0,
  readFailure: null as { message: string; failedAt: number } | null,
}));
const sessionStore = vi.hoisted(() => ({ currentSessionId: 'session-current' as string | null }));
const appState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const messageActions = vi.hoisted(() => ({ sendPrompt: vi.fn(async (_content: string) => ({ outcome: 'sent' })) }));
const ipc = vi.hoisted(() => ({
  handler: null as null | ((event: { type: string; data: unknown }) => void),
  unsubscribe: vi.fn(),
}));
const transport = vi.hoisted(() => ({ native: true }));
const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
const poller = vi.hoisted(() => {
  const start = vi.fn();
  const stop = vi.fn();
  const tasks: Array<() => Promise<void>> = [];
  return {
    start,
    stop,
    tasks,
    create: vi.fn((task: () => Promise<void>) => {
      tasks.push(task);
      return { start, stop };
    }),
  };
});

vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: Object.assign(
    (selector: (state: typeof backgroundTaskStore) => unknown) => selector(backgroundTaskStore),
    { getState: () => backgroundTaskStore },
  ),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: typeof sessionStore) => unknown) => selector(sessionStore),
    { getState: () => sessionStore },
  ),
}));
vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: { getState: () => messageActions },
}));
vi.mock('../../../src/renderer/stores/appStore', () => {
  return {
    useAppStore: () => ({
      language: appState.language,
      setLanguage: vi.fn(),
      cloudUIStrings: undefined,
    }),
  };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: (_channel: string, handler: typeof ipc.handler) => {
      ipc.handler = handler;
      return ipc.unsubscribe;
    },
  },
}));
vi.mock('../../../src/renderer/api/transport', () => ({
  hasNativeBridge: () => transport.native,
}));
vi.mock('../../../src/renderer/utils/backoffPoller', () => ({
  createBackoffPoller: poller.create,
}));
vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast,
  useToastStore: { getState: () => ({ removeToast: vi.fn() }) },
}));

import { useBackgroundTaskSync } from '../../../src/renderer/hooks/useBackgroundTaskSync';

describe('useBackgroundTaskSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    ipc.handler = null;
    transport.native = true;
    sessionStore.currentSessionId = 'session-current';
    appState.language = 'zh';
    backgroundTaskStore.readRetryNonce = 0;
    backgroundTaskStore.readFailure = null;
    backgroundTaskStore.tasks = [];
    backgroundTaskStore.refreshTasks.mockResolvedValue(undefined);
    backgroundTaskStore.drainNotifications.mockResolvedValue([]);
    backgroundTaskStore.noteTaskSettled.mockReset();
    poller.tasks.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces ledger invalidations and runs the existing sync path', async () => {
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(backgroundTaskStore.refreshTasks).toHaveBeenCalledTimes(1);
    backgroundTaskStore.refreshTasks.mockClear();
    backgroundTaskStore.drainNotifications.mockClear();

    act(() => {
      ipc.handler?.({ type: 'background_task_ledger_changed', data: { taskId: 'task-1' } });
      ipc.handler?.({ type: 'background_task_ledger_changed', data: { taskId: 'task-1' } });
    });

    expect(backgroundTaskStore.refreshTasks).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.BACKGROUND_TASK_INVALIDATION_DEBOUNCE);
    });

    expect(backgroundTaskStore.refreshTasks).toHaveBeenCalledTimes(1);
    expect(backgroundTaskStore.drainNotifications).toHaveBeenCalledTimes(1);
    expect(backgroundTaskStore.drainNotifications).toHaveBeenCalledWith('session-current');
  });

  it('ignores unrelated events and cleans up the subscription', async () => {
    const { unmount } = renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(backgroundTaskStore.refreshTasks).toHaveBeenCalledTimes(1);
    backgroundTaskStore.refreshTasks.mockClear();

    act(() => {
      ipc.handler?.({ type: 'task_progress', data: {} });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.BACKGROUND_TASK_INVALIDATION_DEBOUNCE);
    });

    expect(backgroundTaskStore.refreshTasks).not.toHaveBeenCalled();
    unmount();
    expect(ipc.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('keeps the fallback copy for non-shell notifications', async () => {
    backgroundTaskStore.drainNotifications.mockResolvedValueOnce([{
      id: 'notice-1',
      taskId: 'task-1',
      sessionId: 'session-current',
      type: 'task_completed',
      message: '报告生成完成',
      createdAt: 1,
    }]);
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(toast.success).toHaveBeenCalledWith('报告生成完成。可在任务面板查看日志。');
  });

  it.each([
    ['zh', 'shell', 'completed', 'success', '归档笔记', '「归档笔记」已完成，耗时 不到 1 秒。'],
    ['zh', 'shell', 'failed', 'error', 'Copy missing-report.txt into archive in background', '「后台命令」失败：命令未能成功完成，耗时 不到 1 秒。'],
    ['en', 'pty', 'completed', 'success', '归档笔记', '“Background command” finished, took under 1 second.'],
    ['zh', 'pty', 'failed', 'error', '归档笔记', '「归档笔记」失败：命令未能成功完成，耗时 不到 1 秒。'],
    ['en', 'pty', 'completed', 'success', 'Archive notes', '“Archive notes” finished, took under 1 second.'],
    ['en', 'shell', 'failed', 'error', 'Archive notes', '“Archive notes” failed, took under 1 second. The command did not finish successfully.'],
    ['en', 'shell', 'cancelled', 'info', 'Archive notes', '“Archive notes” was stopped, took under 1 second.'],
  ] as const)('uses %s copy for %s %s', async (language, source, status, toastType, label, expected) => {
    appState.language = language;
    backgroundTaskStore.drainNotifications.mockResolvedValueOnce([{
      id: 'notice-structured',
      taskId: 'task-1',
      sessionId: 'session-current',
      type: `task_${status}`,
      message: '后台任务失败，退出码 1，tasks/example.log',
      createdAt: 1,
      payload: { source, status, label, durationMs: 250, exitCode: 1, outputFile: 'tasks/example.log' },
    }]);
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await act(async () => {});

    expect(toast[toastType]).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it('uses the same ledger name as the panel for a stopped shell task', async () => {
    backgroundTaskStore.tasks = [{
      id: 'shell:preview', sessionId: 'session-current', source: 'shell', title: 'Local preview server',
      status: 'cancelled', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    }];
    await renderWithNotification({
      id: 'notice-preview', taskId: 'shell:preview', sessionId: 'session-current', type: 'task_cancelled',
      message: 'sandbox-exec -f /tmp/profile /bin/sh -c npm run preview', createdAt: 2,
      payload: { source: 'shell', status: 'cancelled', label: 'npm', durationMs: 2_000, outputFile: '/tmp/run.log' },
    });
    expect(toast.info).toHaveBeenCalledExactlyOnceWith('「本地预览服务」已停止，耗时 2秒。');
  });

  it.each([
    ['cancelled', 'info', '「example.com」已停止，耗时 2秒。'],
    ['failed', 'error', '「example.com」失败：命令未能成功完成，耗时 2秒。'],
  ] as const)('keeps the URL target in the %s shell notification', async (status, toastType, expected) => {
    backgroundTaskStore.tasks = [{
      id: 'shell:health', sessionId: 'session-current', source: 'shell', title: 'example.com',
      command: 'curl https://example.com/health', status, createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    }];
    await renderWithNotification({
      id: 'notice-health', taskId: 'shell:health', sessionId: 'session-current', type: `task_${status}`,
      message: 'Background command', createdAt: 2,
      payload: { source: 'shell', status, label: 'example.com', durationMs: 2_000 },
    });
    expect(toast[toastType]).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it('renders task_cancelled as info toast and task_failed as error toast', async () => {
    backgroundTaskStore.drainNotifications.mockResolvedValueOnce([
      {
        id: 'notice-cancelled',
        taskId: 'task-1',
        sessionId: 'session-current',
        type: 'task_cancelled',
        title: '任务已停止',
        message: 'sleep 600 && echo done 已停止，耗时 不到 1 秒',
        createdAt: 1,
      },
      {
        id: 'notice-failed',
        taskId: 'task-2',
        sessionId: 'session-current',
        type: 'task_failed',
        title: '后台任务失败',
        message: 'npm test 失败，退出码 1',
        createdAt: 2,
      },
    ]);
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(toast.info).toHaveBeenCalledWith('sleep 600 && echo done 已停止，耗时 不到 1 秒。可在任务面板查看日志。');
    expect(toast.error).toHaveBeenCalledWith('npm test 失败，退出码 1。可在任务面板查看日志。');
  });

  const timeoutNotice = (): TaskNotification => ({
    id: 'notice-timeout',
    taskId: 'shell:task-9',
    sessionId: 'session-current',
    type: 'task_failed',
    title: '后台任务失败',
    message: 'sh /Users/me/bin/backup.sh --all 失败，耗时 30 分钟，日志 /Users/me/.code-agent/tasks/abc.log',
    createdAt: 3,
    payload: {
      taskId: 'shell:task-9',
      status: 'failed',
      outputFile: '/Users/me/.code-agent/tasks/abc.log',
      reason: 'timeout',
      maxRuntimeMs: 30 * 60 * 1000,
    },
  });

  async function renderWithNotification(notification: TaskNotification) {
    backgroundTaskStore.drainNotifications.mockResolvedValueOnce([notification]);
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it.each([
    { lang: 'zh' as const, notice: '后台任务运行超过 30 分钟，已被停止。', label: '重新运行' },
    { lang: 'en' as const, notice: 'Background task ran over 30 minutes and was stopped.', label: 'Re-run' },
  ])('timeout task_failed ($lang): error toast with a re-run action that sends one plain message', async ({ lang, notice, label }) => {
    appState.language = lang;
    await renderWithNotification(timeoutNotice());

    expect(toast.error).toHaveBeenCalledTimes(1);
    const [text, action] = toast.error.mock.calls[0] as unknown as [string, { label: string; onClick: () => void }];
    expect(text).toBe(notice);
    expect(action.label).toBe(label);
    expect(text).not.toMatch(/backup\.sh|\/Users|\.log/);

    action.onClick();
    expect(messageActions.sendPrompt).toHaveBeenCalledTimes(1);
    const sent = messageActions.sendPrompt.mock.calls[0][0];
    expect(sent.length).toBeGreaterThan(0);
    expect(sent).not.toMatch(/backup\.sh|\/Users|\.log|sh /);
  });

  it('re-run does not send into another session after the user switched away', async () => {
    await renderWithNotification(timeoutNotice());
    const [, action] = toast.error.mock.calls[0] as unknown as [string, { onClick: () => void }];
    sessionStore.currentSessionId = 'session-other';
    action.onClick();
    expect(messageActions.sendPrompt).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it('a plain task_failed without reason renders as before (no action)', async () => {
    await renderWithNotification({ ...timeoutNotice(), payload: { status: 'failed' }, message: 'npm test 失败，退出码 1' });
    expect(toast.error).toHaveBeenCalledWith('npm test 失败，退出码 1。可在任务面板查看日志。');
    expect(messageActions.sendPrompt).not.toHaveBeenCalled();
  });

  it('uses a 30 second fallback only when the native push bridge is available', () => {
    const nativeView = renderHook(() => useBackgroundTaskSync());
    expect(poller.create).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.objectContaining({ baseInterval: RENDERER_POLLING.BACKGROUND_TASK_FALLBACK }),
    );
    nativeView.unmount();

    transport.native = false;
    const httpView = renderHook(() => useBackgroundTaskSync());
    expect(poller.create).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.objectContaining({ baseInterval: RENDERER_POLLING.BACKGROUND_TASK_BASE }),
    );
    httpView.unmount();
  });

  it('stops automatic polling after the first task-ledger read failure with tasks at stake', async () => {
    backgroundTaskStore.refreshTasks.mockRejectedValueOnce(new Error('ledger unavailable'));
    // store 已置位 readFailure（确有任务、状态无法确认）→ 停轮询等用户显式重试
    backgroundTaskStore.readFailure = { message: 'ledger unavailable', failedAt: Date.now() };
    renderHook(() => useBackgroundTaskSync());

    const sync = poller.tasks.at(-1);
    if (!sync) throw new Error('Expected background task sync callback');
    await expect(sync()).rejects.toThrow('ledger unavailable');

    expect(poller.stop).toHaveBeenCalledTimes(1);
    backgroundTaskStore.refreshTasks.mockClear();

    await expect(sync()).resolves.toBeUndefined();
    expect(backgroundTaskStore.refreshTasks).not.toHaveBeenCalled();
  });

  it('a ledger push retries one sync after the poller has frozen', async () => {
    backgroundTaskStore.refreshTasks.mockRejectedValueOnce(new Error('ledger unavailable'));
    backgroundTaskStore.readFailure = { message: 'ledger unavailable', failedAt: Date.now() };
    renderHook(() => useBackgroundTaskSync());

    const sync = poller.tasks.at(-1);
    if (!sync) throw new Error('Expected background task sync callback');
    await expect(sync()).rejects.toThrow('ledger unavailable');
    expect(poller.stop).toHaveBeenCalledTimes(1);
    backgroundTaskStore.refreshTasks.mockClear();

    act(() => {
      ipc.handler?.({ type: 'background_task_ledger_changed', data: { taskId: 'task-1' } });
    });
    expect(backgroundTaskStore.refreshTasks).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENDERER_POLLING.BACKGROUND_TASK_INVALIDATION_DEBOUNCE);
    });
    expect(backgroundTaskStore.refreshTasks).toHaveBeenCalledTimes(1);
  });

  it('a terminal ledger push settles without a result message', () => {
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    act(() => {
      ipc.handler?.({
        type: 'background_task_ledger_changed',
        data: { taskId: 'task-1', status: 'completed', updatedAt: 5_000 },
      });
      ipc.handler?.({
        type: 'background_task_ledger_changed',
        data: { taskId: 'task-1', status: 'running', updatedAt: 6_000 },
      });
    });
    expect(backgroundTaskStore.noteTaskSettled).toHaveBeenCalledTimes(1);
    expect(backgroundTaskStore.noteTaskSettled).toHaveBeenCalledWith({
      taskId: 'task-1',
      status: 'completed',
      updatedAt: 5_000,
    });
  });

  it('a stop-note message settles the task without waiting for listTasks', () => {
    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    act(() => {
      ipc.handler?.({
        type: 'message',
        data: {
          timestamp: 5_000,
          metadata: { backgroundTaskStopped: { taskId: 'session-work-1', kind: 'cancelled' } },
        },
      });
    });
    expect(backgroundTaskStore.noteTaskSettled).toHaveBeenCalledWith({
      taskId: 'session-work-1',
      status: 'cancelled',
      updatedAt: 5_000,
    });
  });

  it('keeps polling when an empty-ledger read fails (0 rows ≠ failure)', async () => {
    backgroundTaskStore.refreshTasks.mockRejectedValueOnce(new Error('ledger unavailable'));
    // store 未置位 readFailure（手头无任务）→ 不停轮询，靠 backoff 自动追平
    backgroundTaskStore.readFailure = null;
    renderHook(() => useBackgroundTaskSync());

    const sync = poller.tasks.at(-1);
    if (!sync) throw new Error('Expected background task sync callback');
    await expect(sync()).rejects.toThrow('ledger unavailable');

    expect(poller.stop).not.toHaveBeenCalled();
  });
});
