// @vitest-environment jsdom
// ============================================================================
// 设置搜索只给设置页真实存在的 tab（N-FIX-SETTINGS-SEARCH-SCREENMEM-WEB-FALLBACK）：
//   web 壳没有「屏幕记忆」「更新」tab → 搜「屏幕记忆」「检查更新」不出对应结果项；
//   桌面壳（isTauriMode=true）搜到「屏幕记忆」，点击落在屏幕记忆页（标题=侧栏标签）。
// visibleTabs 来自渲染中的 buildSettingsTabGroups 输出本身，不另抄一份平台判定。
// mock 面与 settingsModal.advancedGroup.test.tsx 同款，另加 platform 开关与
// ScreenMemorySettings / KeybindingsSettings 桩（SettingsSearch 保持真身）。
// 放 tests/renderer/ 根级（不随 components/ 目录）让串行自查门按文件粒度跑它——
// components/ 目录整跑在共享机上超 30 分钟硬顶（mq-gate vitest_roots 规则）。
// ============================================================================
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ tauri: false, web: false }));
vi.mock('../../src/renderer/utils/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/utils/platform')>()),
  isWebMode: () => platform.web,
  isDesktopShellMode: () => !platform.web,
  isTauriMode: () => platform.tauri,
}));

vi.mock('../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../../src/renderer/slots/productSlotHosts', () => ({
  SettingsSectionSlotHost: () => null,
}));

vi.mock('../../src/renderer/components/UpdateNotification', () => ({
  UpdateNotification: () => null,
}));

vi.mock('../../src/renderer/components/composites/ConfirmDialog', () => ({
  ConfirmDialog: () => null,
}));

vi.mock('../../src/renderer/components/features/settings/tabs/ModelSettings', () => ({
  ModelSettings: () => <div data-testid="stub-model-settings" />,
}));

vi.mock('../../src/renderer/components/features/settings/tabs/ScreenMemorySettings', () => ({
  ScreenMemorySettings: () => <div data-testid="stub-screen-memory-settings" />,
}));

vi.mock('../../src/renderer/components/features/settings/tabs/KeybindingsSettings', () => ({
  KeybindingsSettings: () => <div data-testid="stub-keybindings-settings" />,
}));

import { zh } from '../../src/renderer/i18n/zh';
import { SettingsModal } from '../../src/renderer/components/features/settings/SettingsModal';
import { useAppStore } from '../../src/renderer/stores/appStore';

const SCREEN_MEMORY_TAB_LABEL = zh.settings.tabs.openchronicle; // 「屏幕记忆」
const SCREEN_MEMORY_ENTRY_LABEL = zh.settings.searchIndex.automaticScreenMemory; // 「自动屏幕记忆」
const UPDATE_TAB_LABEL = zh.settings.tabs.update; // 「更新」
const UPDATE_ENTRY_LABEL = zh.settings.searchIndex.checkForUpdates; // 「检查更新」
const KEYBINDINGS_TAB_LABEL = zh.settings.tabs.keybindings; // 「快捷键」

function paneTitle(): string {
  return document.getElementById('settings-page-title')?.textContent ?? '';
}

async function typeSearch(query: string): Promise<HTMLElement> {
  const input = await screen.findByPlaceholderText(zh.settings.searchPlaceholder);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: query } });
  return input;
}

/** 只取搜索结果下拉里的按钮（与搜索框同一个 .relative 容器内） */
function resultButtons(input: HTMLElement): HTMLElement[] {
  return screen
    .getAllByRole('button')
    .filter((button) => button.closest('.relative')?.contains(input));
}

beforeEach(() => {
  platform.tauri = false;
  platform.web = false;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  Element.prototype.scrollIntoView = vi.fn();
  useAppStore.setState({ language: 'zh', settingsInitialTab: null });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ settingsInitialTab: null });
});

describe('设置搜索与设置页实际展示的 tab 同一条规则', () => {
  it('桌面壳（isTauriMode=true）：搜「屏幕记忆」出结果，点击落在屏幕记忆页且标题正确', async () => {
    platform.tauri = true;
    render(<SettingsModal />);
    await screen.findByTestId('stub-model-settings'); // 默认 tab 先就位

    const input = await typeSearch('屏幕记忆');
    const result = resultButtons(input).find((button) =>
      button.textContent?.includes(SCREEN_MEMORY_ENTRY_LABEL));
    expect(result, '桌面壳应搜到「屏幕记忆」结果项').toBeTruthy();

    fireEvent.click(result!);

    await screen.findByTestId('stub-screen-memory-settings');
    expect(paneTitle()).toBe(SCREEN_MEMORY_TAB_LABEL);
  });

  it('web 壳：搜「屏幕记忆」「检查更新」不出对应结果项，搜「快捷键」正常跳页', async () => {
    platform.web = true;
    render(<SettingsModal />);
    await screen.findByTestId('stub-model-settings');

    let input = await typeSearch('屏幕记忆');
    expect(
      resultButtons(input).filter((button) =>
        button.textContent?.includes(SCREEN_MEMORY_TAB_LABEL)
        || button.textContent?.includes(SCREEN_MEMORY_ENTRY_LABEL)),
      'web 壳不应搜到「屏幕记忆」结果项',
    ).toHaveLength(0);

    input = await typeSearch('检查更新');
    expect(
      resultButtons(input).filter((button) =>
        button.textContent?.includes(UPDATE_TAB_LABEL)
        || button.textContent?.includes(UPDATE_ENTRY_LABEL)),
      'web 壳不应搜到「检查更新」结果项',
    ).toHaveLength(0);

    // 可见 tab 的搜索仍正常工作：点「快捷键」落在快捷键页而不是默认页
    input = await typeSearch('快捷键');
    const keybindingsResult = resultButtons(input).find((button) =>
      button.textContent?.includes(zh.settings.searchIndex.keybindingsConfig));
    expect(keybindingsResult, 'web 壳应搜到「快捷键」结果项').toBeTruthy();
    fireEvent.click(keybindingsResult!);

    await screen.findByTestId('stub-keybindings-settings');
    expect(paneTitle()).toBe(KEYBINDINGS_TAB_LABEL);
  });
});
