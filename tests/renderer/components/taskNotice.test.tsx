// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TaskNotice } from '../../../src/renderer/components/features/chat/ChatInput/TaskNotice';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { offerDesktopNotifications, useTaskNoticeStore } from '../../../src/renderer/stores/taskNoticeStore';
import { useWorkbenchFocusStore } from '../../../src/renderer/stores/workbenchFocusStore';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import * as os from '../../../src/renderer/utils/osNotification';

const task = { id: 'a', sessionId: 'one', title: 'Weekly', duration: '1 min', open: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState({ language: 'zh', activeView: 'chat', showCronCenter: false, showSettings: false });
  useSessionStore.setState({ currentSessionId: null });
  useWorkbenchFocusStore.setState({ workbenchFocused: false });
  useBackgroundTaskStore.setState({ tasks: [] });
});
afterEach(() => {
  cleanup();
  useTaskNoticeStore.getState().dismiss();
  useSessionStore.setState({ currentSessionId: null });
  useWorkbenchFocusStore.setState({ workbenchFocused: false });
  useBackgroundTaskStore.setState({ tasks: [] });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('resets the four second timer on completion, pauses on hover, and routes each result independently', () => {
  const store = useTaskNoticeStore.getState();
  store.complete(task);
  const { container } = render(<TaskNotice currentSessionId="current" />);
  expect(screen.getByText('· 1 min')).toBeTruthy();
  act(() => vi.advanceTimersByTime(3000));
  act(() => store.complete({ ...task, id: 'b', sessionId: 'two', title: 'Monthly', open: vi.fn() }));
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByText('2 个任务已完成')).toBeTruthy();
  fireEvent.mouseEnter(container.firstElementChild!);
  act(() => vi.advanceTimersByTime(5000));
  fireEvent.click(screen.getByText('查看全部'));
  fireEvent.click(screen.getByText('Weekly'));
  expect(task.open).toHaveBeenCalledOnce();
  expect(screen.getByText('Monthly')).toBeTruthy();
  fireEvent.mouseLeave(container.firstElementChild!);
  act(() => vi.advanceTimersByTime(2000));
  expect(container.childElementCount).toBe(0);
});

it('clears the result when the destination session is opened', () => {
  useTaskNoticeStore.getState().complete(task);
  const view = render(<TaskNotice currentSessionId="two" />);
  view.rerender(<TaskNotice currentSessionId="one" />);
  expect(view.container.childElementCount).toBe(0);
});

it('offers desktop settings once with a single action and a close control', async () => {
  vi.spyOn(os, 'getOsNotificationPermissionSnapshot').mockResolvedValue({ platform: 'macos', permission: 'denied' });
  await offerDesktopNotifications();
  const view = render(<TaskNotice />);
  expect(screen.getAllByRole('button')).toHaveLength(2);
  fireEvent.click(screen.getByLabelText('关闭'));
  await act(offerDesktopNotifications);
  expect(view.container.childElementCount).toBe(0);
});

it('restores the pending permission offer when a completion expires', () => {
  useTaskNoticeStore.setState({ offer: true });
  render(<TaskNotice />);
  act(() => useTaskNoticeStore.getState().complete(task));
  expect(screen.getByText('Weekly')).toBeTruthy();
  act(() => vi.advanceTimersByTime(4000));
  expect(screen.getByText('开启通知')).toBeTruthy();
});

it('blocks enqueuing a completion notice for the currently viewed session before set() (no flash)', () => {
  useSessionStore.setState({ currentSessionId: 'one' });
  useTaskNoticeStore.getState().complete(task);
  expect(useTaskNoticeStore.getState().items).toEqual([]);
  const { container } = render(<TaskNotice currentSessionId="one" />);
  expect(container.childElementCount).toBe(0);
});

it('blocks enqueuing a completion notice while the session still has a running background task', () => {
  useSessionStore.setState({ currentSessionId: 'two' });
  useBackgroundTaskStore.setState({
    tasks: [{ id: 'bg-1', sessionId: 'one', status: 'running', createdAt: 100 } as Task],
  });
  useTaskNoticeStore.getState().complete(task);
  expect(useTaskNoticeStore.getState().items).toEqual([]);
  const { container } = render(<TaskNotice currentSessionId="two" />);
  expect(container.childElementCount).toBe(0);
});

it('synchronously hides a current-session item without a first-frame flash', () => {
  useTaskNoticeStore.setState({ items: [task] });
  const { container } = render(<TaskNotice currentSessionId="one" />);
  expect(container.childElementCount).toBe(0);
});
