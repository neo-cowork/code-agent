// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getOsNotificationPermission = vi.hoisted(() => vi.fn());
const getOsNotificationPermissionSnapshot = vi.hoisted(() => vi.fn());
const getNativeDesktopPermissionStatus = vi.hoisted(() => vi.fn());
const isNativeDesktopAvailable = vi.hoisted(() => vi.fn());
const openNativeDesktopSystemSettings = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/renderer/utils/osNotification', () => ({
  getOsNotificationPermission,
  getOsNotificationPermissionSnapshot,
}));
vi.mock('../../../../src/renderer/services/nativeDesktop', () => ({
  getNativeDesktopPermissionStatus,
  isNativeDesktopAvailable,
  openNativeDesktopSystemSettings,
}));

import { NotificationPermissionRow } from '../../../../src/renderer/components/features/settings/tabs/NotificationPermissionRow';
import { useAppStore } from '../../../../src/renderer/stores/appStore';

function permissionSnapshot(permission: 'granted' | 'denied' | 'unknown', platform: string | null = 'macos') {
  return { permission, platform };
}

beforeEach(() => {
  useAppStore.setState({ language: 'en' });
  getOsNotificationPermission.mockResolvedValue('unknown');
  getOsNotificationPermissionSnapshot.mockResolvedValue(permissionSnapshot('unknown'));
  openNativeDesktopSystemSettings.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('NotificationPermissionRow', () => {
  it('shows Off in macOS and opens notification settings when denied', async () => {
    getOsNotificationPermissionSnapshot.mockResolvedValue(permissionSnapshot('denied'));
    render(<NotificationPermissionRow />);

    expect(await screen.findByText('Off in macOS')).toBeTruthy();
    expect(screen.getByText('Task-finished and failure alerts will not pop up.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open system settings' }));
    expect(openNativeDesktopSystemSettings).toHaveBeenCalledWith('notifications');
  });

  it('shows a neutral Status unknown chip (not warning/danger) and opens notification settings when unknown', async () => {
    render(<NotificationPermissionRow />);

    const chip = await screen.findByTestId('notification-permission-status');
    expect(chip.textContent).toBe('Status unknown');
    console.log('unknown chip classes:', chip.className);
    expect(chip.className).not.toMatch(/warning|danger/);
    const description = 'You can check in System Settings whether notifications are on.';
    expect(description).not.toMatch(/cannot read|please check/i);
    expect(screen.getByText(description)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open system settings' }));
    expect(openNativeDesktopSystemSettings).toHaveBeenCalledWith('notifications');
  });

  it('keeps the danger style for denied and uses no Chinese "cannot read" wording when unknown (zh)', async () => {
    getOsNotificationPermissionSnapshot.mockResolvedValue(permissionSnapshot('denied'));
    const { unmount } = render(<NotificationPermissionRow />);
    const denied = await screen.findByTestId('notification-permission-status');
    console.log('denied chip classes:', denied.className);
    expect(denied.className).toContain('danger');
    unmount();

    useAppStore.setState({ language: 'zh' });
    getOsNotificationPermissionSnapshot.mockResolvedValue(permissionSnapshot('unknown'));
    render(<NotificationPermissionRow />);
    const chip = await screen.findByTestId('notification-permission-status');
    expect(chip.textContent).toBe('状态未知');
    expect(screen.getByText('可到系统设置确认通知是否已开启。')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/无法读取|请检查/);
    expect(chip.className).not.toMatch(/warning|danger/);
  });

  it('shows On without a settings button when granted', async () => {
    getOsNotificationPermissionSnapshot.mockResolvedValue(permissionSnapshot('granted'));
    render(<NotificationPermissionRow />);

    expect(await screen.findByText('On')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open system settings' })).toBeNull();
  });

  it('re-reads permission when the window regains focus', async () => {
    getOsNotificationPermissionSnapshot
      .mockResolvedValueOnce(permissionSnapshot('granted'))
      .mockResolvedValueOnce(permissionSnapshot('denied'));
    render(<NotificationPermissionRow />);
    await screen.findByText('On');

    fireEvent.focus(window);

    expect(await screen.findByText('Off in macOS')).toBeTruthy();
    expect(getOsNotificationPermissionSnapshot).toHaveBeenCalledTimes(2);
  });

  it('re-reads permission when document visibility changes to visible, ignores hidden, and cleans up on unmount', async () => {
    const originalHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
    try {
      getOsNotificationPermissionSnapshot
        .mockResolvedValueOnce(permissionSnapshot('denied'))
        .mockResolvedValueOnce(permissionSnapshot('granted'));
      const { unmount } = render(<NotificationPermissionRow />);
      await screen.findByText('Off in macOS');
      expect(getOsNotificationPermissionSnapshot).toHaveBeenCalledTimes(1);

      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(getOsNotificationPermissionSnapshot).toHaveBeenCalledTimes(1);

      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));

      expect(await screen.findByText('On')).toBeTruthy();
      expect(getOsNotificationPermissionSnapshot).toHaveBeenCalledTimes(2);

      unmount();
      fireEvent.focus(window);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(getOsNotificationPermissionSnapshot).toHaveBeenCalledTimes(2);
    } finally {
      if (originalHiddenDescriptor) {
        Object.defineProperty(document, 'hidden', originalHiddenDescriptor);
      } else {
        Reflect.deleteProperty(document, 'hidden');
      }
    }
  });

  it('clears the env-fault status bar and settings dot when NotificationPermissionRow refreshes permission to granted (never uses Toast)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const originalHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
    const actualOsNotification = await vi.importActual<typeof import('../../../../src/renderer/utils/osNotification')>(
      '../../../../src/renderer/utils/osNotification',
    );
    const { useToastStore } = await import('../../../../src/renderer/hooks/useToast');
    const {
      selectShowNotificationDeniedBanner,
      selectShowNotificationSettingsDot,
      useNotificationEnvFaultStore,
    } = await import('../../../../src/renderer/stores/notificationEnvFaultStore');
    try {
      useToastStore.setState({ toasts: [] });
      useNotificationEnvFaultStore.getState().resetForTest();
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      Object.assign(window, {
        __TAURI_INTERNALS__: {
          invoke: vi.fn().mockResolvedValue({
            backend: 'unc',
            ok: false,
            reason: 'UNUserNotificationCenter authorization denied',
          }),
        },
        domainAPI: { invoke: vi.fn().mockResolvedValue({ success: true, data: null }) },
      });
      isNativeDesktopAvailable.mockReturnValue(true);
      getNativeDesktopPermissionStatus.mockResolvedValue({
        platform: 'macos',
        permissions: [{ kind: 'notifications', status: 'denied' }],
      });
      getOsNotificationPermissionSnapshot.mockImplementation(actualOsNotification.getOsNotificationPermissionSnapshot);

      await actualOsNotification.postOsNotification({ title: 'Task finished', body: 'Weekly report ready' });
      expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
      expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
      expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);

      render(<NotificationPermissionRow />);
      await screen.findByText('Off in macOS');
      expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);

      getNativeDesktopPermissionStatus.mockResolvedValue({
        platform: 'macos',
        permissions: [{ kind: 'notifications', status: 'granted' }],
      });
      document.dispatchEvent(new Event('visibilitychange'));

      expect(await screen.findByText('On')).toBeTruthy();
      await waitFor(() => {
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
      });
    } finally {
      warn.mockRestore();
      focusSpy.mockRestore();
      useToastStore.setState({ toasts: [] });
      useNotificationEnvFaultStore.getState().resetForTest();
      Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
      Reflect.deleteProperty(window, 'domainAPI');
      if (originalHiddenDescriptor) {
        Object.defineProperty(document, 'hidden', originalHiddenDescriptor);
      } else {
        Reflect.deleteProperty(document, 'hidden');
      }
    }
  });

  it.each(['windows', null])('renders nothing when the native platform is %s', async (platform) => {
    getOsNotificationPermissionSnapshot.mockResolvedValue(permissionSnapshot('unknown', platform));
    const { container } = render(<NotificationPermissionRow />);

    await waitFor(() => expect(getOsNotificationPermissionSnapshot).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
    expect(openNativeDesktopSystemSettings).not.toHaveBeenCalled();
  });

  it('handles a rejected system-settings invocation without an unhandled rejection', async () => {
    openNativeDesktopSystemSettings.mockRejectedValue(new Error('settings unavailable'));
    render(<NotificationPermissionRow />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open system settings' }));

    expect((await screen.findByRole('alert')).textContent)
      .toBe('Unable to open System Settings. Open Notifications manually.');
  });
});
