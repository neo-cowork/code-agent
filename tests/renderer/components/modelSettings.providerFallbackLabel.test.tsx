// @vitest-environment jsdom
// 选中的自定义服务在左侧列表里没有对应行时（设置里还没有它的配置），设置页标题、名字占位、
// 保存后「主任务模型已切换到 …」提示都回落到本地化的服务名，不露 custom-provider 这类 id。
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ModelConfig } from '../../../src/shared/contract';

const host = vi.hoisted(() => ({ saved: false, provider: 'custom-provider', namePlaceholders: [] as string[] }));

const taskStrategy = vi.hoisted(() => ({
  mode: 'auto',
  defaultProfile: 'main',
  profiles: {
    fast: { provider: 'openai', model: 'gpt-4o-mini', reasoningEffort: 'low', maxTokens: 4096 },
    main: { provider: 'openai', model: 'gpt-4o', reasoningEffort: 'medium', maxTokens: 16384 },
    deep: { provider: 'openai', model: 'gpt-4o', reasoningEffort: 'high', maxTokens: 32768 },
    vision: { provider: 'openai', model: 'gpt-4o', reasoningEffort: 'medium', maxTokens: 4096 },
  },
  fallback: { enabled: true, preferSameProvider: true, allowCrossProvider: true },
  rules: [],
}));

function settingsSnapshot() {
  return {
    models: {
      default: 'openai',
      defaultProvider: 'openai',
      routing: {},
      taskStrategy,
      providers: {
        openai: { enabled: true },
        ...(host.saved ? {
          [host.provider]: {
            enabled: true,
            apiKeyConfigured: true,
            baseUrl: 'https://intranet.example/v1',
            protocol: 'openai',
            model: 'relay-model',
            updatedAt: 1,
          },
        } : {}),
      },
    },
  };
}

vi.mock('../../../src/renderer/services/ipcService', async () => {
  const { IPC_DOMAINS } = await import('../../../src/shared/ipc');
  return {
    default: {
      invoke: vi.fn(),
      on: vi.fn(() => () => {}),
      invokeDomain: vi.fn(async (domain: string, action: string) => {
        if (domain === IPC_DOMAINS.SETTINGS && action === 'set') {
          host.saved = true;
          return undefined;
        }
        if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
          return { success: true, models: [{ id: 'relay-model' }] };
        }
        return action === 'get' ? settingsSnapshot() : undefined;
      }),
    },
  };
});
vi.mock('../../../src/renderer/utils/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/utils/platform')>()),
  isWebMode: () => false,
}));
// 名字输入框已从连接区移除，占位文案只作为 prop 传进来；这里记录它，核对传出去的值。
vi.mock('../../../src/renderer/components/features/settings/tabs/ProviderDetailSections', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/components/features/settings/tabs/ProviderDetailSections')>();
  return {
    ...actual,
    ProviderConnectionSection: (props: React.ComponentProps<typeof actual.ProviderConnectionSection>) => {
      host.namePlaceholders.push(props.providerNamePlaceholder);
      return <actual.ProviderConnectionSection {...props} />;
    },
  };
});

import { ModelSettings } from '../../../src/renderer/components/features/settings/tabs/ModelSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

function Settings({ provider }: { provider: string }) {
  const [config, setConfig] = useState<ModelConfig>({
    provider: provider as ModelConfig['provider'],
    model: 'relay-model',
    apiKey: 'sk-test-relay',
    baseUrl: 'https://intranet.example/v1',
    protocol: 'openai',
    temperature: 0.7,
  });
  return <ModelSettings config={config} onChange={setConfig} />;
}

afterEach(() => {
  cleanup();
  host.saved = false;
  host.namePlaceholders = [];
  useToastStore.setState({ toasts: [] });
  useAppStore.setState({ language: 'zh', settingsModelFocus: null, settingsMemoryFocus: null });
});

describe('ModelSettings fallback name for a selected custom provider without a list row', () => {
  it.each([
    ['zh', 'custom-provider', '自定义模型服务'],
    ['zh', 'custom-provider-2', '自定义模型服务 2'],
    ['en', 'custom-provider', 'Custom provider'],
    ['en', 'custom-provider-2', 'Custom provider 2'],
  ] as const)('shows the %s title, name placeholder and promotion toast for %s as %s', async (language, provider, label) => {
    host.provider = provider;
    useAppStore.setState({ language, settingsModelFocus: null, settingsMemoryFocus: null });
    const m = (language === 'zh' ? zh : en).settings.model;
    const view = render(<Settings provider={provider} />);

    const panel = view.container.querySelector(`[data-model-provider="${provider}"]`);
    await waitFor(() => expect(panel?.querySelector('h4')?.textContent).toBe(label));
    // 前提：设置里还没有这个服务，左侧列表没有它的行，标题走的是回落分支。
    const listText = Array.from(view.container.querySelectorAll('[data-provider-group]'), (group) => group.textContent).join('\n');
    expect(listText).not.toContain(label);
    expect(host.namePlaceholders.at(-1)).toBe(label);

    const saveButton = view.container.querySelector<HTMLButtonElement>('[data-testid="provider-save-bar"] button');
    expect(saveButton).toBeTruthy();
    fireEvent.click(saveButton!);

    const promoted = `${m.toast.defaultPromotedPrefix}${label} / relay-model`;
    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(promoted));
    const shown = [
      panel?.querySelector('h4')?.textContent ?? '',
      ...host.namePlaceholders,
      ...useToastStore.getState().toasts.map((toast) => toast.message),
    ].join('\n');
    expect(shown).not.toMatch(/custom-provider/i);
  });
});
