// @vitest-environment jsdom
// ============================================================================
// Settings → Models 模型行：能力徽章与「最大输出」列头走 i18n。
// 徽章文字只允许查 switcherPanel.capabilities 表——没登记的 feature id
// 一个 chip 都不渲染，绝不把原始英文 id 露给用户。
// ============================================================================

import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@shared/modelRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/modelRuntime')>();
  return { ...actual, featuresFromModelMetadata: vi.fn(actual.featuresFromModelMetadata) };
});

import { featuresFromModelMetadata, type RuntimeModelFeature, type RuntimeProviderModel } from '@shared/modelRuntime';
import { getModelTemperatureControl } from '@shared/modelSampling';
import { ProviderAdvancedSection } from '../../../src/renderer/components/features/settings/tabs/ProviderDetailSections';
import { ProviderModelsSection } from '../../../src/renderer/components/features/settings/tabs/ProviderModelsSection';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const model: RuntimeProviderModel = {
  id: 'kimi-k2.5',
  label: 'Kimi K2.5',
  enabled: true,
  capabilities: ['vision', 'reasoning'],
  supportsTool: true,
  supportsVision: true,
  supportsStreaming: true,
  source: 'catalog',
};

function renderSection(row = model, provider: 'moonshot' | 'openrouter' = 'moonshot') {
  return render(
    <ProviderModelsSection
      hasApiKey={true}
      provider={provider}
      currentModels={[row]}
      currentEnabledModels={[row]}
      filteredCurrentModels={[row]}
      effectiveBaseUrl="https://api.moonshot.cn"
      isDiscovering={false}
      onDiscoverModels={vi.fn()}
      modelSearch=""
      onModelSearchChange={vi.fn()}
      manualModelId=""
      onManualModelIdChange={vi.fn()}
      manualModelLabel=""
      onManualModelLabelChange={vi.fn()}
      onAddManualModel={vi.fn()}
      defaultSelection={{ provider: 'moonshot', model: 'some-other-model' }}
      settingDefaultModelId={null}
      onSetDefaultModel={vi.fn()}
      onToggleModelEnabled={vi.fn()}
      onThinkingChange={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('model list capability badge copy', () => {
  beforeEach(() => useAppStore.setState({ language: 'zh' }));

  it('中文界面：徽章用中文词、最大输出列头是中文，不露原始 feature id', () => {
    const view = renderSection();
    expect(view.getByText('工具调用')).toBeTruthy();
    expect(view.getByText('识图')).toBeTruthy();
    expect(view.getByText('深度思考')).toBeTruthy();
    expect(view.getByText('最大输出')).toBeTruthy();
    for (const raw of ['tool', 'vision', 'reasoning', 'Max Output']) {
      expect(view.queryByText(raw)).toBeNull();
    }
  });

  it('英文界面：徽章用英文词、最大输出列头是英文', () => {
    useAppStore.setState({ language: 'en' });
    const view = renderSection();
    expect(view.getByText('Tool calling')).toBeTruthy();
    expect(view.getByText('Vision')).toBeTruthy();
    expect(view.getByText('Reasoning')).toBeTruthy();
    expect(view.getByText('Max output')).toBeTruthy();
    for (const zh of ['工具调用', '识图', '深度思考', '最大输出']) {
      expect(view.queryByText(zh)).toBeNull();
    }
  });

  it('未在 i18n 表登记的 feature id：不渲染 chip、不露原始 id', () => {
    vi.mocked(featuresFromModelMetadata).mockReturnValueOnce([
      'tool',
      'quantumLeap' as RuntimeModelFeature,
    ]);
    const view = renderSection();
    expect(view.getByText('工具调用')).toBeTruthy();
    expect(view.queryByText('quantumLeap')).toBeNull();
  });
});

describe('provider-specific model settings', () => {
  it.each([
    ['deepseek/deepseek-v4.1-flash', '384K'],
    ['deepseek/deepseek-v4-pro', '393K'],
  ])('displays full catalog limits for %s', (id, output) => {
    const view = renderSection({ ...model, id }, 'openrouter');
    expect(view.getByText('1049K')).toBeTruthy();
    expect(view.getByText(output)).toBeTruthy();
  });

  it('preserves explicit limits over catalog limits', () => {
    const view = renderSection({
      ...model, id: 'deepseek/deepseek-v4-pro', contextWindow: 222000, maxTokens: 33000,
    }, 'openrouter');
    expect(view.getByText('222K')).toBeTruthy();
    expect(view.getByText('33K')).toBeTruthy();
  });

  it.each([
    ['moonshot', 'kimi-k3.1-pro', 'unsupported'],
    ['openrouter', 'openai/gpt-5.4', 'unsupported'],
    ['openai', 'gpt-5.5', 'default_only'],
    ['openai', 'gpt-5.4', 'custom'],
  ])('renders the temperature constraint for %s/%s', (provider, id, expected) => {
    useAppStore.setState({ language: 'en' });
    const control = getModelTemperatureControl(id, provider);
    const view = render(
      <ProviderAdvancedSection
        temperature={control.temperature ?? 0.7}
        temperatureReason={control.reason}
        onTemperatureChange={vi.fn()}
        onProxyModeChange={vi.fn()}
        onMaxConcurrentChange={vi.fn()}
      />,
    );
    fireEvent.click(view.getByRole('button'));
    if (expected === 'custom') {
      expect(view.getByRole('slider').hasAttribute('disabled')).toBe(false);
      expect(view.getByText('Temperature: 0.7')).toBeTruthy();
    } else {
      expect(view.queryByRole('slider')).toBeNull();
      expect(view.queryByText(/Temperature: 0.7/)).toBeNull();
      if (expected === 'unsupported') {
        expect(view.getByText(/does not support setting the temperature/)).toBeTruthy();
        expect(view.queryByText(/default temperature 1/)).toBeNull();
      } else {
        expect(view.getByText(/default temperature 1/)).toBeTruthy();
      }
    }
  });
});
