// @vitest-environment jsdom
// 通用模型「高级：未验证的模型」的计数括号随语言包走：英文半角 (2)、中文全角（2）。
// 组件里不许再拼括号，否则英文界面会露出全角括号。
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { ModelConfig } from '../../../src/shared/contract';

// 只桩设置输入（与 modelSettings.webModeNote.test.tsx 同一套）：
// Provider 列表、模型分区、语言包都用真的。
const settings = vi.hoisted(() => ({ models: { default: 'deepseek', defaultProvider: 'deepseek', routing: {}, providers: {
  deepseek: { enabled: true, apiKeyConfigured: true, model: 'deepseek-v4-pro' },
} } }));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(), on: vi.fn(() => () => {}), invokeDomain: vi.fn(async (_d: string, action: string) => action === 'get' ? settings : undefined) },
}));

import { ModelSettings } from '../../../src/renderer/components/features/settings/tabs/ModelSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { interpolate } from '../../../src/renderer/i18n/interpolate';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

function Settings() {
  // 从没配 Key 的 OpenAI 起步：DeepSeek 要靠点左侧列表选中，走 handleSelectProvider。
  const [config, setConfig] = useState<ModelConfig>({ provider: 'openai', model: 'gpt-4o', temperature: 0.7 });
  return <ModelSettings config={config} onChange={setConfig} />;
}

afterEach(() => { cleanup(); useAppStore.setState({ language: 'zh' }); });

/** 真实入口：选中 DeepSeek → 模型面板 → 展开未验证分组，返回 summary 与分组里的行。 */
async function expandDeepSeekUnverifiedGroup(language: 'en' | 'zh') {
  useAppStore.setState({ language, settingsModelFocus: null, settingsMemoryFocus: null });
  const view = render(<Settings />);
  // 等 host settings 回来：DeepSeek 这时才带着已存 Key 进「已配置」组
  const list = view.container.querySelector('aside') as HTMLElement;
  await waitFor(() => expect(within(list).getByRole('button', { name: /DeepSeek/ })).toBeTruthy());
  expect(view.container.querySelector('[data-model-provider="openai"]')).toBeTruthy();
  fireEvent.click(within(list).getByRole('button', { name: /DeepSeek/ }));

  const panel = await waitFor(() => view.container.querySelector('[data-model-provider="deepseek"]'));
  expect(panel).toBeTruthy();
  const details = within(panel as HTMLElement).getByTestId('provider-models-unverified') as HTMLDetailsElement;
  expect(details.open).toBe(false);
  fireEvent.click(details.querySelector('summary') as HTMLElement);
  expect(details.open).toBe(true);
  return { details, list: details.parentElement as HTMLElement, summary: details.querySelector('summary') as HTMLElement };
}

describe('ModelSettings unverified model count follows the language pack', () => {
  it('renders ASCII parentheses for the English unverified model count', async () => {
    const { list, details, summary } = await expandDeepSeekUnverifiedGroup('en');

    // 原文比对：括号来自 en 语言包模板，不是组件里拼的
    expect(summary.textContent).toBe('Advanced: unverified models (2)');
    expect(summary.textContent).toBe(interpolate(en.settings.model.models.unverifiedGroup, { count: 2 }));
    expect(summary.textContent).not.toMatch(/[（）]/);

    // 分区走真数据：DeepSeek 5 个内置模型 = 3 个已验证 + 2 个未验证
    const switchName = en.settings.model.models.selectableAriaLabel;
    const inGroup = within(details).getAllByRole('switch', { name: switchName });
    const inList = within(list).getAllByRole('switch', { name: switchName });
    expect(inGroup).toHaveLength(2);
    expect(inList.length - inGroup.length).toBe(3);
  });

  it('keeps fullwidth parentheses for the Chinese unverified model count', async () => {
    const { list, details, summary } = await expandDeepSeekUnverifiedGroup('zh');

    // 原有文案与全角括号逐字保留
    expect(summary.textContent).toBe('高级：未验证的模型（2）');
    expect(summary.textContent).toBe(interpolate(zh.settings.model.models.unverifiedGroup, { count: 2 }));

    const switchName = zh.settings.model.models.selectableAriaLabel;
    const inGroup = within(details).getAllByRole('switch', { name: switchName });
    const inList = within(list).getAllByRole('switch', { name: switchName });
    expect(inGroup).toHaveLength(2);
    expect(inList.length - inGroup.length).toBe(3);
  });
});
