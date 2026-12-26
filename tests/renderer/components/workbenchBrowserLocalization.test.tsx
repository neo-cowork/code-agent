// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  ComputerSurfaceState,
  NativeDesktopCapabilities,
  NativeDesktopCollectorStatus,
  NativePermissionSnapshot,
} from '../../../src/renderer/services/nativeDesktop';

const nativeMocks = vi.hoisted(() => ({
  isNativeDesktopAvailable: vi.fn(() => false),
  getNativeDesktopCapabilities: vi.fn<() => Promise<NativeDesktopCapabilities | null>>(async () => null),
  getNativeDesktopCollectorStatus: vi.fn<() => Promise<NativeDesktopCollectorStatus | null>>(async () => null),
  getNativeDesktopPermissionStatus: vi.fn<() => Promise<NativePermissionSnapshot | null>>(async () => null),
  getFrontmostDesktopContext: vi.fn(async () => null),
  listRecentNativeDesktopEvents: vi.fn(async () => []),
  getComputerSurfaceState: vi.fn<() => Promise<ComputerSurfaceState | null>>(async () => null),
  openNativeDesktopSystemSettings: vi.fn(async () => true),
  startNativeDesktopCollector: vi.fn<() => Promise<NativeDesktopCollectorStatus>>(async () => ({
    running: true,
    phase: 'phase-2',
    intervalSecs: 30,
    captureScreenshots: true,
    dedupeWindowSecs: 60,
    maxRecentEvents: 50,
    totalEventsWritten: 0,
  })),
}));

const ipcMocks = vi.hoisted(() => ({
  invokeDomain: vi.fn(async (_domain: string, action: string) => {
    if (action === 'getManagedBrowserSession') {
      return { running: false, tabCount: 0, activeTab: null };
    }
    if (action === 'listBrowserProfiles') {
      return [];
    }
    if (action === 'startBrowserRelay') {
      return {
        enabled: true,
        status: 'listening',
        requiresExplicitAuthorization: true,
        reason: 'Waiting for the Chrome extension to connect.',
        port: 23001,
        connectedTabCount: 0,
        attachedTabCount: 0,
      };
    }
    return {};
  }),
  on: vi.fn(() => () => undefined),
}));

vi.mock('../../../src/renderer/services/nativeDesktop', () => nativeMocks);
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: ipcMocks }));

import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import {
  useWorkbenchBrowserSession,
  type BrowserWorkbenchState,
} from '../../../src/renderer/hooks/useWorkbenchBrowserSession';
import { buildBrowserSessionIntentSnapshot } from '../../../src/renderer/utils/browserExecutionIntent';
import { BrowserSurfaceContent } from '../../../src/renderer/components/features/browser/BrowserSurfaceContent';
import { formatSurfaceDuration } from '../../../src/renderer/components/features/surfaceExecution/surfaceExecutionPresentation';
import { CaptureCard } from '../../../src/renderer/components/features/capture/CaptureCard';
import type { CaptureItem } from '../../../src/shared/contract/capture';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

type HookApi = ReturnType<typeof useWorkbenchBrowserSession>;
let latestSession: HookApi | null = null;

function SessionProbe() {
  latestSession = useWorkbenchBrowserSession();
  return <div data-testid="probe">{latestSession.blockedDetail ?? 'ready'}</div>;
}

beforeEach(() => {
  latestSession = null;
  vi.clearAllMocks();
  nativeMocks.isNativeDesktopAvailable.mockReturnValue(false);
  nativeMocks.getNativeDesktopCapabilities.mockResolvedValue(null);
  nativeMocks.getNativeDesktopCollectorStatus.mockResolvedValue(null);
  nativeMocks.getNativeDesktopPermissionStatus.mockResolvedValue(null);
  nativeMocks.getFrontmostDesktopContext.mockResolvedValue(null);
  nativeMocks.listRecentNativeDesktopEvents.mockResolvedValue([]);
  nativeMocks.getComputerSurfaceState.mockResolvedValue(null);
  ipcMocks.invokeDomain.mockImplementation(async (_domain: string, action: string) => {
    if (action === 'getManagedBrowserSession') {
      return { running: false, tabCount: 0, activeTab: null };
    }
    if (action === 'listBrowserProfiles') {
      return [];
    }
    return {};
  });
  useAppStore.setState({ language: 'zh' });
  useComposerStore.setState({ browserSessionMode: 'none' });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  useComposerStore.setState({ browserSessionMode: 'none' });
});

describe('Acceptance ③: model input snapshot stays byte-identical across UI languages', () => {
  it('managed not running: snapshot matches base zh bytes in zh and en while UI text is CJK-free in en', async () => {
    useComposerStore.setState({ browserSessionMode: 'managed' });
    useAppStore.setState({ language: 'zh' });
    render(<SessionProbe />);
    await waitFor(() => expect(latestSession?.blocked).toBe(true));

    const zhState = latestSession as BrowserWorkbenchState;
    const zhSnapshot = buildBrowserSessionIntentSnapshot({ mode: 'managed', browserSession: zhState });
    expect(zhSnapshot.ready).toBe(false);
    expect(zhSnapshot.blockedDetail).toBe(
      '托管浏览器还没启动，本轮如果走 browser_action / computer_use 的智能浏览器路径会直接失败。',
    );
    expect(zhSnapshot.blockedHint).toBe(
      '先启动托管浏览器；如果你是想借当前桌面上的浏览器标签页，改选 Desktop。',
    );

    await act(async () => useAppStore.setState({ language: 'en' }));
    const enState = latestSession as BrowserWorkbenchState;
    const enSnapshot = buildBrowserSessionIntentSnapshot({ mode: 'managed', browserSession: enState });

    expect(enSnapshot).toEqual(zhSnapshot);
    expect(enState.blockedDetail).not.toMatch(CJK);
    expect(enState.blockedHint).not.toMatch(CJK);
    for (const action of enState.repairActions) expect(action.label).not.toMatch(CJK);
  });

  it('web runtime desktop mode: snapshot matches base zh bytes in zh and en while UI text is CJK-free in en', async () => {
    nativeMocks.isNativeDesktopAvailable.mockReturnValue(false);
    useComposerStore.setState({ browserSessionMode: 'desktop' });
    useAppStore.setState({ language: 'zh' });
    render(<SessionProbe />);
    await waitFor(() => expect(latestSession?.blocked).toBe(true));

    const zhSnapshot = buildBrowserSessionIntentSnapshot({
      mode: 'desktop',
      browserSession: latestSession as BrowserWorkbenchState,
    });
    expect(zhSnapshot.blockedDetail).toBe('当前桌面浏览器上下文未就绪：当前不是桌面 runtime。');
    expect(zhSnapshot.blockedHint).toBe(
      '先确认权限并启动采集；权限未确认时不会后台自动探测，点击检查/授权入口后再刷新。',
    );

    await act(async () => useAppStore.setState({ language: 'en' }));
    const enState = latestSession as BrowserWorkbenchState;
    const enSnapshot = buildBrowserSessionIntentSnapshot({ mode: 'desktop', browserSession: enState });

    expect(enSnapshot).toEqual(zhSnapshot);
    expect(enState.blockedDetail).not.toMatch(CJK);
    expect(enState.blockedHint).not.toMatch(CJK);
    for (const item of enState.readinessItems) {
      expect(item.label).not.toMatch(CJK);
      expect(item.value).not.toMatch(CJK);
      if (item.detail) expect(item.detail).not.toMatch(CJK);
    }
    for (const action of enState.repairActions) expect(action.label).not.toMatch(CJK);
  });

  it('desktop with several missing permissions: snapshot matches base zh bytes in zh and en', async () => {
    nativeMocks.isNativeDesktopAvailable.mockReturnValue(true);
    nativeMocks.getNativeDesktopCapabilities.mockResolvedValue({
      platform: 'darwin',
      supportsScreenCapture: true,
      supportsPermissionChecks: true,
      supportsFrontmostContext: true,
      supportsBrowserContext: false,
      supportsSystemSettingsLinks: true,
      supportsBackgroundCollection: true,
      phase: 'phase-2',
    });
    nativeMocks.getNativeDesktopCollectorStatus.mockResolvedValue({
      running: false,
      phase: 'phase-2',
      intervalSecs: 30,
      captureScreenshots: true,
      dedupeWindowSecs: 60,
      maxRecentEvents: 50,
      totalEventsWritten: 0,
    });
    nativeMocks.getNativeDesktopPermissionStatus.mockResolvedValue({
      schemaVersion: 1,
      platform: 'darwin',
      checkedAtMs: Date.now(),
      bundleId: 'com.neo.test',
      permissions: [
        { kind: 'screenCapture', label: 'Screen Capture', status: 'denied', required: true },
        { kind: 'accessibility', label: 'Accessibility', status: 'needs_restart', required: true },
      ],
      summary: { granted: 0, denied: 1, needsRestart: 1, wrongBundleId: 0, unknown: 0, unsupported: 0 },
    });

    useComposerStore.setState({ browserSessionMode: 'desktop' });
    useAppStore.setState({ language: 'zh' });
    render(<SessionProbe />);
    await waitFor(() => expect(latestSession?.blocked).toBe(true));
    await act(async () => { await latestSession?.probePermissions(); });

    const zhSnapshot = buildBrowserSessionIntentSnapshot({
      mode: 'desktop',
      browserSession: latestSession as BrowserWorkbenchState,
    });
    expect(zhSnapshot.blockedDetail).toBe(
      '当前桌面浏览器上下文未就绪：browser context 不支持、屏幕录制未授权、辅助功能需重启、collector 未启动。',
    );
    expect(zhSnapshot.blockedHint).toBe(
      '先确认权限并启动采集；权限未确认时不会后台自动探测，点击检查/授权入口后再刷新。',
    );

    await act(async () => useAppStore.setState({ language: 'en' }));
    const enState = latestSession as BrowserWorkbenchState;
    const enSnapshot = buildBrowserSessionIntentSnapshot({ mode: 'desktop', browserSession: enState });

    expect(enSnapshot).toEqual(zhSnapshot);
    expect(enState.blockedDetail).not.toMatch(CJK);
    expect(enState.blockedHint).not.toMatch(CJK);
    expect(enState.blockedDetail).toContain('Screen Recording is not granted');
    expect(enState.blockedDetail).toContain('Accessibility needs a restart');
  });
});

describe('Acceptance ④: language switch on notices/errors, permission states, relative times and durations', () => {
  it('switches a mounted BrowserSurfaceContent notice when language changes', async () => {
    useAppStore.setState({ language: 'en' });
    render(<BrowserSurfaceContent />);

    const startBtn = await screen.findByRole('button', { name: 'Start Relay' });
    await act(async () => { fireEvent.click(startBtn); });

    const noticeEl = await screen.findByText('Local Chrome Relay started.');
    expect(noticeEl.textContent).not.toMatch(CJK);

    await act(async () => useAppStore.setState({ language: 'zh' }));
    expect(await screen.findByText('本机 Chrome Relay 已启动。')).toBeTruthy();

    await act(async () => useAppStore.setState({ language: 'en' }));
    expect(await screen.findByText('Local Chrome Relay started.')).toBeTruthy();
  });

  it('switches a mounted BrowserSurfaceContent local error when language changes, while preserving host errors', async () => {
    ipcMocks.invokeDomain.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'getManagedBrowserSession') return { running: false, tabCount: 0, activeTab: null };
      if (action === 'listBrowserProfiles') return [];
      if (action === 'startBrowserRelay') throw 'non-error-object';
      if (action === 'clearManagedBrowserCookies') throw new Error('Host raw failure 42');
      return {};
    });

    useAppStore.setState({ language: 'en' });
    render(<BrowserSurfaceContent />);

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Start Relay' }));
    });
    expect(await screen.findByText('Action failed')).toBeTruthy();

    await act(async () => useAppStore.setState({ language: 'zh' }));
    expect(await screen.findByText('操作失败')).toBeTruthy();

    // Host-returned error message stays verbatim across language switch
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: '清除托管 Cookie' }));
    });
    expect(await screen.findByText('Host raw failure 42')).toBeTruthy();
    await act(async () => useAppStore.setState({ language: 'en' }));
    expect(await screen.findByText('Host raw failure 42')).toBeTruthy();
  });

  it('formats all 6 known permission states, unexpected status, and not probed in both zh and en', async () => {
    nativeMocks.isNativeDesktopAvailable.mockReturnValue(true);
    useComposerStore.setState({ browserSessionMode: 'desktop' });

    const cases: Array<[string | null, string, string]> = [
      [null, '未探测', 'Not probed'],
      ['granted', '已授权', 'Granted'],
      ['denied', '未授权', 'Not granted'],
      ['needs_restart', '需重启', 'Restart needed'],
      ['wrong_bundle_id', 'Bundle 不匹配', 'Bundle mismatch'],
      ['unsupported', '不支持', 'Unsupported'],
      ['unknown', '未确认', 'Unconfirmed'],
      ['unexpected_future_status', '未确认', 'Unconfirmed'],
    ];

    render(<SessionProbe />);

    for (const [status, expectedZh, expectedEn] of cases) {
      nativeMocks.getNativeDesktopPermissionStatus.mockResolvedValue(
        status === null
          ? null
          : {
              schemaVersion: 1,
              platform: 'darwin',
              checkedAtMs: Date.now(),
              bundleId: 'com.neo.test',
              permissions: [
                {
                  kind: 'screenCapture',
                  label: 'Screen Capture',
                  status: status as never,
                  required: true,
                },
              ],
              summary: { granted: 0, denied: 0, needsRestart: 0, wrongBundleId: 0, unknown: 0, unsupported: 0 },
            },
      );
      await act(async () => { await latestSession?.probePermissions(); });

      await act(async () => useAppStore.setState({ language: 'zh' }));
      const zhItem = latestSession?.readinessItems.find((i) => i.key === 'screenCapture');
      expect(zhItem?.value, `zh status=${String(status)}`).toBe(expectedZh);

      await act(async () => useAppStore.setState({ language: 'en' }));
      const enItem = latestSession?.readinessItems.find((i) => i.key === 'screenCapture');
      expect(enItem?.value, `en status=${String(status)}`).toBe(expectedEn);
      expect(enItem?.value).not.toMatch(CJK);
      if (enItem?.detail) expect(enItem.detail).not.toMatch(CJK);
    }
  });

  it('formats relative times and durations with counts 1 and 2 in both zh and en', () => {
    expect(formatSurfaceDuration(1_000, 'zh')).toBe('1 秒');
    expect(formatSurfaceDuration(2_000, 'zh')).toBe('2 秒');
    expect(formatSurfaceDuration(60_000, 'zh')).toBe('1 分钟');
    expect(formatSurfaceDuration(120_000, 'zh')).toBe('2 分钟');
    expect(formatSurfaceDuration(3_660_000, 'zh')).toBe('1 小时 1 分钟');
    expect(formatSurfaceDuration(7_320_000, 'zh')).toBe('2 小时 2 分钟');

    expect(formatSurfaceDuration(1_000, 'en')).toBe('1s');
    expect(formatSurfaceDuration(2_000, 'en')).toBe('2s');
    expect(formatSurfaceDuration(60_000, 'en')).toBe('1m');
    expect(formatSurfaceDuration(120_000, 'en')).toBe('2m');
    expect(formatSurfaceDuration(3_660_000, 'en')).toBe('1h 1m');
    expect(formatSurfaceDuration(7_320_000, 'en')).toBe('2h 2m');

    const now = 1_750_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const renderRel = (ageMs: number, language: 'zh' | 'en'): string => {
        useAppStore.setState({ language });
        const item: CaptureItem = {
          id: 'cap-1',
          title: 'Note',
          content: 'Body',
          source: 'manual',
          tags: [],
          metadata: {},
          createdAt: now - ageMs,
          updatedAt: now - ageMs,
        };
        const { container, unmount } = render(
          <CaptureCard item={item} isSelected={false} onSelect={() => undefined} onDelete={() => undefined} />,
        );
        const text = container.textContent ?? '';
        unmount();
        return text;
      };

      expect(renderRel(10_000, 'zh')).toContain('刚刚');
      expect(renderRel(60_000, 'zh')).toContain('1分钟前');
      expect(renderRel(120_000, 'zh')).toContain('2分钟前');
      expect(renderRel(3_600_000, 'zh')).toContain('1小时前');
      expect(renderRel(7_200_000, 'zh')).toContain('2小时前');
      expect(renderRel(86_400_000, 'zh')).toContain('1天前');
      expect(renderRel(172_800_000, 'zh')).toContain('2天前');
      expect(renderRel(30 * 86_400_000, 'zh')).toContain('1月前');
      expect(renderRel(60 * 86_400_000, 'zh')).toContain('2月前');

      expect(renderRel(10_000, 'en')).toContain('Just now');
      expect(renderRel(60_000, 'en')).toContain('1 minute ago');
      expect(renderRel(120_000, 'en')).toContain('2 minutes ago');
      expect(renderRel(3_600_000, 'en')).toContain('1 hour ago');
      expect(renderRel(7_200_000, 'en')).toContain('2 hours ago');
      expect(renderRel(86_400_000, 'en')).toContain('1 day ago');
      expect(renderRel(172_800_000, 'en')).toContain('2 days ago');
      expect(renderRel(30 * 86_400_000, 'en')).toContain('1 month ago');
      expect(renderRel(60 * 86_400_000, 'en')).toContain('2 months ago');
    } finally {
      nowSpy.mockRestore();
    }
  });
});
