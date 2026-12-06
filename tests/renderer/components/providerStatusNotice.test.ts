// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({
  settings: { models: { providers: {} as Record<string, { enabled: boolean; displayName?: string }> } },
  handlers: new Map<string, (event: unknown) => void>(),
  invokeDomain: vi.fn(),
}));
const toastInfo = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => {
  const service = {
    invokeDomain: ipc.invokeDomain,
    on: (channel: string, handler: (event: unknown) => void) => {
      ipc.handlers.set(channel, handler);
      return () => ipc.handlers.delete(channel);
    },
  };
  return { default: service, ipcService: service };
});
vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { info: toastInfo, warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

import {
  ProviderStatusNotice,
  formatProviderFallbackToast,
  formatVisionUnavailableToast,
} from '../../../src/renderer/components/ProviderStatusNotice';
import { IPC_CHANNELS, type ProviderFallbackEvent } from '../../../src/shared/ipc';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

afterEach(() => {
  cleanup();
  ipc.handlers.clear();
  ipc.invokeDomain.mockReset();
  toastInfo.mockReset();
  useAppStore.setState({ language: 'zh', showSettings: false, providerDisplayNames: {} });
});

describe('ProviderStatusNotice', () => {
  it('formats provider fallback as model strategy recovery when strategy is present', () => {
    const event: ProviderFallbackEvent = {
      from: { provider: 'moonshot', model: 'kimi-k2.5' },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Moonshot API error: 503 service unavailable',
      category: 'provider_unavailable',
      strategy: 'adaptive-provider-fallback',
    };

    expect(formatProviderFallbackToast(event, zh, 'zh', {})).toBe(
      '自动策略恢复：moonshot/kimi-k2.5 服务不可用，已切换到 deepseek/deepseek-v4-flash 继续任务',
    );
  });

  it('keeps legacy fallback wording when no strategy is present', () => {
    const event: ProviderFallbackEvent = {
      from: { provider: 'moonshot', model: 'kimi-k2.5' },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Moonshot API error: 503 service unavailable',
      category: 'provider_unavailable',
    };

    expect(formatProviderFallbackToast(event, zh, 'zh', {})).toBe(
      'moonshot/kimi-k2.5 服务不可用，已自动切换到 deepseek/deepseek-v4-flash 继续任务',
    );
  });

  it('formats adaptive main task recovery without saying it switched away', () => {
    const event: ProviderFallbackEvent = {
      from: { provider: 'zhipu', model: 'glm-4.7-flash' },
      to: { provider: 'moonshot', model: 'kimi-k2.5' },
      reason: 'Zhipu API error: 429 rate limit exceeded',
      category: 'rate_limit',
      strategy: 'adaptive-main-task-recovery',
    };

    expect(formatProviderFallbackToast(event, zh, 'zh', {})).toBe(
      '回到主任务模型：zhipu/glm-4.7-flash 触发限流，已回到 moonshot/kimi-k2.5 继续任务',
    );
  });

  // T7：识图预处理全失败——两个新 category 走独立文案，不套用 from/to 切换模板
  // （没有目标模型可切）。zh/en 都要覆盖，防止只改了一边。
  it('formats the zero-vision-key toast distinctly from a generic fallback in zh and en', () => {
    expect(formatVisionUnavailableToast('vision_no_key', zh)).toBe(
      '这张图片没能被识别：还没有配置支持读图的模型。去设置里加一个识图模型（免费的智谱 GLM-4.6V Flash 也可以）。',
    );
    expect(formatVisionUnavailableToast('vision_no_key', en)).toBe(
      "This image couldn't be read: no image-recognition model is set up yet. Add one in settings (the free Zhipu GLM-4.6V Flash works too).",
    );
  });

  it('formats the vision-attempts-failed toast distinctly from the zero-key case in zh and en', () => {
    expect(formatVisionUnavailableToast('vision_unavailable', zh)).toBe(
      '这张图片没能被识别：已配置的识图模型暂时都调不通，可能是网络或额度问题，稍后再试或去设置检查一下。',
    );
    expect(formatVisionUnavailableToast('vision_unavailable', en)).toBe(
      "This image couldn't be read: the configured image-recognition models are all unreachable right now, likely a network or quota issue. Try again later or check settings.",
    );
  });

  // 自定义服务：未命名的 custom-provider / custom-provider-2 用本地化兜底名，起了名的显示名字；内置服务保持原样。
  it.each([
    ['zh', 'custom-provider', undefined, '自动策略恢复：自定义模型服务/relay-model 服务不可用，已切换到 deepseek/deepseek-v4-flash 继续任务'],
    ['zh', 'custom-provider-2', undefined, '自动策略恢复：自定义模型服务 2/relay-model 服务不可用，已切换到 deepseek/deepseek-v4-flash 继续任务'],
    ['zh', 'custom-provider', '公司内网', '自动策略恢复：公司内网/relay-model 服务不可用，已切换到 deepseek/deepseek-v4-flash 继续任务'],
    ['en', 'custom-provider', undefined, 'Auto strategy recovery: Custom provider/relay-model service unavailable, switched to deepseek/deepseek-v4-flash to continue'],
    ['en', 'custom-provider-2', undefined, 'Auto strategy recovery: Custom provider 2/relay-model service unavailable, switched to deepseek/deepseek-v4-flash to continue'],
    ['en', 'custom-provider', '公司内网', 'Auto strategy recovery: 公司内网/relay-model service unavailable, switched to deepseek/deepseek-v4-flash to continue'],
  ] as const)('names the custom provider in the %s toast (%s, %s)', (language, provider, displayName, expected) => {
    const event: ProviderFallbackEvent = {
      from: { provider, model: 'relay-model' },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
      strategy: 'adaptive-provider-fallback',
    };
    const names = displayName ? { [provider]: displayName } : {};
    const toast = formatProviderFallbackToast(event, language === 'zh' ? zh : en, language, names);
    expect(toast).toBe(expected);
    expect(toast).not.toMatch(/custom-/i);
  });

  // 服务名是用户随手填的：里面带 {to} / {category} 这类字样时原样显示，不被当成模板占位。
  it.each([
    ['zh', 'adaptive-provider-fallback', '自动策略恢复：内网{to}节点{category}/relay-model 服务不可用，已切换到 deepseek/deepseek-v4-flash 继续任务'],
    ['en', undefined, '内网{to}节点{category}/relay-model service unavailable; automatically switched to deepseek/deepseek-v4-flash to continue'],
  ] as const)('keeps placeholder-like text in a %s provider name (%s)', (language, strategy, expected) => {
    const event: ProviderFallbackEvent = {
      from: { provider: 'custom-provider', model: 'relay-model' },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
      ...(strategy ? { strategy } : {}),
    };
    const names = { 'custom-provider': '内网{to}节点{category}' };
    expect(formatProviderFallbackToast(event, language === 'zh' ? zh : en, language, names)).toBe(expected);
  });

  it.each([
    ['zh', '已自动切换到 公司内网/relay-model'],
    ['en', 'automatically switched to 公司内网/relay-model'],
  ] as const)('reads the saved provider name when the %s fallback event arrives', async (language, expected) => {
    useAppStore.setState({ language, showSettings: false, providerDisplayNames: {} });
    ipc.settings.models.providers = { 'custom-provider': { enabled: true, displayName: '公司内网' } };
    ipc.invokeDomain.mockImplementation(async (_domain: string, action: string) => (action === 'get' ? ipc.settings : undefined));
    render(createElement(ProviderStatusNotice));
    await waitFor(() => expect(useAppStore.getState().providerDisplayNames).toEqual({ 'custom-provider': '公司内网' }));
    ipc.handlers.get(IPC_CHANNELS.PROVIDER_FALLBACK)?.({
      from: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      to: { provider: 'custom-provider', model: 'relay-model' },
      reason: 'DeepSeek API error: 503 service unavailable',
      category: 'provider_unavailable',
    } satisfies ProviderFallbackEvent);
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo.mock.calls[0][0]).toContain(expected);
    expect(toastInfo.mock.calls[0][0]).not.toMatch(/custom-/i);
  });

  it('keeps the previous names and logs a warning when settings cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    useAppStore.setState({ showSettings: false, providerDisplayNames: { 'custom-provider': '公司内网' } });
    ipc.invokeDomain.mockRejectedValue(new Error('settings unavailable'));
    render(createElement(ProviderStatusNotice));
    await waitFor(() => expect(warn.mock.calls.flat().join(' ')).toContain('Provider display names not refreshed'));
    expect(JSON.stringify(warn.mock.calls)).toContain('settings unavailable');
    expect(useAppStore.getState().providerDisplayNames).toEqual({ 'custom-provider': '公司内网' });
    warn.mockRestore();
  });

  it('re-reads provider names after settings close', async () => {
    ipc.settings.models.providers = {};
    ipc.invokeDomain.mockImplementation(async (_domain: string, action: string) => (action === 'get' ? ipc.settings : undefined));
    useAppStore.setState({ showSettings: true, providerDisplayNames: {} });
    render(createElement(ProviderStatusNotice));
    expect(ipc.invokeDomain).not.toHaveBeenCalled();
    ipc.settings.models.providers = { 'custom-provider-2': { enabled: true, displayName: '新起的名字' } };
    useAppStore.setState({ showSettings: false });
    await waitFor(() => expect(useAppStore.getState().providerDisplayNames).toEqual({ 'custom-provider-2': '新起的名字' }));
  });
});
