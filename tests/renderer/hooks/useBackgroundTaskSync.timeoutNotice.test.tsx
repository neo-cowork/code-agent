// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackgroundTaskSync } from '../../../src/renderer/hooks/useBackgroundTaskSync';
import { toast, useToastStore } from '../../../src/renderer/hooks/useToast';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { SHORT_FEEDBACK_TOAST_MS } from '../../../src/renderer/components/toastReserve';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { en } from '../../../src/renderer/i18n/en';
import type { TaskNotification } from '../../../src/shared/contract/backgroundTask';

const session = vi.hoisted(() => ({ currentSessionId: 'original' }));
const background = vi.hoisted(() => ({
  refreshTasks: vi.fn(async () => {}),
  drainNotifications: vi.fn<() => Promise<TaskNotification[]>>(async () => []),
}));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/utils/logger', () => ({ createLogger: () => ({ warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (select: (state: typeof background) => unknown) => select(background),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign((select: (state: typeof session) => unknown) => select(session), { getState: () => session }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: en, language: 'en' }) }));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { on: () => () => {} } }));
vi.mock('../../../src/renderer/api/transport', () => ({ hasNativeBridge: () => false }));

const notification: TaskNotification = {
  id: 'event', taskId: 'shell:one', sessionId: 'original', createdAt: 1, type: 'task_failed',
  title: 'backup', message: './backup.sh', payload: { reason: 'timeout', maxRuntimeMs: 1_800_000 },
};
function Page() {
  useBackgroundTaskSync({ pollInterval: 0 });
  return <ToastContainer />;
}
const button = () => screen.getByRole('button', { name: en.chat.taskTimeoutRerun });
const send = vi.fn(async () => ({ outcome: 'sent' as const }));
async function mount(events = [notification]) {
  background.drainNotifications.mockResolvedValueOnce(events);
  const ui = render(<Page />);
  await act(async () => {});
  return ui;
}
describe('timeout notice with real toast store, sender store and ToastContainer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    session.currentSessionId = 'original';
    useMessageActionStore.getState().register(send, () => []);
  });
  afterEach(() => {
    cleanup();
    useMessageActionStore.getState().unregister();
    const store = useToastStore.getState();
    store.toasts.forEach(({ id }) => store.removeToast(id));
    vi.useRealTimers();
  });
  it('persists beyond 10 and 60 seconds while a plain error expires after its own default time', async () => {
    await mount([notification, { ...notification, id: 'duplicate' }]);
    act(() => { toast.error('Plain error'); });
    act(() => { vi.advanceTimersByTime(SHORT_FEEDBACK_TOAST_MS - 1); });
    expect(screen.getByText('Plain error')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Plain error')).toBeNull();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(button()).toBeTruthy();
    act(() => { vi.advanceTimersByTime(50_000); });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(button()).toBeTruthy();
    expect(screen.getByRole('alert').textContent).not.toContain('backup.sh');
  });
  it('wrong session keeps the action, dedupes hints, then return and double click sends once', async () => {
    const ui = await mount();
    session.currentSessionId = 'other';
    ui.rerender(<Page />);
    fireEvent.click(button());
    fireEvent.click(button());
    expect(send).not.toHaveBeenCalled();
    expect(screen.getAllByText(en.chat.taskTimeoutRerunWrongSession)).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith('Re-run skipped', { reason: 'wrong_session' });
    act(() => { vi.advanceTimersByTime(SHORT_FEEDBACK_TOAST_MS); });
    expect(screen.queryByText(en.chat.taskTimeoutRerunWrongSession)).toBeNull();
    session.currentSessionId = 'original';
    ui.rerender(<Page />);
    const action = button();
    fireEvent.click(action);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(action);
    await act(async () => {});
    expect(send).toHaveBeenCalledExactlyOnceWith(en.chat.taskTimeoutRerunPrompt, {
      sessionId: 'original', clientMessageId: expect.any(String),
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it.each(['send_failed', 'send_threw', 'no_sender'])('restores on %s and retries with a fixed message ID', async (reason) => {
    const failed = vi.fn(() => {
      if (reason === 'send_threw') throw new Error('offline');
      return { outcome: 'failed' as const };
    });
    if (reason === 'no_sender') useMessageActionStore.getState().unregister();
    else useMessageActionStore.getState().register(failed, () => []);
    await mount();
    fireEvent.click(button());
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => {});
    expect(warn).toHaveBeenCalledWith('Re-run skipped', { reason });
    useMessageActionStore.getState().register(send, () => []);
    await act(async () => { fireEvent.click(button()); });
    expect(send).toHaveBeenCalledOnce();
    if (reason !== 'no_sender') expect(send.mock.calls).toEqual(failed.mock.calls);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('allows independent close per task and ordinary actions still close immediately', async () => {
    await mount([notification, { ...notification, taskId: 'shell:two', id: 'two' }]);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    fireEvent.click(within(screen.getAllByRole('alert')[0]).getByLabelText(en.common.close));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const onClick = vi.fn();
    act(() => { toast.error('Other', { label: 'Dismiss', onClick }); });
    fireEvent.click(screen.getByText('Dismiss'));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByText('Other')).toBeNull();
    expect(button()).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });
});
