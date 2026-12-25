// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstalledCapabilityPackage } from '../../../src/shared/contract/capabilityPackage';
import {
  PLUGIN_UI_ERROR_CODES,
  PluginUiLoadError,
} from '../../../src/renderer/i18n/pluginUiErrors';
import { CapabilityPackageCard } from '../../../src/renderer/components/features/settings/tabs/CapabilityPackageCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';

function failedUiPlugin(error: string): InstalledCapabilityPackage {
  return {
    id: 'reading-list',
    name: 'Reading list',
    version: '1.0.0',
    description: 'Save reading links',
    permissions: [],
    state: 'error',
    surface: 'ui',
    toolNames: [],
    error,
  };
}

const callbacks = {
  onInstall: vi.fn(),
  onUninstall: vi.fn(),
  onReinstall: vi.fn(),
  onRunVersion: vi.fn(),
};

const CODE_TO_LEGACY_ZH: ReadonlyArray<readonly [string, string]> = [
  [PLUGIN_UI_ERROR_CODES.UNSUPPORTED_SLOT, '这个插件申请了当前版本不支持的显示位置，请重新安装'],
  [PLUGIN_UI_ERROR_CODES.MISSING_ASSETS, '这个插件缺少界面文件，请重新安装'],
  [PLUGIN_UI_ERROR_CODES.SDK_VERSION_MISMATCH, '这个插件的界面版本与当前应用不匹配，请重新安装'],
  [PLUGIN_UI_ERROR_CODES.UNSIGNED_MAIN_SURFACE, '这个插件的来源未经验证，不能出现在产品主界面中'],
  [PLUGIN_UI_ERROR_CODES.UNAUTHORIZED_SLOT, '这个插件尝试出现在没有获准的显示位置，已停止装载'],
  [PLUGIN_UI_ERROR_CODES.MISSING_ENTRY, '这个插件没有提供可装载的界面入口'],
  [PLUGIN_UI_ERROR_CODES.INVALID_ACTIVATE_RETURN, '这个插件没有按约定接入应用，已停止装载'],
  [PLUGIN_UI_ERROR_CODES.LOAD_CANCELLED, '插件界面装载已取消'],
  [PLUGIN_UI_ERROR_CODES.ASSET_LOAD_FAILED, '插件界面文件加载失败'],
  [
    PLUGIN_UI_ERROR_CODES.ACTIVATE_RETURNED_ELEMENT,
    '插件 activate() 不能返回 React 元素或组件；界面只能通过 slots.register 注册',
  ],
  [
    new PluginUiLoadError(PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS, {
      label: 'Slot component settings.section',
      reason: 'window',
    }).message,
    'Slot component settings.section cannot access window; 插件界面只能使用宿主提供的座位与 props',
  ],
];

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('CapabilityPackageCard plugin UI error localization', () => {
  it.each(CODE_TO_LEGACY_ZH)('renders code %s as the exact legacy zh sentence and as CJK-free English', (code, expectedZh) => {
    useAppStore.setState({ language: 'zh' });
    const { rerender } = render(
      <CapabilityPackageCard
        plugin={failedUiPlugin(code)}
        busyKey={null}
        packageBusy={false}
        {...callbacks}
      />,
    );
    expect(screen.getByText(`这个插件没能启动：${expectedZh}`)).toBeTruthy();

    useAppStore.setState({ language: 'en' });
    rerender(
      <CapabilityPackageCard
        plugin={failedUiPlugin(code)}
        busyKey={null}
        packageBusy={false}
        {...callbacks}
      />,
    );
    const notice = screen.getByText(/^This plugin could not start: /);
    expect(notice.textContent).not.toMatch(/[\u4e00-\u9fff]/u);
    expect(notice.textContent).not.toContain(code);
  });

  it('maps saved legacy Chinese sentences (including host version-mismatch and DOM guard) to English in en UI', () => {
    useAppStore.setState({ language: 'en' });
    const { rerender } = render(
      <CapabilityPackageCard
        plugin={failedUiPlugin('这个插件的界面版本与当前应用不匹配，请重新安装')}
        busyKey={null}
        packageBusy={false}
        {...callbacks}
      />,
    );
    expect(
      screen.getByText(
        'This plugin could not start: This plugin’s interface version does not match the current app. Please reinstall it.',
      ),
    ).toBeTruthy();

    rerender(
      <CapabilityPackageCard
        plugin={failedUiPlugin('Plugin demo activate() cannot access window; 插件界面只能使用宿主提供的座位与 props')}
        busyKey={null}
        packageBusy={false}
        {...callbacks}
      />,
    );
    expect(
      screen.getByText(
        'This plugin could not start: Plugin demo activate() cannot access window; plugin interfaces may only use host-provided slots and props.',
      ),
    ).toBeTruthy();
  });

  it('prints unknown error messages unchanged in both languages', () => {
    const unknown = 'Unexpected custom backend diagnostic 503';
    useAppStore.setState({ language: 'zh' });
    const { rerender } = render(
      <CapabilityPackageCard
        plugin={failedUiPlugin(unknown)}
        busyKey={null}
        packageBusy={false}
        {...callbacks}
      />,
    );
    expect(screen.getByText(`这个插件没能启动：${unknown}`)).toBeTruthy();

    useAppStore.setState({ language: 'en' });
    rerender(
      <CapabilityPackageCard
        plugin={failedUiPlugin(unknown)}
        busyKey={null}
        packageBusy={false}
        {...callbacks}
      />,
    );
    expect(screen.getByText(`This plugin could not start: ${unknown}`)).toBeTruthy();
  });
});
