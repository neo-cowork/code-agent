// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openNativeDesktopSystemSettings = vi.hoisted(() => vi.fn(async () => true));

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  isNativeDesktopAvailable: () => false,
  openNativeDesktopSystemSettings,
}));

import { NotificationEnvStatusBar } from '../../../src/renderer/components/NotificationEnvStatusBar';
import { NotificationSettingsDot } from '../../../src/renderer/components/NotificationSettingsDot';
import { MeetingReminderSlot } from '../../../src/renderer/components/MeetingReminderSlot';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { SHORT_FEEDBACK_TOAST_MS } from '../../../src/renderer/components/toastReserve';
import { toast, useToastStore } from '../../../src/renderer/hooks/useToast';
import {
  selectShowNotificationDeniedBanner,
  selectShowNotificationSettingsDot,
  useNotificationEnvFaultStore,
} from '../../../src/renderer/stores/notificationEnvFaultStore';
import { useMeetingReminderNoticeStore } from '../../../src/renderer/stores/meetingReminderNoticeStore';
import { useMeetingSessionStore } from '../../../src/renderer/stores/meetingSessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
  useToastStore.setState({ toasts: [] });
  useMeetingReminderNoticeStore.getState().clear();
  useNotificationEnvFaultStore.getState().resetForTest();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useToastStore.setState({ toasts: [] });
  useMeetingReminderNoticeStore.getState().clear();
  useNotificationEnvFaultStore.getState().resetForTest();
});

describe('notificationEnvFaultStore + NotificationEnvStatusBar + NotificationSettingsDot', () => {
  it('shows persistent status bar and settings dot when denied, dismisses banner once while keeping dot lit, and resets on recovery', () => {
    render(
      <>
        <NotificationEnvStatusBar />
        <NotificationSettingsDot />
        <ToastContainer />
      </>,
    );

    expect(screen.queryByTestId('notification-env-status-bar')).toBeNull();
    expect(screen.queryByTestId('sidebar-settings-denied-dot')).toBeNull();

    act(() => {
      useNotificationEnvFaultStore.getState().markDenied();
    });

    expect(screen.getByTestId('notification-env-status-bar')).toBeTruthy();
    expect(screen.getByText('系统通知已被关闭，任务提醒不会弹出')).toBeTruthy();
    expect(screen.getByTestId('sidebar-settings-denied-dot')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByTestId('notification-env-status-bar')).toBeNull();
    expect(localStorage.getItem(useNotificationEnvFaultStore.getState().dismissedStorageKey)).toBe('1');
    expect(screen.getByTestId('sidebar-settings-denied-dot')).toBeTruthy();

    act(() => {
      useNotificationEnvFaultStore.getState().markDenied();
    });
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
    expect(screen.queryByTestId('notification-env-status-bar')).toBeNull();

    act(() => {
      useNotificationEnvFaultStore.getState().markRecovered();
    });
    expect(screen.queryByTestId('sidebar-settings-denied-dot')).toBeNull();
    expect(localStorage.getItem(useNotificationEnvFaultStore.getState().dismissedStorageKey)).toBeNull();

    act(() => {
      useNotificationEnvFaultStore.getState().markDenied();
    });
    expect(screen.getByTestId('notification-env-status-bar')).toBeTruthy();
  });

  it('opens macOS notification settings and dismisses status bar once when clicking Turn on', () => {
    render(
      <>
        <NotificationEnvStatusBar />
        <NotificationSettingsDot />
      </>,
    );
    act(() => {
      useNotificationEnvFaultStore.getState().markDenied();
    });

    fireEvent.click(screen.getByRole('button', { name: '去开启' }));
    expect(openNativeDesktopSystemSettings).toHaveBeenCalledWith('notifications');
    expect(screen.queryByTestId('notification-env-status-bar')).toBeNull();
    expect(screen.getByTestId('sidebar-settings-denied-dot')).toBeTruthy();
  });
});

describe('Toast short-feedback slot vs MeetingReminderSlot separation', () => {
  it('defaults short-feedback toasts to 3 seconds and auto-dismisses', () => {
    vi.useFakeTimers();
    render(<ToastContainer />);
    act(() => {
      toast.info('已复制到剪贴板');
    });
    expect(SHORT_FEEDBACK_TOAST_MS).toBe(3_000);
    expect(screen.getByText('已复制到剪贴板')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(2_999);
    });
    expect(screen.getByText('已复制到剪贴板')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('已复制到剪贴板')).toBeNull();
  });

  it('renders MeetingReminderSlot separately from ToastContainer without stacking', () => {
    const onOpen = vi.fn();
    render(
      <>
        <ToastContainer />
        <MeetingReminderSlot />
      </>,
    );
    act(() => {
      toast.success('已保存');
      useMeetingReminderNoticeStore.getState().show({
        id: 'meeting-1',
        title: '「周会」快开始了',
        body: '要记这场会吗？',
        action: { label: '查看', onClick: onOpen },
      });
    });

    const toastSlot = screen.getByTestId('toast-container');
    const meetingSlot = screen.getByTestId('meeting-reminder-slot');

    expect(toastSlot.textContent).toContain('已保存');
    expect(toastSlot.textContent).not.toContain('周会');
    expect(meetingSlot.textContent).toContain('「周会」快开始了');
    expect(meetingSlot.textContent).not.toContain('已保存');
    expect(toastSlot.className).toContain('top-14');
    expect(toastSlot.className).toContain('right-4');
    expect(meetingSlot.className).toContain('left-2');
    expect(meetingSlot.className).toContain('bottom-14');

    fireEvent.click(meetingSlot.querySelector('button')!);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('meeting-reminder-slot')).toBeNull();
  });

  it('P1-4: switches MeetingReminderSlot to top-left anchor when sidebar is collapsed so it never overlaps ChatInput', () => {
    useAppStore.setState({ sidebarCollapsed: true });
    render(<MeetingReminderSlot />);
    act(() => {
      useMeetingReminderNoticeStore.getState().show({
        id: 'meeting-collapsed',
        title: '「产品周会」快开始了',
        body: '要记这场会吗？',
      });
    });

    const slot = screen.getByTestId('meeting-reminder-slot');
    expect(slot.getAttribute('data-anchor')).toBe('top-left');
    expect(slot.className).toContain('top-14');
    expect(slot.className).toContain('left-4');
    expect(slot.className).not.toContain('bottom-14');

    act(() => {
      useAppStore.setState({ sidebarCollapsed: false });
    });
    expect(slot.getAttribute('data-anchor')).toBe('sidebar-bottom');
    expect(slot.className).toContain('bottom-14');
    expect(slot.className).toContain('left-2');
  });

  it('P1-5: ToastContainer dynamically shifts top offset when NotificationEnvStatusBar mounts asynchronously', async () => {
    render(
      <>
        <NotificationEnvStatusBar />
        <ToastContainer />
      </>,
    );
    act(() => {
      toast.info('已保存');
    });
    const toastSlot = screen.getByTestId('toast-container');
    expect(toastSlot.style.top).toBe('');

    // Simulate async permission denial mounting NotificationEnvStatusBar with height=40 below 48px TitleBar (bottom=88)
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-testid') === 'notification-env-status-bar') {
        return { top: 48, bottom: 88, left: 240, right: 1200, width: 960, height: 40, x: 240, y: 48, toJSON: () => ({}) } as DOMRect;
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    try {
      act(() => {
        useNotificationEnvFaultStore.getState().markDenied();
      });
      expect(toastSlot.style.top).toBe('96px');

      act(() => {
        useNotificationEnvFaultStore.getState().dismissBanner();
      });
      expect(toastSlot.style.top).toBe('');
    } finally {
      rectSpy.mockRestore();
    }
  });
});

describe('meetingReminderNoticeStore cross-meeting snapshot ordering', () => {
  it('preserves meeting B reminder when A snapshot shares title prefix, B notification arrives with meetingId before status refresh, and B snapshot arrives within 2m lead', () => {
    const now = Date.now();
    useMeetingSessionStore.setState({
      status: {
        current: null,
        silenceMs: 0,
        silenceWarning: false,
        lastEnded: null,
        upcoming: { id: 'meeting-a', title: '产品周会 续会', startAtMs: now + 15_000 },
      },
    });

    // B shares title prefix with A ("产品周会" vs "产品周会 续会") and arrives with meetingId before status poll switches A -> B
    useMeetingReminderNoticeStore.getState().prepare(
      {
        id: 'notif-b',
        meetingId: 'meeting-b',
        startAtMs: now + 90_000,
        title: '「产品周会」快开始了',
        body: '要记这场会吗？',
      },
      true,
    );

    // Status poll switches upcoming from A -> B (within 2-minute lead window)
    useMeetingSessionStore.setState({
      status: {
        current: null,
        silenceMs: 0,
        silenceWarning: false,
        lastEnded: null,
        upcoming: { id: 'meeting-b', title: '产品周会', startAtMs: now + 90_000 },
      },
    });

    useMeetingReminderNoticeStore.getState().onReturn();
    expect(useMeetingReminderNoticeStore.getState().notice).toMatchObject({
      id: 'notif-b',
      meetingId: 'meeting-b',
      title: '「产品周会」快开始了',
    });

    // Calendar advancing past B -> C clears B reminder
    useMeetingSessionStore.setState({
      status: {
        current: null,
        silenceMs: 0,
        silenceWarning: false,
        lastEnded: null,
        upcoming: { id: 'meeting-c', title: '产品周会 终场', startAtMs: now + 115_000 },
      },
    });
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();
  });
});
