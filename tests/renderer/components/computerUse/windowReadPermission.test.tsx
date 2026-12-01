// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalOpsPage } from '../../../../src/renderer/components/features/localOps/LocalOpsPage';
import { useAppStore } from '../../../../src/renderer/stores/appStore';
import { setComputerUseSnapshot } from '../../../../src/renderer/stores/computerUseStore';

vi.mock('../../../../src/renderer/hooks/useMcpServerStates', () => ({
  useMcpServerStates: () => [{ config: { name: 'cua-driver', enabled: true } }],
}));
vi.mock('../../../../src/renderer/components/features/browser/BrowserSurfaceContent', () => ({
  BrowserSurfaceContent: () => null,
}));
vi.mock('../../../../src/renderer/services/nativeDesktop', () => {
  const snapshot = { capturedAtMs: Date.now(), appName: 'Finder', windowTitle: null };
  const state = {
    id: 'default-computer-surface',
    mode: 'background_ax',
    background: true,
    platform: 'darwin',
    ready: true,
    targetApp: 'Finder',
    approvedApps: [],
    deniedApps: [],
  };
  return {
    isNativeDesktopAvailable: () => true,
    getFrontmostDesktopContext: async () => snapshot,
    getNativeDesktopCapabilities: async () => null,
    getNativeDesktopCollectorStatus: async () => null,
    getNativeDesktopPermissionStatus: async () => null,
    listRecentNativeDesktopEvents: async () => [],
    openNativeDesktopSystemSettings: vi.fn(),
    readComputerSurfaceState: async () => ({ success: true, data: state }),
    observeComputerSurface: async () => ({ success: true, data: { snapshot, state } }),
    listComputerSurfaceElements: async () => ({
      success: true,
      data: { state, metadata: { elements: [], windowReadCode: 'system_events_not_granted' } },
    }),
  };
});

afterEach(() => {
  cleanup();
  setComputerUseSnapshot(null);
  useAppStore.getState().setLanguage('zh');
  useAppStore.getState().openLocalOpsPanel('browser');
});

it.each([
  ['zh', 'Neo 还没有读取窗口内容的权限。操作电脑前，Neo 会先征求你的同意。'],
  ['en', "Neo isn't allowed to read window contents yet. Neo will ask you before it operates your computer."],
] as const)('shows one localized window-read permission message in %s', async (language, message) => {
  useAppStore.getState().setLanguage(language);
  useAppStore.getState().openLocalOpsPanel('desktop');
  await act(async () => {
    render(<LocalOpsPage />);
  });

  expect(screen.getByText(message, { exact: true })).toBeTruthy();
  fireEvent.click(screen.getByTestId('computer-use-diagnostics-toggle'));

  const elementArea = screen.getByTestId('computer-use-element-area');
  expect(within(elementArea).getByText(message, { exact: true })).toBeTruthy();
  expect(elementArea.textContent).not.toMatch(/system_events_not_granted|listComputerSurfaceElements|0 elements/);
  expect(screen.getAllByText(message, { exact: true })).toHaveLength(1);
});
