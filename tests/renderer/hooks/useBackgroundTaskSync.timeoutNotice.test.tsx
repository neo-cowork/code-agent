// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackgroundTaskSync } from '../../../src/renderer/hooks/useBackgroundTaskSync';
import { toast, useToastStore } from '../../../src/renderer/hooks/useToast';
import { ChatNoticeRow, ToastContainer } from '../../../src/renderer/components/Toast';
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
function Page({ chat = false }: { chat?: boolean }) {
  useBackgroundTaskSync({ pollInterval: 0 });
  return <><ToastContainer />{chat && <ChatNoticeRow />}</>;
}
const button = () => screen.getByRole('button', { name: en.chat.taskTimeoutRerun });
const send = vi.fn(async () => ({ outcome: 'sent' as const }));
async function mount(events = [notification], chat = false) {
  background.drainNotifications.mockResolvedValueOnce(events);
  const ui = render(<Page chat={chat} />);
  await act(async () => {});
  return ui;
}
describe.each([
  { place: 'in its own row of the chat column', chat: true, slot: 'chat-notice-row' },
  { place: 'in the corner when no chat column is on screen', chat: false, slot: 'toast-container' },
])('timeout notice with real toast store and sender store, $place', ({ chat, slot }) => {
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
    await mount([notification, { ...notification, id: 'duplicate' }], chat);
    expect(within(screen.getByTestId(slot)).getByRole('button', { name: en.chat.taskTimeoutRerun })).toBeTruthy();
    act(() => { toast.error('Plain error'); });
    act(() => { vi.advanceTimersByTime(SHORT_FEEDBACK_TOAST_MS - 1); });
    expect(within(screen.getByTestId('toast-container')).getByText('Plain error')).toBeTruthy();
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
    const ui = await mount([notification], chat);
    session.currentSessionId = 'other';
    ui.rerender(<Page chat={chat} />);
    fireEvent.click(button());
    fireEvent.click(button());
    expect(send).not.toHaveBeenCalled();
    expect(screen.getAllByText(en.chat.taskTimeoutRerunWrongSession)).toHaveLength(1);
    expect(within(screen.getByTestId(slot)).getByText(en.chat.taskTimeoutRerunWrongSession)).toBeTruthy();
    if (chat) expect(screen.queryByTestId('toast-container')).toBeNull();
    expect(warn).toHaveBeenCalledWith('Re-run skipped', { reason: 'wrong_session' });
    act(() => { vi.advanceTimersByTime(SHORT_FEEDBACK_TOAST_MS); });
    expect(screen.queryByText(en.chat.taskTimeoutRerunWrongSession)).toBeNull();
    session.currentSessionId = 'original';
    ui.rerender(<Page chat={chat} />);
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
    await mount([notification], chat);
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
    await mount([notification, { ...notification, taskId: 'shell:two', id: 'two' }], chat);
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

it('moves one notice between the chat column and the corner as the user opens and leaves another page', async () => {
  useMessageActionStore.getState().register(send, () => []);
  const ui = await mount([notification], true);
  for (const chat of [false, true]) {
    ui.rerender(<Page chat={chat} />);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByTestId(chat ? 'chat-notice-row' : 'toast-container').contains(button())).toBe(true);
  }
  await act(async () => { fireEvent.click(button()); });
  expect(send).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();
  useMessageActionStore.getState().unregister();
});
