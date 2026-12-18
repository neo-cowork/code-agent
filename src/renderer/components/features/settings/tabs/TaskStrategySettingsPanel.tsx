import React, { useEffect, useMemo } from 'react';
import { Brain } from 'lucide-react';
import type {
  AppSettings,
  ModelConfig,
  ModelProvider,
  ModelProviderSettings,
  TaskModelStrategySettings,
  TaskStrategyProfileId,
} from '@shared/contract';
import { PROVIDER_MODELS } from '@shared/constants';
import { buildRuntimeModelOptions, isDynamicCustomProviderId, isRuntimeProviderAvailable, isUserSelectedVisionSlot } from '@shared/modelRuntime';
import { Button, Select, Toggle } from '../../../primitives';
import { useI18n } from '../../../../hooks/useI18n';
import type { Language } from '../../../../i18n';
import { isWebMode } from '../../../../utils/platform';
import { modelKeyOptionLabel } from './modelKeyOptionLabel';
import { localizeModelLabel } from '../../../../i18n/modelLabelDisplay';
import { resolveProviderLabel } from '../../../../i18n/providerDisplay';

// 自动模式下四档都要可见可改：代码/文件/产物任务运行时走 profiles.main（modelDecision.applyStrategySlot），
// 它不跟随默认模型，藏起来就是一个看不见、改不了却在生效的配置。
const AUTO_PROFILES: TaskStrategyProfileId[] = ['main', 'fast', 'deep', 'vision'];
// 自愈只覆盖原有三档：回退目标是详情页当前浏览的 provider（config），不是已保存的默认模型，
// 主模型决定大多数任务走哪，不把它交给这个回退，不可用时只标徽章让用户自己选。记忆整理同理只提示不改写。
const SELF_HEAL_PROFILES: TaskStrategyProfileId[] = ['fast', 'deep', 'vision'];

function optionValue(provider: string, model: string): string {
  return `${provider}:::${model}`;
}

function parseOptionValue(value: string): { provider: ModelProvider; model: string } | null {
  const [provider, ...modelParts] = value.split(':::');
  const model = modelParts.join(':::');
  if (!provider || !model) return null;
  return { provider: provider as ModelProvider, model };
}

function modelLabel(
  provider: ModelProvider,
  model: string,
  displayName: string | undefined,
  language: Language,
): string {
  const prefix = isDynamicCustomProviderId(provider)
    ? resolveProviderLabel(provider, displayName, language)
    : provider;
  return `${prefix}/${model}`;
}

// 记忆整理模型 Select 的「跟随快速模型」哨兵值：选中即清除 routing.memory 覆盖。
const FOLLOW_FAST_VALUE = '__follow_fast__';

export interface TaskStrategySettingsPanelProps {
  settings: AppSettings | null;
  providerConfigs: Partial<Record<string, ModelProviderSettings>>;
  config: ModelConfig;
  /** Saved default, independent of the provider currently being edited. */
  defaultModel: Pick<ModelConfig, 'provider' | 'model'>;
  strategy: TaskModelStrategySettings | null;
  disabled?: boolean;
  /** 改动即存：开关 / 四档模型修改后立即调用持久化 */
  onChange: (strategy: TaskModelStrategySettings) => void;
  /** 记忆整理只有这一处配置入口；传 null 清除覆盖、回到跟随 routing.fast。 */
  onMemoryRouteChange: (route: { provider: ModelProvider; model: string } | null) => void;
}

export const TaskStrategySettingsPanel: React.FC<TaskStrategySettingsPanelProps> = ({
  settings,
  providerConfigs,
  config,
  defaultModel,
  strategy,
  disabled,
  onChange,
  onMemoryRouteChange,
}) => {
  const { t, language } = useI18n();
  const strategyText = t.settings.model.taskStrategy;
  const effectiveSettings = useMemo<AppSettings | null>(() => {
    if (!settings) return null;
    const providers = Object.fromEntries(
      Object.entries(providerConfigs).filter((entry): entry is [string, ModelProviderSettings] => Boolean(entry[1])),
    );
    return {
      ...settings,
      models: {
        ...settings.models,
        providers,
        ...(strategy ? { taskStrategy: strategy } : {}),
      },
    };
  }, [providerConfigs, settings, strategy]);

  const optionLabel = (provider: ModelProvider, modelId: string, label: string) => modelKeyOptionLabel(
    localizeModelLabel(modelId, label, language), provider, providerConfigs[provider], t.settings.model.header.keyNeededSuffix,
  );
  const memoryRoute = settings?.models.routing.memory;
  const effectiveMemoryRoute = memoryRoute ?? settings?.models.routing.fast;
  const profileProviders = useMemo(
    () => [
      ...(strategy ? Object.values(strategy.profiles).map((slot) => slot.provider) : []),
      ...(effectiveMemoryRoute ? [effectiveMemoryRoute.provider] : []),
    ],
    [effectiveMemoryRoute, strategy],
  );

  const runtimeModelOptions = useMemo(() => buildRuntimeModelOptions(
    effectiveSettings,
    PROVIDER_MODELS.map((provider) => provider.id),
    { includeDisabledProviders: Array.from(new Set([
      ...profileProviders, config.provider,
      ...Object.keys(providerConfigs).filter((id) => providerConfigs[id]?.enabled !== false) as ModelProvider[],
    ])), dedupeProviderGroups: false },
  ), [config.provider, effectiveSettings, profileProviders, providerConfigs]);

  const modelOptions = useMemo(() => {
    const options = [...runtimeModelOptions];
    const provider = providerConfigs[defaultModel.provider];
    // Only the saved remote default gets the catalog-missing display exemption.
    // Explicitly disabled models and undiscovered local models stay unavailable.
    if (defaultModel.model && defaultModel.provider !== 'local'
      && provider?.enabled !== false && isRuntimeProviderAvailable(defaultModel.provider, provider)
      && provider?.models?.[defaultModel.model]?.enabled !== false
      && !options.some((option) => option.provider === defaultModel.provider && option.model === defaultModel.model)) {
      options.push({
        provider: defaultModel.provider,
        model: defaultModel.model,
        label: modelLabel(defaultModel.provider, defaultModel.model, provider?.displayName, language),
        providerLabel: provider?.displayName
          || options.find((option) => option.provider === defaultModel.provider)?.providerLabel
          || defaultModel.provider,
        features: [],
      });
    }
    return options;
  }, [defaultModel.provider, defaultModel.model, language, runtimeModelOptions, providerConfigs]);

  // 按 Provider 分组（optgroup）：避免所有已配模型平铺成一长串，effort 噪音靠分组收敛。
  const groupedOptions = useMemo(() => {
    const groups = new Map<string, { label: string; options: typeof modelOptions }>();
    for (const option of modelOptions) {
      const key = resolveProviderLabel(option.provider, option.providerLabel, language);
      const group = groups.get(key) ?? { label: key, options: [] as typeof modelOptions };
      group.options.push(option);
      groups.set(key, group);
    }
    return Array.from(groups.values());
  }, [language, modelOptions]);

  // 自愈目标必须来自运行时可选列表；展示豁免不授权把其他档位改写成该模型。
  useEffect(() => {
    if (strategy?.mode !== 'auto') return;
    const available = new Set(modelOptions.map((option) => optionValue(option.provider, option.model)));
    const fallback = optionValue(config.provider, config.model);
    if (!runtimeModelOptions.some((option) => optionValue(option.provider, option.model) === fallback)) return;
    let changed = false;
    const profiles = { ...strategy.profiles };
    for (const profile of SELF_HEAL_PROFILES) {
      const slot = strategy.profiles[profile];
      if (profile === 'vision' && isUserSelectedVisionSlot(slot)) continue;
      if (!available.has(optionValue(slot.provider, slot.model))) {
        profiles[profile] = {
          ...slot, provider: config.provider, model: config.model,
          ...(profile === 'vision' ? { selectionSource: 'automatic' as const } : {}),
        };
        changed = true;
      }
    }
    if (changed) onChange({ ...strategy, profiles });
  }, [strategy, modelOptions, runtimeModelOptions, config.provider, config.model, onChange]);

  if (!strategy) {
    return <div className="text-sm text-zinc-500">{strategyText.loading}</div>;
  }

  const patchStrategy = (patch: Partial<TaskModelStrategySettings>) => {
    onChange({ ...strategy, ...patch });
  };

  const patchProfile = (profile: TaskStrategyProfileId, patch: Partial<TaskModelStrategySettings['profiles'][TaskStrategyProfileId]>) => {
    onChange({
      ...strategy,
      profiles: {
        ...strategy.profiles,
        [profile]: {
          ...strategy.profiles[profile],
          ...patch,
          ...(profile === 'vision' ? { selectionSource: 'user' as const } : {}),
        },
      },
    });
  };

  const webNote = isWebMode() ? t.settings.webModeBanner.taskStrategyDesktopOnly : undefined;
  const selectedOptionSet = new Set(modelOptions.map((option) => optionValue(option.provider, option.model)));
  // 记忆整理不自愈（用户显式选过的路由不静默改写），但要说清原因并给一键回到跟随快速模型。
  const memoryRouteUnavailable = Boolean(memoryRoute && !selectedOptionSet.has(optionValue(memoryRoute.provider, memoryRoute.model)));
  return (
    <div className="space-y-4">
      <label className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2.5">
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-sm font-medium text-zinc-200">
            {strategyText.toggleTitle}
            {/* 本面板改动即存（persistTaskStrategy 立即落盘），与下方 staged Provider 表单区分 */}
            <span className="shrink-0 rounded border border-badge-success/30 bg-badge-success px-1 text-[10px] font-normal text-badge-success">
              {strategyText.autoSaveBadge}
            </span>
          </span>
          <span className="block text-xs text-zinc-500">{strategyText.toggleDescription}</span>
        </span>
        <Toggle
          checked={strategy.mode === 'auto'}
          onChange={(checked) => patchStrategy({ mode: checked ? 'auto' : 'manual' })}
          disabled={disabled}
          title={webNote}
          aria-label={strategyText.toggleAriaLabel}
        />
      </label>
      {webNote ? <p className="text-xs text-zinc-500">{webNote}</p> : null}

      {strategy.mode === 'auto' && (
        <div className="grid gap-2 sm:grid-cols-2">
          {AUTO_PROFILES.map((profile) => {
            const slot = strategy.profiles[profile];
            const value = optionValue(slot.provider, slot.model);
            const unavailable = !selectedOptionSet.has(value);
            const connection = providerConfigs[slot.provider];
            const inactiveVision = profile === 'vision' && (connection?.enabled === false
              || !isRuntimeProviderAvailable(slot.provider, connection));
            return (
              <div key={profile} className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                  <Brain className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <span className="truncate">{strategyText.profiles[profile].label}</span>
                  {unavailable || inactiveVision ? (
                    <span className="shrink-0 rounded border border-badge-warning/30 bg-badge-warning px-1 text-[10px] text-badge-warning">
                      {strategyText.unavailableBadge}
                    </span>
                  ) : null}
                </div>
                <Select
                  value={value}
                  onChange={(event) => {
                    const parsed = parseOptionValue(event.target.value);
                    if (parsed) patchProfile(profile, parsed);
                  }}
                  disabled={disabled}
                  title={webNote}
                  className="w-full"
                >
                  {unavailable ? <option value={value}>{optionLabel(slot.provider, slot.model, modelLabel(slot.provider, slot.model, providerConfigs[slot.provider]?.displayName, language))}{strategyText.unavailableSuffix}</option> : null}
                  {groupedOptions.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.options.map((option) => (
                        <option key={optionValue(option.provider, option.model)} value={optionValue(option.provider, option.model)}>
                          {optionLabel(option.provider, option.model, option.label)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
              </div>
            );
          })}
        </div>
      )}

      {effectiveMemoryRoute ? (
        <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
            <Brain className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span>{strategyText.memory.label}</span>
          </div>
          <p className="text-xs text-zinc-500">{strategyText.memory.description}</p>
          <Select
            value={memoryRoute ? optionValue(memoryRoute.provider, memoryRoute.model) : FOLLOW_FAST_VALUE}
            onChange={(event) => {
              if (event.target.value === FOLLOW_FAST_VALUE) {
                onMemoryRouteChange(null);
                return;
              }
              const parsed = parseOptionValue(event.target.value);
              if (parsed) onMemoryRouteChange(parsed);
            }}
            disabled={disabled}
            title={webNote}
            className="w-full"
            aria-label={strategyText.memory.label}
          >
            <option value={FOLLOW_FAST_VALUE}>{strategyText.memory.followFast}</option>
            {memoryRoute && memoryRouteUnavailable ? (
              <option value={optionValue(memoryRoute.provider, memoryRoute.model)}>
                {optionLabel(memoryRoute.provider, memoryRoute.model, modelLabel(memoryRoute.provider, memoryRoute.model, providerConfigs[memoryRoute.provider]?.displayName, language))}{strategyText.unavailableSuffix}
              </option>
            ) : null}
            {groupedOptions.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.options.map((option) => (
                  <option key={optionValue(option.provider, option.model)} value={optionValue(option.provider, option.model)}>
                    {optionLabel(option.provider, option.model, option.label)}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
          {memoryRouteUnavailable ? (
            <div data-testid="memory-route-unavailable" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-badge-warning/30 bg-badge-warning px-2.5 py-2">
              <p className="min-w-0 flex-1 text-xs text-badge-warning">{strategyText.memory.unavailableHint}</p>
              <Button size="sm" variant="secondary" onClick={() => onMemoryRouteChange(null)} disabled={disabled} title={webNote}>
                {strategyText.memory.resetToFollowFast}
              </Button>
            </div>
          ) : null}
          <p className="text-xs text-badge-warning/90">{strategyText.memory.costHint}</p>
        </div>
      ) : null}
    </div>
  );
};
