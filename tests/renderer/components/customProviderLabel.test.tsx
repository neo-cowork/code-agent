// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentErrorMetadata, AppSettings, ModelProvider, ModelProviderSettings, TaskModelStrategySettings } from '../../../src/shared/contract';
import type { TurnQualitySummary } from '../../../src/shared/contract/turnQuality';
import {
  buildRuntimeModelOptions,
  groupRuntimeModelOptionsByProvider,
} from '../../../src/shared/modelRuntime';
import { deriveBridgedVisualModels } from '../../../src/shared/visualModelBridge';
import { resolveProviderLabel } from '../../../src/renderer/i18n/providerDisplay';
import {
  formatModelSwitcherLabel,
  formatNativeModelSwitcherTooltip,
} from '../../../src/renderer/components/StatusBar/modelSwitcherTooltips';
import { TaskStrategySettingsPanel } from '../../../src/renderer/components/features/settings/tabs/TaskStrategySettingsPanel';
import { BuiltinModelList, type BuiltinRow } from '../../../src/renderer/components/features/settings/tabs/VisualModelsSettings';
import { buildModelProviderIdentity } from '../../../src/host/model/modelDecision';
import { buildTurnQualitySummary } from '../../../src/host/agent/runtime/turnQuality';
import { buildModelDecisionWithToolStrategy } from '../../../src/host/agent/runtime/contextAssembly/inferenceToolStrategy';
import { FallbackBanner } from '../../../src/renderer/components/features/chat/MessageBubble/FallbackBanner';
import { RouteTraceChip } from '../../../src/renderer/components/features/chat/RouteTraceChip';
import { encodeModelFallbackNotice } from '../../../src/renderer/components/features/chat/fallbackNotice';
import { formatProviderFallbackToast } from '../../../src/renderer/components/ProviderStatusNotice';
import { AgentErrorPresentation } from '../../../src/renderer/components/features/chat/AgentErrorCard';
import { TurnQualityStrip } from '../../../src/renderer/components/features/chat/TurnQualityStrip';
import { buildCostText, buildStatusText } from '../../../src/renderer/components/features/chat/ChatInput/chatDiagnostics';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const UNNAMED_IDS: readonly ModelProvider[] = [
  'custom-commonstack-claude',
  'custom-provider',
  'custom-provider-2',
  'custom-xiaomi-ultraspeed',
];

const PROVIDERS_FIXTURE: Partial<Record<ModelProvider, ModelProviderSettings>> = {
  'custom-commonstack-claude': {
    enabled: true,
    apiKeyConfigured: true,
    baseUrl: 'https://commonstack.example/v1',
    models: {
      'claude-sonnet-4-6': { enabled: true },
      'flux-dev': { enabled: true, capabilities: ['imageGen'] },
    },
  },
  'custom-provider': {
    enabled: true,
    apiKeyConfigured: true,
    baseUrl: 'https://intranet-1.example/v1',
    models: {
      'neohorse-1.5-flash-preview': { enabled: true },
      'flux-schnell': { enabled: true, capabilities: ['imageGen'] },
    },
  },
  'custom-provider-2': {
    enabled: true,
    apiKeyConfigured: true,
    baseUrl: 'https://intranet-2.example/v1',
    models: {
      'neohorse-1.5-flash-preview': { enabled: true },
      'wanx-v1': { enabled: true, capabilities: ['imageGen'] },
    },
  },
  'custom-xiaomi-ultraspeed': {
    enabled: true,
    apiKeyConfigured: true,
    displayName: 'custom-xiaomi-ultraspeed',
    baseUrl: 'https://ultraspeed.example/v1',
    models: {
      'mimo-v2.6-flash': { enabled: true },
      'cogview-4': { enabled: true, capabilities: ['imageGen'] },
    },
  },
  'custom-named-relay': {
    enabled: true,
    apiKeyConfigured: true,
    displayName: 'CommonStack Pro',
    baseUrl: 'https://pro.commonstack.example/v1',
    models: {
      'claude-sonnet-4-6': { enabled: true },
      'mimo-v2.6-flash': { enabled: true },
      'flux-pro': { enabled: true, capabilities: ['imageGen'] },
    },
  },
};

const SETTINGS_FIXTURE = {
  models: {
    default: 'custom-provider',
    defaultProvider: 'custom-provider',
    providers: PROVIDERS_FIXTURE,
    routing: {
      fast: { provider: 'custom-provider', model: 'neohorse-1.5-flash-preview' },
    },
  },
} as unknown as AppSettings;

const STRATEGY_FIXTURE: TaskModelStrategySettings = {
  mode: 'auto',
  defaultProfile: 'main',
  profiles: {
    fast: { provider: 'custom-provider', model: 'neohorse-1.5-flash-preview', reasoningEffort: 'low', maxTokens: 4096 },
    main: { provider: 'custom-provider-2', model: 'neohorse-1.5-flash-preview', reasoningEffort: 'medium', maxTokens: 16384 },
    deep: { provider: 'custom-commonstack-claude', model: 'claude-sonnet-4-6', reasoningEffort: 'high', maxTokens: 32768 },
    vision: { provider: 'custom-xiaomi-ultraspeed', model: 'mimo-v2.6-flash', reasoningEffort: 'medium', maxTokens: 4096 },
  },
  fallback: {
    enabled: true,
    preferSameProvider: true,
    allowCrossProvider: true,
  },
  rules: [],
};

beforeEach(() => {
  useAppStore.setState({ language: 'zh', cloudUIStrings: null });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ developerMode: false, providerDisplayNames: {} });
});

describe('customProviderLabel across switcher, tooltips, task strategy, and visual bridge', () => {
  it.each(['zh', 'en'] as const)(
    'renders human labels without custom-*, distinguishes generic custom providers, and preserves CommonStack Pro (%s)',
    (language) => {
      useAppStore.setState({ language });
      const expectedGeneric1 = language === 'zh' ? '自定义模型服务' : 'Custom provider';
      const expectedGeneric2 = language === 'zh' ? '自定义模型服务 2' : 'Custom provider 2';

      const options = buildRuntimeModelOptions(SETTINGS_FIXTURE, [], { dedupeProviderGroups: false });
      const switcherOptions = buildRuntimeModelOptions(SETTINGS_FIXTURE);
      const groups = groupRuntimeModelOptionsByProvider(switcherOptions);

      // 1. Switcher group titles
      const groupTitles = groups.map((group) => resolveProviderLabel(group.provider, group.providerLabel, language));
      for (const title of groupTitles) {
        expect(title).not.toMatch(/custom-/i);
      }
      expect(groupTitles).toContain(expectedGeneric1);
      expect(groupTitles).toContain(expectedGeneric2);
      expect(expectedGeneric1).not.toBe(expectedGeneric2);
      expect(groupTitles).toContain('CommonStack Pro');

      // 2. Search-matched labels (ModelSwitcher search path)
      const searchLabelsByProvider = new Map<ModelProvider, string>();
      for (const opt of options) {
        const label = resolveProviderLabel(opt.provider, opt.providerLabel, language);
        expect(label).not.toMatch(/custom-/i);
        searchLabelsByProvider.set(opt.provider, label);
      }
      for (const id of UNNAMED_IDS) {
        expect(resolveProviderLabel(id, PROVIDERS_FIXTURE[id]?.displayName, language)).not.toMatch(/custom-/i);
        expect(resolveProviderLabel(id, undefined, language)).not.toMatch(/custom-/i);
      }
      expect(searchLabelsByProvider.get('custom-provider')).toBe(expectedGeneric1);
      expect(searchLabelsByProvider.get('custom-provider-2')).toBe(expectedGeneric2);
      expect(searchLabelsByProvider.get('custom-provider')).not.toBe(searchLabelsByProvider.get('custom-provider-2'));
      expect(searchLabelsByProvider.get('custom-commonstack-claude')).toBe('Commonstack Claude');
      expect(searchLabelsByProvider.get('custom-xiaomi-ultraspeed')).toBe('Xiaomi Ultraspeed');
      expect(searchLabelsByProvider.get('custom-named-relay')).toBe('CommonStack Pro');

      const searchQuery = language === 'zh' ? '自定义' : 'custom provider';
      const matchedGenericProviders = switcherOptions
        .filter((opt) => resolveProviderLabel(opt.provider, opt.providerLabel, language).toLowerCase().includes(searchQuery))
        .map((opt) => opt.provider);
      expect(matchedGenericProviders).toEqual(['custom-provider', 'custom-provider-2']);

      // 3. Switcher option labels & native tooltips
      const switcherLabelGeneric1 = formatModelSwitcherLabel(
        'neohorse-1.5-flash-preview',
        'custom-provider',
        SETTINGS_FIXTURE,
        options,
        language,
      );
      const switcherLabelGeneric2 = formatModelSwitcherLabel(
        'neohorse-1.5-flash-preview',
        'custom-provider-2',
        SETTINGS_FIXTURE,
        options,
        language,
      );
      const switcherLabelNamed = formatModelSwitcherLabel(
        'claude-sonnet-4-6',
        'custom-named-relay',
        SETTINGS_FIXTURE,
        options,
        language,
      );
      expect(switcherLabelGeneric1).not.toBe(switcherLabelGeneric2);
      expect(switcherLabelNamed).toContain('CommonStack Pro');

      for (const opt of options) {
        const formatted = formatModelSwitcherLabel(opt.model, opt.provider, SETTINGS_FIXTURE, options, language, opt.label);
        expect(formatted).not.toMatch(/custom-/i);
      }

      const tooltipGeneric1 = formatNativeModelSwitcherTooltip({
        language,
        engineLabel: 'Neo',
        settings: SETTINGS_FIXTURE,
        currentModel: 'neohorse-1.5-flash-preview',
        displayProvider: 'custom-provider',
        displayModel: 'neohorse-1.5-flash-preview',
        adaptive: false,
        overridden: false,
      });
      const tooltipGeneric2 = formatNativeModelSwitcherTooltip({
        language,
        engineLabel: 'Neo',
        settings: SETTINGS_FIXTURE,
        currentModel: 'neohorse-1.5-flash-preview',
        displayProvider: 'custom-provider-2',
        displayModel: 'neohorse-1.5-flash-preview',
        adaptive: false,
        overridden: false,
      });
      const tooltipNamed = formatNativeModelSwitcherTooltip({
        language,
        engineLabel: 'Neo',
        settings: SETTINGS_FIXTURE,
        currentModel: 'claude-sonnet-4-6',
        displayProvider: 'custom-named-relay',
        displayModel: 'claude-sonnet-4-6',
        adaptive: false,
        overridden: false,
      });
      expect(tooltipGeneric1).not.toBe(tooltipGeneric2);
      expect(tooltipNamed).toContain('CommonStack Pro');

      for (const providerId of [...UNNAMED_IDS, 'custom-named-relay' as const]) {
        const firstModel = Object.keys(PROVIDERS_FIXTURE[providerId]?.models ?? {})[0]!;
        for (const overridden of [false, true]) {
          const tooltip = formatNativeModelSwitcherTooltip({
            language,
            engineLabel: 'Neo',
            settings: SETTINGS_FIXTURE,
            currentModel: firstModel,
            displayProvider: providerId,
            displayModel: firstModel,
            adaptive: false,
            overridden,
          });
          expect(tooltip).not.toMatch(/custom-/i);
        }
      }

      // 4. Rendered TaskStrategySettingsPanel
      const { container } = render(
        <TaskStrategySettingsPanel
          settings={{ ...SETTINGS_FIXTURE, models: { ...SETTINGS_FIXTURE.models, taskStrategy: STRATEGY_FIXTURE } }}
          providerConfigs={PROVIDERS_FIXTURE}
          defaultModel={{ provider: 'custom-provider', model: 'neohorse-1.5-flash-preview' }}
          config={{ provider: 'custom-provider', model: 'neohorse-1.5-flash-preview' }}
          strategy={STRATEGY_FIXTURE}
          onChange={vi.fn()}
          onMemoryRouteChange={vi.fn()}
        />,
      );
      const optgroupLabels = Array.from(
        new Set(
          Array.from(container.querySelectorAll('optgroup')).map((el) => el.getAttribute('label') ?? ''),
        ),
      );
      for (const key of optgroupLabels) {
        expect(key).not.toMatch(/custom-/i);
      }
      expect(container.textContent ?? '').not.toMatch(/custom-/i);
      expect(optgroupLabels).toContain(expectedGeneric1);
      expect(optgroupLabels).toContain(expectedGeneric2);
      expect(optgroupLabels).toContain('Commonstack Claude');
      expect(optgroupLabels).toContain('Xiaomi Ultraspeed');
      expect(optgroupLabels).toContain('CommonStack Pro');

      // 5. Visual model bridge sourceLabels + rendered BuiltinModelList badge
      const bridged = deriveBridgedVisualModels(SETTINGS_FIXTURE);
      expect(bridged).toHaveLength(5);
      for (const item of bridged) {
        expect(item.sourceLabel).not.toMatch(/custom-/i);
      }
      const bridgedByProvider = new Map(bridged.map((item) => [item.sourceProvider, item.sourceLabel]));
      expect(bridgedByProvider.get('custom-provider')).not.toBe(bridgedByProvider.get('custom-provider-2'));
      expect(bridgedByProvider.get('custom-named-relay')).toBe('CommonStack Pro');

      const dict = language === 'zh' ? zh : en;
      const bridgedRows: BuiltinRow[] = bridged.map((item) => ({
        id: item.id,
        label: item.label,
        provider: item.sourceProvider,
        available: true,
        source: 'bridged',
        sourceLabel: item.sourceLabel,
      }));
      const { container: visualContainer } = render(
        <BuiltinModelList
          title={dict.settings.visualModels.builtinTitle}
          hint={dict.settings.visualModels.defaultHint}
          rows={bridgedRows}
          availableBadge={dict.design.customModel.availableBadge}
          unconfiguredBadge={dict.design.customModel.unconfiguredBadge}
          defaultBadge={dict.settings.visualModels.defaultBadge}
          bridgedFromBadge={dict.settings.visualModels.bridgedFromBadge}
          manageButton={dict.design.customModel.manage}
          configureButton={dict.settings.visualModels.configureButton}
          onConfigure={vi.fn()}
        />,
      );
      const visualText = visualContainer.textContent ?? '';
      expect(visualText).not.toMatch(/custom-/i);
      expect(visualText).not.toContain('Provider 2');
      expect(visualText).toContain(
        dict.settings.visualModels.bridgedFromBadge.replace('{name}', expectedGeneric1),
      );
      expect(visualText).toContain(
        dict.settings.visualModels.bridgedFromBadge.replace('{name}', expectedGeneric2),
      );
      expect(visualText).toContain(
        dict.settings.visualModels.bridgedFromBadge.replace('{name}', 'CommonStack Pro'),
      );
    },
  );
});

describe('custom provider labels in chat diagnostics', () => {
  const cases = [
    ['zh', 'custom-provider', undefined, '自定义模型服务'],
    ['zh', 'custom-provider-2', undefined, '自定义模型服务 2'],
    ['en', 'custom-provider', undefined, 'Custom provider'],
    ['en', 'custom-provider-2', undefined, 'Custom provider 2'],
    ['en', 'custom-provider', 'Company Model', 'Company Model'],
  ] as const;

  it.each(cases)('labels FallbackBanner in %s for %s (%s)', (language, provider, displayName, label) => {
    useAppStore.setState({ language });
    const providerIdentity = buildModelProviderIdentity(provider, { [provider]: { enabled: true, displayName } });
    expect(providerIdentity?.sourceLabel).toBe(displayName ?? provider);
    const model = 'relay-model';
    const { container } = render(
      <FallbackBanner
        defaultExpanded
        content={encodeModelFallbackNotice({
          from: `${provider}/${model}`,
          to: 'backup/backup-model',
          reason: 'Connection timed out',
          fromIdentity: providerIdentity,
          tried: [{ provider, model, providerIdentity, status: 'tried', reason: 'timeout' }],
        })}
      />,
    );
    const details = container.querySelector('[data-testid="fallback-diagnostics"]');
    const titles = Array.from(container.querySelectorAll<HTMLElement>('[title]'), (element) => element.title).join('\n');
    expect(container.textContent).not.toMatch(/custom-provider/i);
    expect(titles).not.toMatch(/custom-provider/i);
    expect(details?.textContent).toContain(label);
    expect(titles).toContain(label);
    const stepTitle = Array.from(container.querySelectorAll<HTMLElement>('[title]'))
      .find((element) => element.title.startsWith(`${label}/${model} · `));
    expect(stepTitle?.textContent).toBe(`${label}/${model}`);
  });

  it.each(cases)('labels RouteTraceChip in %s for %s (%s)', (language, provider, displayName, label) => {
    useAppStore.setState({ language });
    const providerIdentity = buildModelProviderIdentity(provider, { [provider]: { enabled: true, displayName } });
    expect(providerIdentity?.sourceLabel).toBe(displayName ?? provider);
    const model = 'relay-model';
    const { container, getByTestId } = render(
      <RouteTraceChip
        defaultExpanded
        defaultDiagnosticsExpanded
        decision={{
          requestedProvider: provider,
          requestedModel: 'requested-model',
          resolvedProvider: provider,
          resolvedModel: model,
          providerIdentity,
          providerHealthSnapshot: {
            provider,
            status: provider === 'custom-provider-2' ? 'degraded' : 'unknown',
            sampledAt: Date.now(),
          },
          reason: 'fallback-availability',
          role: null,
          billingMode: 'unknown',
          fallbackFrom: null,
        }}
      />,
    );
    const titles = Array.from(container.querySelectorAll<HTMLElement>('[title]'), (element) => element.title).join('\n');
    expect(container.textContent).not.toMatch(/custom-provider/i);
    expect(titles).not.toMatch(/custom-provider/i);
    expect(getByTestId('route-trace-diagnostics').textContent).toContain(`${language === 'en' ? 'Source' : '来源'} ${label}`);
    expect(titles).toContain(`${label}/requested-model -> ${label}/${model}`);
    expect(getByTestId('route-trace-diagnostics').textContent).toContain(`${label} · ${language === 'en' ? 'Recent window:' : '最近窗口'}`);
  });
});

describe('provider identity ownership in route diagnostics', () => {
  it.each([
    ['openai', 'openai', 'openai', 'openai', 'OpenAI', 'OpenAI'],
    ['custom-beta', 'openai', 'Beta Relay', 'openai', 'Beta Relay', 'OpenAI'],
    ['openai', 'custom-beta', 'openai', 'Beta Relay', 'OpenAI', 'Beta Relay'],
  ] as const)('labels the route from %s to %s with the matching provider identity', (
    requestedProvider,
    resolvedProvider,
    requestedLabel,
    resolvedLabel,
    summaryRequestedLabel,
    summaryResolvedLabel,
  ) => {
    useAppStore.setState({ language: 'en' });
    const providerIdentity = buildModelProviderIdentity('custom-beta', {
      'custom-beta': { enabled: true, displayName: 'Beta Relay' },
    });
    const { getByTestId } = render(
      <RouteTraceChip
        defaultExpanded
        defaultDiagnosticsExpanded
        decision={{
          requestedProvider,
          requestedModel: 'gpt-4o',
          resolvedProvider,
          resolvedModel: 'gpt-4o',
          providerIdentity,
          reason: 'fallback-availability',
          role: null,
          billingMode: 'unknown',
          fallbackFrom: null,
        }}
      />,
    );
    const diagnostics = getByTestId('route-trace-diagnostics');
    const modelTargets = [...diagnostics.querySelectorAll('.font-mono')].slice(0, 2);
    expect(modelTargets.map((target) => target.textContent)).toEqual([
      `${requestedLabel}/gpt-4o`,
      `${resolvedLabel}/gpt-4o`,
    ]);
    const requested = `${summaryRequestedLabel}/gpt-4o`;
    const resolved = `${summaryResolvedLabel}/gpt-4o`;
    expect(getByTestId('route-trace-chip').title).toBe(
      requestedProvider === resolvedProvider ? resolved : `${requested} -> ${resolved}`,
    );
  });
});

describe('custom provider names in the fallback toast, error card, quality strip and slash diagnostics', () => {
  // 未命名的 custom-provider / custom-provider-2 走本地化兜底名；用户起名的服务原样显示名字。
  const cases = [
    ['zh', 'custom-provider', undefined, '自定义模型服务'],
    ['zh', 'custom-provider-2', undefined, '自定义模型服务 2'],
    ['zh', 'custom-provider', '公司内网', '公司内网'],
    ['en', 'custom-provider', undefined, 'Custom provider'],
    ['en', 'custom-provider-2', undefined, 'Custom provider 2'],
    ['en', 'custom-provider', '公司内网', '公司内网'],
  ] as const;
  const model = 'relay-model';
  const namesFor = (provider: string, displayName: string | undefined) => (displayName ? { [provider]: displayName } : {});
  const errorFor = (provider: string, category: AgentErrorMetadata['category'] = 'model_not_found'): AgentErrorMetadata => ({
    category,
    provider,
    modelId: model,
    code: 'RUN_FAILED',
    httpStatus: 404,
    rawMessage: 'Not Found',
    timestamp: 1_720_000_000_000,
  });

  it.each(cases)('names the %s fallback toast for %s (%s)', (language, provider, displayName, label) => {
    const dict = language === 'zh' ? zh : en;
    const names = namesFor(provider, displayName);
    const fromCustom = formatProviderFallbackToast({
      from: { provider, model },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
      strategy: 'adaptive-provider-fallback',
    }, dict, language, names);
    const toCustom = formatProviderFallbackToast({
      from: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      to: { provider, model },
      reason: 'DeepSeek API error: 503 service unavailable',
      category: 'provider_unavailable',
    }, dict, language, names);
    for (const toast of [fromCustom, toCustom]) {
      expect(toast).toContain(`${label}/${model}`);
      expect(toast).toContain('deepseek/deepseek-v4-flash');
      expect(toast).not.toMatch(/custom-/i);
    }
  });

  it.each(cases)('names the %s error card provider line for %s (%s)', (language, provider, displayName, label) => {
    useAppStore.setState({ language, developerMode: true, providerDisplayNames: namesFor(provider, displayName) });
    const dict = language === 'zh' ? zh : en;
    const card = render(<AgentErrorPresentation error={errorFor(provider)} messageId="assistant-1" sessionId="session-1" />);
    expect(screen.getByText(`${dict.agentError.details.provider} ${label}`)).toBeTruthy();
    expect(card.container.textContent).not.toMatch(/custom-/i);
    card.unmount();

    const line = render(<AgentErrorPresentation error={errorFor(provider, 'rate_limited')} messageId="assistant-1" sessionId="session-1" />);
    expect(screen.getByTestId('rate-limited-error-line').textContent).toContain(`${dict.agentError.details.provider} ${label}`);
    expect(line.container.textContent).not.toMatch(/custom-/i);
  });

  it.each(cases)('names the %s expanded quality strip for %s (%s)', (language, provider, displayName, label) => {
    useAppStore.setState({ language, developerMode: true, providerDisplayNames: namesFor(provider, displayName) });
    // 用宿主真实的 buildTurnQualitySummary 产出整份摘要（含 agentScorecard 里拼好的 provider/model）。
    const summary: TurnQualitySummary = buildTurnQualitySummary({
      turnQualityState: {},
      memoryMode: 'auto',
      modelConfig: { provider, model, adaptive: true },
      contextHealth: {},
      stats: { turnModelDecision: { strategyProfile: 'main', requestedProvider: provider, requestedModel: model } },
      turn: { toolsUsedInTurn: [] },
    } as never, { type: 'text', content: 'ok', actualProvider: provider, actualModel: model } as never);
    expect(summary.agentScorecard?.model).toBe(`${provider}/${model}`);
    const { container } = render(<TurnQualityStrip summary={summary} />);
    fireEvent.click(container.querySelector('[aria-expanded]')!);
    expect(container.textContent).toContain(`${language === 'en' ? 'Main strategy' : '主任务策略'} · ${label}/${model}`);
    expect(container.textContent).toContain(`${label}/${model}memory`);
    expect(container.textContent).not.toMatch(/custom-/i);
  });

  it.each(cases)('keeps the id next to the %s name in the copied report and /status for %s (%s)', async (language, provider, displayName, label) => {
    const names = namesFor(provider, displayName);
    useAppStore.setState({
      language,
      developerMode: true,
      providerDisplayNames: names,
      modelConfig: { ...useAppStore.getState().modelConfig, provider, model },
    });
    const dict = language === 'zh' ? zh : en;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AgentErrorPresentation error={errorFor(provider)} messageId="assistant-1" sessionId="session-1" />);
    fireEvent.click(screen.getByRole('button', { name: dict.agentError.actions.copyReport }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(`${dict.agentError.report.model}: ${label} (${provider}) / ${model}`);
    expect(await buildStatusText(language, names)).toContain(`  Model:    ${label} (${provider})/${model}`);
    expect(await buildCostText(language, names)).toContain(`  Model:    ${label} (${provider})/${model}`);
  });

  it('leaves built-in provider lines unchanged in the copied report and /status', async () => {
    useAppStore.setState({
      language: 'zh',
      developerMode: true,
      providerDisplayNames: { deepseek: '公司 DeepSeek' },
      modelConfig: { ...useAppStore.getState().modelConfig, provider: 'deepseek', model: 'deepseek-v4-flash' },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AgentErrorPresentation error={{ ...errorFor('deepseek'), modelId: 'deepseek-v4-flash' }} messageId="assistant-1" sessionId="session-1" />);
    fireEvent.click(screen.getByRole('button', { name: zh.agentError.actions.copyReport }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(`${zh.agentError.report.model}: deepseek / deepseek-v4-flash`);
    expect(await buildStatusText('zh', { deepseek: '公司 DeepSeek' })).toContain('  Model:    deepseek/deepseek-v4-flash\n');
  });
});

describe('custom provider names in the route chip fallback sentence', () => {
  // 宿主 buildModelDecisionWithToolStrategy 拼的回落记录原样喂给路由 chip。
  const cases = [
    ['zh', 'custom-provider', undefined, '自定义模型服务'],
    ['zh', 'custom-provider-2', undefined, '自定义模型服务 2'],
    ['zh', 'custom-provider', '公司内网', '公司内网'],
    ['en', 'custom-provider', undefined, 'Custom provider'],
    ['en', 'custom-provider-2', undefined, 'Custom provider 2'],
    ['en', 'custom-provider', '公司内网', '公司内网'],
  ] as const;
  const baseDecision = {
    requestedProvider: 'deepseek',
    requestedModel: 'deepseek-v4-flash',
    resolvedProvider: 'deepseek',
    resolvedModel: 'deepseek-v4-flash',
    role: null,
    reason: 'default-model',
    billingMode: 'payg',
    fallbackFrom: null,
    strategySummary: '使用默认模型，未做自动切换。',
  } as const;
  const hostDecision = (fallback: { from: { provider: string; model: string }; to: { provider: string; model: string }; reason: string; category: string }) => {
    const decision = buildModelDecisionWithToolStrategy({ ...baseDecision }, [], undefined, {
      type: 'text',
      content: 'ok',
      actualProvider: fallback.to.provider,
      actualModel: fallback.to.model,
      fallback,
    });
    if (!decision) throw new Error('host builder returned no decision');
    return decision;
  };
  const renderChip = (decision: ReturnType<typeof hostDecision>) => {
    const { container, getByTestId } = render(<RouteTraceChip decision={decision} defaultExpanded />);
    const titles = Array.from(container.querySelectorAll<HTMLElement>('[title]'), (element) => element.title).join('\n');
    return { container, titles, chip: getByTestId('route-trace-chip'), details: getByTestId('route-trace-details') };
  };

  it.each(cases)('names the %s availability fallback sentence for %s (%s)', (language, provider, displayName, label) => {
    useAppStore.setState({ language, providerDisplayNames: displayName ? { [provider]: displayName } : {} });
    const decision = hostDecision({
      from: { provider, model: 'relay-model' },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
    });
    expect(decision).toMatchObject({
      reason: 'fallback-availability',
      fallbackKind: 'availability',
      fallbackRoute: {
        from: { provider, model: 'relay-model' },
        to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      },
    });
    expect(decision.strategySummary).toBe(baseDecision.strategySummary);
    const { container, titles, chip, details } = renderChip(decision);
    const expected = language === 'zh'
      ? `原模型 ${label}/relay-model 不可用，切到 DeepSeek/deepseek-v4-flash 完成当前任务。`
      : `The original model ${label}/relay-model was unavailable, so DeepSeek/deepseek-v4-flash took over this task.`;
    expect(chip.title).toBe(expected);
    expect(details.textContent).toContain(expected);
    expect(chip.textContent).toContain(language === 'zh' ? '可用性降级' : 'Model unavailable');
    expect(container.textContent).not.toMatch(/custom-/i);
    expect(titles).not.toMatch(/custom-/i);
  });

  it.each(cases)('names the %s capability fallback sentence for %s (%s)', (language, provider, displayName, label) => {
    useAppStore.setState({ language, providerDisplayNames: displayName ? { [provider]: displayName } : {} });
    const decision = hostDecision({
      from: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      to: { provider, model: 'vision-model' },
      reason: 'vision',
      category: 'capability',
    });
    expect(decision).toMatchObject({
      reason: 'capability-vision',
      fallbackKind: 'capability',
      fallbackCapability: 'vision',
      fallbackRoute: {
        from: { provider: 'deepseek', model: 'deepseek-v4-flash' },
        to: { provider, model: 'vision-model' },
      },
    });
    expect(decision.strategySummary).toBe(baseDecision.strategySummary);
    const { container, titles, chip, details } = renderChip(decision);
    const expected = language === 'zh'
      ? `原模型 DeepSeek/deepseek-v4-flash 缺少视觉能力，切到 ${label}/vision-model 完成当前任务。`
      : `The original model DeepSeek/deepseek-v4-flash lacks image understanding, so ${label}/vision-model took over this task.`;
    expect(chip.title).toBe(expected);
    expect(details.textContent).toContain(expected);
    expect(container.textContent).not.toMatch(/custom-/i);
    expect(titles).not.toMatch(/custom-/i);
  });

  it.each(['zh', 'en'] as const)('uses legacy route fields for an %s availability row saved before fallbackRoute existed', (language) => {
    useAppStore.setState({ language, providerDisplayNames: { 'custom-provider-2': 'River Service' } });
    const decision = hostDecision({
      from: { provider: 'custom-provider', model: 'relay-model' },
      to: { provider: 'custom-provider-2', model: 'relay-text' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
    });
    delete decision.fallbackRoute;
    const { chip, details } = renderChip(decision);
    const expected = language === 'zh'
      ? '原模型 自定义模型服务/relay-model 不可用，切到 River Service/relay-text 完成当前任务。'
      : 'The original model Custom provider/relay-model was unavailable, so River Service/relay-text took over this task.';
    expect(chip.title).toBe(expected);
    expect(details.firstElementChild?.textContent).toBe(expected);
  });

  it.each(['zh', 'en'] as const)('composes the %s fallback sentence without a host summary', (language) => {
    useAppStore.setState({ language, providerDisplayNames: { 'custom-provider-2': 'River Service' } });
    const decision = hostDecision({
      from: { provider: 'custom-provider', model: 'relay-model' },
      to: { provider: 'custom-provider-2', model: 'relay-text' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
    });
    delete decision.strategySummary;
    const { chip, details } = renderChip(decision);
    const expected = language === 'zh'
      ? '原模型 自定义模型服务/relay-model 不可用，切到 River Service/relay-text 完成当前任务。'
      : 'The original model Custom provider/relay-model was unavailable, so River Service/relay-text took over this task.';
    expect(chip.title).toBe(expected);
    expect(details.firstElementChild?.textContent).toBe(expected);
  });

  it.each(['zh', 'en'] as const)('names a built-in service in the %s fallback sentence without Chinese host prose', (language) => {
    useAppStore.setState({ language, providerDisplayNames: {} });
    const decision = hostDecision({
      from: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
      to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'MiMo API error: 503 service unavailable',
      category: 'provider_unavailable',
    });
    const { chip, details } = renderChip(decision);
    const expected = language === 'zh'
      ? '原模型 小米 MiMo/neohorse-1.5-flash-preview 不可用，切到 DeepSeek/deepseek-v4-flash 完成当前任务。'
      : 'The original model Xiaomi MiMo/neohorse-1.5-flash-preview was unavailable, so DeepSeek/deepseek-v4-flash took over this task.';
    expect(chip.title).toBe(expected);
    expect(details.firstElementChild?.textContent).toBe(expected);
    if (language === 'en') expect(chip.title).not.toMatch(/[\u3400-\u9fff]/);
  });

  it.each(['zh', 'en'] as const)('names the missing reasoning capability in %s instead of the host code', (language) => {
    useAppStore.setState({ language, providerDisplayNames: {} });
    const decision = hostDecision({
      from: { provider: 'custom-provider', model: 'relay-model' },
      to: { provider: 'custom-provider-2', model: 'reasoning-model' },
      reason: 'reasoning',
      category: 'capability',
    });
    expect(decision).toMatchObject({ reason: 'capability-fallback', fallbackKind: 'capability', fallbackCapability: 'reasoning' });
    const { chip } = renderChip(decision);
    expect(chip.title).toBe(language === 'zh'
      ? '原模型 自定义模型服务/relay-model 缺少推理能力，切到 自定义模型服务 2/reasoning-model 完成当前任务。'
      : 'The original model Custom provider/relay-model lacks deep reasoning, so Custom provider 2/reasoning-model took over this task.');
  });

  it.each(['zh', 'en'] as const)('uses a neutral localized switch sentence for a %s reasoning fallback saved before fallbackKind existed', (language) => {
    useAppStore.setState({ language, providerDisplayNames: {} });
    // 升级前落库的记录：没有 fallbackKind / fallbackCapability，推理能力回落和可用性回落一样记成 fallback-availability。
    const { fallbackKind: _kind, fallbackCapability: _capability, fallbackRoute: _route, ...current } = hostDecision({
      from: { provider: 'custom-provider', model: 'relay-model' },
      to: { provider: 'custom-provider-2', model: 'reasoning-model' },
      reason: 'reasoning',
      category: 'capability',
    });
    const legacy = {
      ...current,
      reason: 'fallback-availability' as const,
      strategySummary: '原模型 custom-provider/relay-model 缺少 reasoning 能力，切到 custom-provider-2/reasoning-model 完成当前任务。',
    };
    expect(legacy).toMatchObject({ reason: 'fallback-availability' });
    const { container, titles, chip, details } = renderChip(legacy);
    const detailSummary = details.firstElementChild?.textContent ?? '';
    const expected = language === 'zh'
      ? '本轮从 自定义模型服务/relay-model 切到 自定义模型服务 2/reasoning-model 完成当前任务。'
      : 'This task switched from Custom provider/relay-model to Custom provider 2/reasoning-model.';
    expect(chip.title).toBe(expected);
    expect(detailSummary).toBe(expected);
    expect(`${chip.title}\n${detailSummary}`).not.toMatch(/不可用|unavailable/i);
    expect(chip.title).not.toBe(legacy.strategySummary);
    expect(detailSummary).not.toBe(legacy.strategySummary);
    expect(container.textContent).not.toMatch(/custom-/i);
    expect(titles).not.toMatch(/custom-/i);
  });

  it.each(['zh', 'en'] as const)('still names a %s vision fallback saved before fallbackKind existed', (language) => {
    useAppStore.setState({ language, providerDisplayNames: {} });
    // 旧的视觉回落有单独的 reason capability-vision，认得出是能力回落，照常按界面语言组句。
    const { fallbackKind: _kind, fallbackCapability: _capability, fallbackRoute: _route, ...legacy } = hostDecision({
      from: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      to: { provider: 'custom-provider', model: 'vision-model' },
      reason: 'vision',
      category: 'capability',
    });
    const { chip } = renderChip(legacy);
    expect(chip.title).toBe(language === 'zh'
      ? '原模型 DeepSeek/deepseek-v4-flash 缺少视觉能力，切到 自定义模型服务/vision-model 完成当前任务。'
      : 'The original model DeepSeek/deepseek-v4-flash lacks image understanding, so Custom provider/vision-model took over this task.');
  });

  it.each(['zh', 'en'] as const)('ignores Chinese host strategySummary when a %s fallback row lacks a parseable fallback source', (language) => {
    useAppStore.setState({ language, providerDisplayNames: { 'custom-provider-2': 'River Service' } });
    const unparseableSource = {
      ...baseDecision,
      requestedProvider: 'custom-provider',
      requestedModel: 'relay-model',
      resolvedProvider: 'custom-provider-2',
      resolvedModel: 'relay-text',
      reason: 'fallback-availability' as const,
      fallbackFrom: null,
      strategySummary: '用户指定模型，未做自动切换。',
    };
    const { container, titles, chip, details } = renderChip(unparseableSource);
    const expected = language === 'zh'
      ? '自定义模型服务/relay-model -> River Service/relay-text'
      : 'Custom provider/relay-model -> River Service/relay-text';
    expect(chip.title).toBe(expected);
    expect(details.firstElementChild?.textContent).toBe(expected);
    expect(chip.title).not.toBe(unparseableSource.strategySummary);
    expect(container.textContent).not.toMatch(/custom-/i);
    expect(titles).not.toMatch(/custom-/i);
    if (language === 'en') {
      expect(chip.title).not.toMatch(/[\u3400-\u9fff]/);
      expect(details.firstElementChild?.textContent ?? '').not.toMatch(/[\u3400-\u9fff]/);
    }

    const trailingSlashLegacy = {
      ...unparseableSource,
      fallbackFrom: 'custom-provider/',
      strategySummary: '原模型 custom-provider/ 不可用，切到 custom-provider-2/relay-text 完成当前任务。',
    };
    cleanup();
    const slashRender = renderChip(trailingSlashLegacy);
    const expectedSlash = language === 'zh'
      ? '本轮从 自定义模型服务 切到 River Service/relay-text 完成当前任务。'
      : 'This task switched from Custom provider to River Service/relay-text.';
    expect(slashRender.chip.title).toBe(expectedSlash);
    expect(slashRender.details.firstElementChild?.textContent).toBe(expectedSlash);
    expect(slashRender.container.textContent).not.toMatch(/custom-/i);
    if (language === 'en') {
      expect(slashRender.chip.title).not.toMatch(/[\u3400-\u9fff]/);
    }
  });

  it.each(['zh', 'en'] as const)('localizes non-fallback route chip summaries in %s from structured fields instead of decision.strategySummary', (language) => {
    useAppStore.setState({ language, providerDisplayNames: { 'custom-provider-2': 'River Service' } });
    const nonFallbackCases = [
      {
        decision: {
          ...baseDecision,
          requestedProvider: 'custom-provider',
          requestedModel: 'relay-text',
          resolvedProvider: 'custom-provider',
          resolvedModel: 'relay-text',
          reason: 'user-selected' as const,
          costPolicy: 'user-locked' as const,
          strategySummary: '用户指定模型，未做自动切换。',
        },
        expected: language === 'zh'
          ? '使用用户选定的主任务模型，未做自动切换。'
          : 'Used your selected model without automatic switching.',
      },
      {
        decision: {
          ...baseDecision,
          requestedProvider: 'custom-provider',
          requestedModel: 'relay-alias',
          resolvedProvider: 'custom-provider-2',
          resolvedModel: 'relay-text',
          reason: 'user-selected' as const,
          strategySummary: '用户指定模型，未做自动切换。',
        },
        expected: language === 'zh'
          ? '已按你的选择使用 River Service/relay-text（请求 自定义模型服务/relay-alias）。'
          : 'Used your selected model River Service/relay-text (requested Custom provider/relay-alias).',
      },
      {
        decision: {
          ...baseDecision,
          requestedProvider: 'xiaomi',
          requestedModel: 'neohorse-1.5-flash-preview',
          resolvedProvider: 'xiaomi',
          resolvedModel: 'neohorse-1.5-flash-preview',
          reason: 'strategy-main' as const,
          strategySummary: '任务策略选择主模型，平衡速度和质量。',
        },
        expected: language === 'zh'
          ? '任务策略选择主模型，平衡速度和质量。'
          : 'Task strategy selected the main model to balance speed and quality.',
      },
      {
        decision: {
          ...baseDecision,
          requestedProvider: 'custom-provider',
          requestedModel: 'relay-text',
          resolvedProvider: 'xiaomi',
          resolvedModel: 'neohorse-1.5-flash-preview',
          reason: 'simple-task-free' as const,
          strategySummary: '识别为简单任务，按量计费下切到快模型降低成本和延迟。',
        },
        expected: language === 'zh'
          ? '识别为简单任务，按量计费下切到快模型降低成本和延迟。'
          : 'Detected a simple task and switched to a fast model under pay-as-you-go billing to reduce cost and latency.',
      },
      {
        decision: {
          ...baseDecision,
          requestedProvider: 'custom-provider-2',
          requestedModel: 'relay-text',
          resolvedProvider: 'custom-provider-2',
          resolvedModel: 'relay-text',
          reason: 'billing-gate-skip' as const,
          billingMode: 'unknown' as const,
          strategySummary: '识别为简单任务，但 provider 计费方式未知，保守沿用主任务模型。',
        },
        expected: language === 'zh'
          ? '识别为简单任务，但服务计费方式未知，保守沿用主任务模型。'
          : 'Detected a simple task and kept the main model because the billing mode is unknown.',
      },
    ];

    for (const { decision, expected } of nonFallbackCases) {
      cleanup();
      const { container, titles, chip, details } = renderChip(decision);
      expect(chip.title).toBe(expected);
      expect(details.firstElementChild?.textContent).toBe(expected);
      expect(chip.title).not.toContain('provider 计费方式未知');
      expect(details.firstElementChild?.textContent ?? '').not.toContain('provider 计费方式未知');
      if (language === 'en') {
        expect(chip.title).not.toMatch(/[\u3400-\u9fff]/);
        expect(details.firstElementChild?.textContent ?? '').not.toMatch(/[\u3400-\u9fff]/);
      }
      expect(container.textContent).not.toMatch(/custom-/i);
      expect(titles).not.toMatch(/custom-/i);
    }
  });
});
