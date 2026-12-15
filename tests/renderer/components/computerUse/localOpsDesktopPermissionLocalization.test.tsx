// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativePermissionSnapshot, NativePermissionState } from '../../../../src/shared/contract/nativeDesktop';
import type {
  ComputerSurfaceState,
  FrontmostContextSnapshot,
  NativeDesktopCapabilities,
  NativeDesktopCollectorStatus,
} from '../../../../src/renderer/services/nativeDesktop';
import { LocalOpsPage } from '../../../../src/renderer/components/features/localOps/LocalOpsPage';
import { useAppStore } from '../../../../src/renderer/stores/appStore';
import {
  consumeComputerUseSystemSettingsRefresh,
  isComputerUseSystemSettingsRefreshPending,
  setComputerUseSnapshot,
} from '../../../../src/renderer/stores/computerUseStore';

const CJK = /[㐀-䶿一-鿿豈-﫿]/u;
const FORBIDDEN_ZH_DEFAULT_TERMS = /Accessibility|Screen Recording|Automation|AXIsProcessTrusted/;
const NATIVE_ACCESSIBILITY_DETAIL = 'AXIsProcessTrusted() returned false. Enable in System Settings.';
const NATIVE_SCREEN_CAPTURE_DETAIL = 'Screen Capture permission not granted.';

const ZH_ACCESSIBILITY_DENIED_DETAIL =
  '辅助功能尚未授权，窗口截图、界面内容或浏览器信息的读取会失败。请在系统设置中开启后回到这里。';
const ZH_ACCESSIBILITY_UNCONFIRMED_DETAIL =
  '辅助功能状态未确认，窗口截图、界面内容或浏览器信息的读取可能失败。';
const EN_ACCESSIBILITY_DENIED_DETAIL =
  'Accessibility is not granted, so reading window screenshots, on-screen content or browser info will fail. Enable it in System Settings, then come back here.';

const mockState = vi.hoisted(() => ({
  permissionStatus: 'denied' as NativePermissionState,
  tauriInvoke: vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => true),
}));

function buildPermissionSnapshot(status: NativePermissionState): NativePermissionSnapshot {
  const isGranted = status === 'granted';
  return {
    schemaVersion: 1,
    platform: 'darwin',
    checkedAtMs: Date.now(),
    bundleId: 'com.agent-neo.desktop.dev',
    permissions: [
      {
        kind: 'accessibility',
        label: 'Accessibility',
        status,
        required: true,
        detail: isGranted ? null : NATIVE_ACCESSIBILITY_DETAIL,
      },
      {
        kind: 'screenCapture',
        label: 'Screen Recording',
        status,
        required: false,
        detail: isGranted ? null : NATIVE_SCREEN_CAPTURE_DETAIL,
      },
    ],
    summary: {
      granted: isGranted ? 2 : 0,
      denied: isGranted ? 0 : 2,
      needsRestart: 0,
      wrongBundleId: 0,
      unknown: 0,
      unsupported: 0,
    },
  };
}

const frontmostSnapshot: FrontmostContextSnapshot = {
  platform: 'darwin',
  capturedAtMs: Date.now(),
  appName: 'Finder',
  windowTitle: 'Desktop',
};

const capabilitiesFixture: NativeDesktopCapabilities = {
  platform: 'darwin',
  supportsScreenCapture: true,
  supportsPermissionChecks: true,
  supportsFrontmostContext: true,
  supportsBrowserContext: true,
  supportsSystemSettingsLinks: true,
  supportsBackgroundCollection: true,
  phase: 'phase-2',
};

const collectorFixture: NativeDesktopCollectorStatus = {
  running: true,
  phase: 'phase-2',
  intervalSecs: 30,
  captureScreenshots: false,
  dedupeWindowSecs: 10,
  maxRecentEvents: 40,
  totalEventsWritten: 0,
};

const surfaceFixture: ComputerSurfaceState = {
  id: 'default-computer-surface',
  mode: 'background_ax',
  background: true,
  platform: 'darwin',
  ready: true,
  approvalScope: 'session_app',
  targetApp: 'Finder',
  approvedApps: [],
  deniedApps: [],
  lastAction: null,
  lastSnapshot: null,
  failureKind: null,
  blockingReasons: [],
  evidenceSummary: [],
  axQuality: null,
};

vi.mock('../../../../src/renderer/hooks/useMcpServerStates', () => ({
  useMcpServerStates: () => [{ config: { name: 'cua-driver', enabled: true } }],
}));

vi.mock('../../../../src/renderer/components/features/browser/BrowserSurfaceContent', () => ({
  BrowserSurfaceContent: () => null,
}));

vi.mock('../../../../src/renderer/services/nativeDesktop', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/renderer/services/nativeDesktop')>();
  return {
    ...actual,
    getFrontmostDesktopContext: vi.fn(async () => frontmostSnapshot),
    getNativeDesktopCapabilities: vi.fn(async () => capabilitiesFixture),
    getNativeDesktopCollectorStatus: vi.fn(async () => collectorFixture),
    getNativeDesktopPermissionStatus: vi.fn(async () => buildPermissionSnapshot(mockState.permissionStatus)),
    listRecentNativeDesktopEvents: vi.fn(async () => []),
    openNativeDesktopSystemSettings: vi.fn((kind: Parameters<typeof actual.openNativeDesktopSystemSettings>[0]) =>
      actual.openNativeDesktopSystemSettings(kind),
    ),
    readComputerSurfaceState: vi.fn(async () => ({ success: true, data: surfaceFixture })),
    observeComputerSurface: vi.fn(async () => ({
      success: true,
      data: {
        snapshot: {
          platform: 'darwin',
          capturedAtMs: Date.now(),
          appName: 'Finder',
          windowTitle: 'Desktop',
        },
        state: surfaceFixture,
      },
    })),
    listComputerSurfaceElements: vi.fn(async () => ({
      success: true,
      data: {
        state: surfaceFixture,
        metadata: {
          elementCount: 1,
          elements: [{ role: 'AXButton', name: 'Open', axPath: 'window/0/button/1', enabled: true }],
        },
      },
    })),
  };
});

import { openNativeDesktopSystemSettings } from '../../../../src/renderer/services/nativeDesktop';

function getPermissionRowCard(name: string, badge: string): HTMLElement {
  const labelSpan = screen.getByText(
    (_, element) => element?.tagName === 'SPAN' && element.textContent === `${name} ${badge}`,
  );
  const rowCard = labelSpan.closest('div.rounded-lg');
  if (!rowCard || !(rowCard instanceof HTMLElement)) {
    throw new Error(`Permission row card not found for ${name} ${badge}`);
  }
  return rowCard;
}

function getFailureSection(headingName: string): HTMLElement {
  const heading = screen.getByRole('heading', { name: headingName });
  const section = heading.closest('section');
  if (!section) {
    throw new Error(`Failure section not found for ${headingName}`);
  }
  return section;
}

async function renderDesktopLocalOpsPage(language: 'zh' | 'en', expectedPermissionsHeading: string): Promise<HTMLElement> {
  useAppStore.getState().setLanguage(language);
  useAppStore.getState().openLocalOpsPanel('desktop');
  await act(async () => {
    render(<LocalOpsPage />);
  });
  const page = screen.getByTestId('local-ops-page');
  const content = screen.getByTestId('computer-use-content');
  await waitFor(() => {
    expect(content.textContent).toContain(expectedPermissionsHeading);
  });
  // Confirm diagnostics remains collapsed so assertions examine the default view.
  expect(screen.queryByTestId('computer-use-diagnostics')).toBeNull();
  return page;
}

beforeEach(() => {
  mockState.permissionStatus = 'denied';
  mockState.tauriInvoke.mockClear();
  mockState.tauriInvoke.mockResolvedValue(true);
  vi.mocked(openNativeDesktopSystemSettings).mockClear();
  window.__TAURI_INTERNALS__ = {
    invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
      mockState.tauriInvoke(cmd, args) as Promise<T>,
    metadata: {
      currentWebview: { windowLabel: 'main', label: 'main' },
      currentWindow: { label: 'main' },
    },
  };
  consumeComputerUseSystemSettingsRefresh();
  setComputerUseSnapshot(null);
});

afterEach(() => {
  cleanup();
  consumeComputerUseSystemSettingsRefresh();
  setComputerUseSnapshot(null);
  delete window.__TAURI_INTERNALS__;
  useAppStore.getState().setLanguage('zh');
  useAppStore.getState().openLocalOpsPanel('browser');
});

describe('LocalOpsPage > Desktop permission localization (zh)', () => {
  it('renders localized denied Accessibility row, denied failure card, and Screen Recording optional state with no English permission leaks', async () => {
    const page = await renderDesktopLocalOpsPage('zh', '权限');

    const accessibilityRow = getPermissionRowCard('辅助功能', '必需');
    expect(within(accessibilityRow).getByText('必需')).toBeTruthy();
    expect(within(accessibilityRow).getByText('未授权')).toBeTruthy();
    expect(within(accessibilityRow).getByRole('button', { name: '开启辅助功能权限' })).toBeTruthy();

    const screenRecordingRow = getPermissionRowCard('屏幕录制', '可选');
    expect(within(screenRecordingRow).getAllByText('可选')).toHaveLength(2);
    expect(screenRecordingRow.textContent).not.toContain('未授权');

    const failureSection = getFailureSection('失败原因解释');
    expect(failureSection.textContent).toContain('辅助功能未授权');
    expect(failureSection.textContent).toContain(ZH_ACCESSIBILITY_DENIED_DETAIL);
    expect(failureSection.textContent).not.toContain(ZH_ACCESSIBILITY_UNCONFIRMED_DETAIL);
    expect(failureSection.textContent).not.toContain('状态未确认');
    expect(failureSection.textContent).toContain('屏幕录制可选');
    expect(failureSection.textContent).toContain('默认无需录屏权限。仅当需要截图辅助判断时再单独授权。');

    const defaultViewText = page.textContent ?? '';
    expect(defaultViewText).not.toMatch(FORBIDDEN_ZH_DEFAULT_TERMS);
    expect(defaultViewText).not.toContain(NATIVE_SCREEN_CAPTURE_DETAIL);
  });

  it('refreshes on window focus after clicking open Accessibility settings and flips both pills to 已授权', async () => {
    const page = await renderDesktopLocalOpsPage('zh', '权限');

    const openAccessibilityButton = screen.getByRole('button', { name: '开启辅助功能权限' });
    await act(async () => {
      fireEvent.click(openAccessibilityButton);
    });

    expect(openNativeDesktopSystemSettings).toHaveBeenCalledWith('accessibility');
    expect(mockState.tauriInvoke).toHaveBeenCalledWith('desktop_open_system_settings', {
      request: { kind: 'accessibility' },
    });
    expect(isComputerUseSystemSettingsRefreshPending()).toBe(true);

    mockState.permissionStatus = 'granted';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      const accessibilityRow = getPermissionRowCard('辅助功能', '必需');
      const screenRecordingRow = getPermissionRowCard('屏幕录制', '可选');
      expect(within(accessibilityRow).getByText('已授权')).toBeTruthy();
      expect(within(screenRecordingRow).getByText('已授权')).toBeTruthy();
    });

    expect(isComputerUseSystemSettingsRefreshPending()).toBe(false);
    expect(screen.queryByRole('button', { name: '开启辅助功能权限' })).toBeNull();
    expect(screen.queryByRole('button', { name: '开启录屏（可选）' })).toBeNull();

    const failureSection = getFailureSection('失败原因解释');
    expect(failureSection.textContent).not.toContain('辅助功能未授权');
    expect(failureSection.textContent).not.toContain(ZH_ACCESSIBILITY_DENIED_DETAIL);
    expect(failureSection.textContent).not.toContain('屏幕录制可选');

    const defaultViewText = page.textContent ?? '';
    expect(defaultViewText).not.toContain('未授权');
    expect(defaultViewText).not.toMatch(FORBIDDEN_ZH_DEFAULT_TERMS);
  });
});

describe('LocalOpsPage > Desktop permission localization (en)', () => {
  it('renders English denied Accessibility row, denied failure card, and Screen Recording optional state with no CJK characters', async () => {
    const page = await renderDesktopLocalOpsPage('en', 'Permissions');

    const accessibilityRow = getPermissionRowCard('Accessibility', 'Required');
    expect(within(accessibilityRow).getByText('Required')).toBeTruthy();
    expect(within(accessibilityRow).getByText('Not granted')).toBeTruthy();
    expect(within(accessibilityRow).getByRole('button', { name: 'Enable Accessibility' })).toBeTruthy();

    const screenRecordingRow = getPermissionRowCard('Screen Recording', 'Optional');
    expect(within(screenRecordingRow).getAllByText('Optional')).toHaveLength(2);
    expect(screenRecordingRow.textContent).not.toContain('Not granted');

    const failureSection = getFailureSection('Failure explanations');
    expect(failureSection.textContent).toContain('Accessibility not granted');
    expect(failureSection.textContent).toContain(EN_ACCESSIBILITY_DENIED_DETAIL);
    expect(failureSection.textContent).toContain('is not granted');
    expect(failureSection.textContent).not.toContain('status is unconfirmed');
    expect(failureSection.textContent).toContain('Screen Recording is optional');
    expect(failureSection.textContent).toContain('Not needed by default; grant it only when screenshots help Neo decide.');

    const defaultViewText = page.textContent ?? '';
    expect(defaultViewText).not.toContain('AXIsProcessTrusted');
    expect(defaultViewText).not.toMatch(CJK);
  });

  it('refreshes on window focus after clicking Enable Accessibility and flips both pills to Granted with no CJK characters', async () => {
    const page = await renderDesktopLocalOpsPage('en', 'Permissions');

    const openAccessibilityButton = screen.getByRole('button', { name: 'Enable Accessibility' });
    await act(async () => {
      fireEvent.click(openAccessibilityButton);
    });

    expect(openNativeDesktopSystemSettings).toHaveBeenCalledWith('accessibility');
    expect(mockState.tauriInvoke).toHaveBeenCalledWith('desktop_open_system_settings', {
      request: { kind: 'accessibility' },
    });
    expect(isComputerUseSystemSettingsRefreshPending()).toBe(true);

    mockState.permissionStatus = 'granted';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      const accessibilityRow = getPermissionRowCard('Accessibility', 'Required');
      const screenRecordingRow = getPermissionRowCard('Screen Recording', 'Optional');
      expect(within(accessibilityRow).getByText('Granted')).toBeTruthy();
      expect(within(screenRecordingRow).getByText('Granted')).toBeTruthy();
    });

    expect(isComputerUseSystemSettingsRefreshPending()).toBe(false);
    expect(screen.queryByRole('button', { name: 'Enable Accessibility' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enable Screen Recording (optional)' })).toBeNull();

    const failureSection = getFailureSection('Failure explanations');
    expect(failureSection.textContent).not.toContain('Accessibility not granted');
    expect(failureSection.textContent).not.toContain('is not granted');
    expect(failureSection.textContent).not.toContain('Screen Recording is optional');

    const defaultViewText = page.textContent ?? '';
    expect(defaultViewText).not.toContain('Not granted');
    expect(defaultViewText).not.toMatch(CJK);
  });
});
