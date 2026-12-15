// 保存语义契约（2026-07 设置页 P0）：
// - TaskStrategySettingsPanel（顶部「按任务自动切换」）改动即存，UI 标注「自动保存」，
//   不参与 dirty 追踪。
// - Provider 表单是 staged：连接 / 模型勾选 / 高级 / 新增 Provider 的修改只写本地
//   state（config + providerConfigs），必须点底部「保存配置」才落盘。
//   staged-dirty = 上述任一表单 handler 被调用且之后尚未保存成功；
//   「发现模型」（非静默）与「新增 Provider」同样只写本地 state，也算 dirty；
//   「设为默认模型」自身立即落盘，不算 dirty。
// - dirty 通过 onDirtyChange 上报给 SettingsModal：由父层做切 tab / 关闭拦截与
//   侧栏「未保存」徽标（本组件切 tab 即 unmount，拦截只能放父层）。
import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { Plus } from 'lucide-react';
import { useI18n } from '../../../../hooks/useI18n';
import { localizeModelLabel } from '../../../../i18n/modelLabelDisplay';
import { resolveProviderLabel, resolveProviderText } from '../../../../i18n/providerDisplay';
import { Button } from '../../../primitives';
import { IPC_DOMAINS } from '@shared/ipc';
import type { AppSettings, ModelEntrySettings, ModelProvider, ModelProviderProtocol, ModelProviderSettings, TaskModelStrategySettings } from '@shared/contract';
import { MODEL, PROVIDER_MODELS, getProviderEndpointForProtocol, PROVIDER_CONCURRENCY_LIMITS } from '@shared/constants';
import {
  buildProviderInfoFromSettings,
  getCapacityProbeKind,
  resolveCapacityBaseUrl,
  getProviderIconPresets,
  getProviderRuntimeModels,
  isDynamicCustomProviderId,
  normalizeProviderIcon,
  resolveProviderProtocol,
  validateProviderIcon,
  type RuntimeProviderModel,
} from '@shared/modelRuntime';
import { createLogger } from '../../../../utils/logger';
import { toast } from '../../../../hooks/useToast';
import { saveProviderIconAssetFromDataUrl } from '../../../../utils/providerIconAssets';
import { getModelTemperatureControl } from '@shared/modelSampling';
import { resolveConfiguredDefaultProvider } from '@shared/modelDefaults';

const logger = createLogger('ModelSettings');

// ============================================================================
// ============================================================================

// Re-export ModelConfig from shared types for consistency
import type { ModelConfig, ProxyMode } from '@shared/contract';
import { isWebMode } from '../../../../utils/platform';
import { WebModeBanner } from '../WebModeBanner';
import { SettingsPage, SettingsSection } from '../SettingsLayout';
import ipcService from '../../../../services/ipcService';
import { ProviderDoctorDialog } from '../ProviderDoctorDialog';
import {
  buildManualModelSettings,
  buildDefaultModelSettingsUpdate,
  buildLegacyLongCatProviderMigration,
  buildProviderConfigForSave,
  buildProviderManagementRows,
  buildProviderSavePromotion,
  buildProviderSettingsUpdate,
  createCustomProviderId,
  describeProviderIconValidationError,
  getModelLabel,
  hasCustomEndpointOverride,
  isProviderIdentityManaged,
  mergeDiscoveredModelEntry,
  orderProviderManagementRows,
  providerRequiresApiKey,
  resolveModelForProvider,
  type DiscoverModelsResult,
  type ProviderConfigMap,
  type ProviderDisplayInfo,
} from './ModelSettings.helpers';
import { ProviderListPanel } from './ProviderListPanel';
import {
  ProviderAdvancedSection,
  ProviderConnectionSection,
} from './ProviderDetailSections';
import { TaskStrategySettingsPanel } from './TaskStrategySettingsPanel';
import { ModelKeyGuide } from './ModelKeyGuide';
import { hasSavedProviderKey, isStagedApiKeyUnsaved, ProviderSettingsHeader } from './ProviderSettingsHeader';
import { ProviderSaveBar } from './ProviderSaveBar';
import { ServiceTierCostNote } from './ServiceTierCostNote';
import { ProviderModelsSection } from './ProviderModelsSection';
import { AddProviderCard } from './AddProviderCard';
import { useModelSettingsFocus } from './useModelSettingsFocus';
import { useModelThinkingSettings } from './useModelThinkingSettings';
export type { ModelConfig };

export interface ModelSettingsProps {
  config: ModelConfig;
  onChange: (config: ModelConfig) => void;
  /** staged-dirty 上报：Provider 表单有未点「保存配置」落盘的修改时为 true（契约见文件头注释） */
  onDirtyChange?: (dirty: boolean) => void;
}

interface DefaultModelSelection {
  provider: ModelProvider;
  model: string;
}

// ============================================================================
// ============================================================================

export const ModelSettings: React.FC<ModelSettingsProps> = ({ config, onChange, onDirtyChange }) => {
  const { t, language } = useI18n();
  const modelText = t.settings.model;
  const webNote = isWebMode() ? t.settings.webModeBanner.modelManageDesktopOnly : undefined;
  const temperatureControl = useMemo(
    () => getModelTemperatureControl(config.model, config.provider),
    [config.model, config.provider],
  );
  const [isSaving, setIsSaving] = useState(false);
  // staged-dirty：Provider 表单有未保存修改（定义见文件头「保存语义契约」）
  const [providerFormDirty, setProviderFormDirty] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isDoctorOpen, setIsDoctorOpen] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [providerConfigs, setProviderConfigs] = useState<ProviderConfigMap>({});
  const { thinkingCapabilities, patchCurrentModelSettings } = useModelThinkingSettings(
    config.provider,
    setProviderConfigs,
  );
  const [taskStrategy, setTaskStrategy] = useState<TaskModelStrategySettings | null>(null);
  // 本地 Provider「打开即自动发现」的去重闸：每个 Provider 一个会话只自动发现一次
  const autoDiscoveredRef = useRef<Set<string>>(new Set());
  // keyless provider（local/Ollama）端点探测结果：undefined=探测中，不能默认当已可用
  const [keylessReachability, setKeylessReachability] = useState<Partial<Record<string, boolean>>>({});
  const keylessProbedRef = useRef<Set<string>>(new Set());
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelId, setManualModelId] = useState('');
  const [manualModelLabel, setManualModelLabel] = useState('');
  const [defaultSelection, setDefaultSelection] = useState<DefaultModelSelection>({
    provider: config.provider,
    model: config.model,
  });
  const [settingDefaultModelId, setSettingDefaultModelId] = useState<string | null>(null);
  const [newProviderName, setNewProviderName] = useState('');
  const [newProviderBaseUrl, setNewProviderBaseUrl] = useState('');
  const [newProviderApiKey, setNewProviderApiKey] = useState('');
  const [newProviderProtocol, setNewProviderProtocol] = useState<ModelProviderProtocol>('openai');
  // Master-Detail：右侧面板是否处于「新增 Provider」模式
  const [isAddingProvider, setIsAddingProvider] = useState(false);

  // staged-dirty 上报：任一 staged 表单 handler 置位，保存成功复位；
  // unmount（切 tab / 关闭设置）时通知父层清除徽标与拦截状态。
  const markDirty = useCallback(() => setProviderFormDirty(true), []);
  useEffect(() => {
    onDirtyChange?.(providerFormDirty);
  }, [providerFormDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // Build provider display list with i18n names where available
  const providers = useMemo(() => {
    const providerTexts = modelText.providers as Record<string, { name?: string; description?: string }>;
    const builtInProviders = PROVIDER_MODELS.map((p) => ({
      id: p.id,
      ...resolveProviderText(p.id, providerTexts?.[p.id === 'claude' ? 'anthropic' : p.id], language, p),
      models: p.models,
    }));
    const seen = new Set(builtInProviders.map((provider) => provider.id));
    const customProviders = Object.entries(providerConfigs)
      .filter(([providerId]) => !seen.has(providerId as ModelProvider) && isDynamicCustomProviderId(providerId))
      .map(([providerId, providerConfig]) => buildProviderInfoFromSettings(providerId as ModelProvider, providerConfig))
      .filter((provider): provider is ProviderDisplayInfo => Boolean(provider));
    return [...builtInProviders, ...customProviders];
  }, [language, modelText.providers, providerConfigs]);

  useEffect(() => {
    let cancelled = false;
    ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get')
      .then((settings) => {
        if (!cancelled) {
          setProviderConfigs(settings?.models?.providers ?? {});
          setAppSettings(settings ?? null);
          setTaskStrategy(settings?.models?.taskStrategy ?? null);
          const defaultProvider = resolveConfiguredDefaultProvider(settings?.models, config.provider);
          const defaultProviderConfig = settings?.models?.providers?.[defaultProvider];
          setDefaultSelection({
            provider: defaultProvider,
            model: defaultProviderConfig?.model || config.model,
          });
        }
      })
      .catch((error: unknown) => {
        logger.warn('Failed to load provider settings', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (!cancelled) {
          setSettingsLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const migration = buildLegacyLongCatProviderMigration(config, providerConfigs);
    if (!migration) return;
    setProviderConfigs((prev) => ({ ...prev, ...migration.providerConfigs }));
    onChange(migration.config);
  }, [config, onChange, providerConfigs]);

  // Get models for current provider
  const currentProviderConfig = providerConfigs[config.provider];
  const currentProviderInfo = buildProviderInfoFromSettings(config.provider, currentProviderConfig);
  const effectiveProtocol = resolveProviderProtocol(config.provider, currentProviderConfig);
  const registryEndpoint = getProviderEndpointForProtocol(config.provider, effectiveProtocol) || '';
  const configuredBaseUrl = config.baseUrl ?? currentProviderConfig?.baseUrl ?? registryEndpoint;
  const effectiveBaseUrl = configuredBaseUrl || registryEndpoint;
  const showOfficialEndpointReset = hasCustomEndpointOverride(config.provider, configuredBaseUrl, effectiveProtocol);
  const isCustomProviderProtocolEditable = isDynamicCustomProviderId(config.provider) || config.provider === 'longcat';

  const currentModels = useMemo(
    () => getProviderRuntimeModels(currentProviderInfo, currentProviderConfig),
    [currentProviderInfo, currentProviderConfig],
  );
  const currentEnabledModels = useMemo(
    () => currentModels.filter((model) => model.enabled),
    [currentModels],
  );
  const filteredCurrentModels = useMemo(() => {
    const query = modelSearch.trim().toLowerCase();
    if (!query) return currentModels;
    return currentModels.filter((model) =>
      model.id.toLowerCase().includes(query) ||
      localizeModelLabel(model.id, model.label, language).toLowerCase().includes(query) ||
      model.capabilities.some((capability) => capability.toLowerCase().includes(query))
    );
  }, [currentModels, language, modelSearch]);
  const providerRows = useMemo(
    () => buildProviderManagementRows({ providers, config, providerConfigs, labels: modelText.helpers, language }),
    [providers, config, providerConfigs, modelText.helpers, language],
  );
  const orderedProviderRows = useMemo(() => orderProviderManagementRows(providerRows, defaultSelection.provider), [providerRows, defaultSelection.provider]);
  const selectedProviderRow = providerRows.find((provider) => provider.selected);
  const needsApiKey = providerRequiresApiKey(config.provider);
  const hasInputApiKey = Boolean(config.apiKey?.trim());
  const hasStoredApiKey = Boolean(currentProviderConfig?.apiKey || currentProviderConfig?.apiKeyConfigured);
  const hasApiKey = !needsApiKey || hasInputApiKey || hasStoredApiKey;

  // Master-Detail：按「是否已配置 Key」给左侧列表分组（local 等无需 Key 的视为已配置）；
  // 以最后一次 host settings get 为准——粘贴未保存的草稿不算「已有 Key」。
  const providerHasKey = useCallback(
    (providerId: ModelProvider) => hasSavedProviderKey(providerId, appSettings?.models.providers),
    [appSettings],
  );
  const keySaved = providerHasKey(config.provider);
  const configuredRows = useMemo(
    () => orderedProviderRows.filter((row) => providerHasKey(row.id)),
    [orderedProviderRows, providerHasKey],
  );
  const unconfiguredRows = useMemo(
    () => orderedProviderRows.filter((row) => !providerHasKey(row.id)),
    [orderedProviderRows, providerHasKey],
  );
  // 已粘贴未保存草稿的 provider：未配置组行尾改显「密钥尚未保存」
  const unsavedKeyProviderIds = useMemo(
    () => new Set(unconfiguredRows.filter((row) => isStagedApiKeyUnsaved(providerConfigs[row.id], true, false)).map((row) => row.id)),
    [unconfiguredRows, providerConfigs],
  );

  const patchCurrentProviderConfig = useCallback((patch: Partial<ModelProviderSettings>) => {
    setProviderConfigs((prev) => {
      const current = prev[config.provider] ?? { enabled: true };
      return {
        ...prev,
        [config.provider]: {
          ...current,
          ...patch,
          enabled: patch.enabled ?? current.enabled ?? true,
        },
      };
    });
  }, [config.provider]);

  const handleSelectProvider = useCallback((providerId: ModelProvider) => {
    const providerConfig = providerConfigs[providerId];
    const provider = buildProviderInfoFromSettings(providerId, providerConfig);
    const nextModel = resolveModelForProvider(provider, config.model, providerConfig);
    const nextRuntimeModel = getProviderRuntimeModels(provider, providerConfig).find((model) => model.id === nextModel);
    onChange({
      ...config,
      provider: providerId,
      model: nextModel,
      apiKey: providerConfig?.apiKey || '',
      baseUrl: providerConfig?.baseUrl || getProviderEndpointForProtocol(providerId, resolveProviderProtocol(providerId, providerConfig)) || '',
      protocol: resolveProviderProtocol(providerId, providerConfig),
      capabilities: nextRuntimeModel?.capabilities,
      maxTokens: nextRuntimeModel?.maxTokens ?? config.maxTokens,
    });
    setModelSearch('');
    setIsAddingProvider(false);
  }, [config, onChange, providerConfigs]);

  const modelPanelRef = useModelSettingsFocus(config.provider, settingsLoaded, isAddingProvider, handleSelectProvider);
  const handleApiKeyChange = useCallback((value: string) => {
    markDirty();
    patchCurrentProviderConfig({
      apiKey: value,
      apiKeyConfigured: value.trim() ? true : appSettings?.models.providers[config.provider]?.apiKeyConfigured,
    });
    onChange({ ...config, apiKey: value });
  }, [appSettings, config, markDirty, onChange, patchCurrentProviderConfig]);

  const handleBaseUrlChange = useCallback((value: string) => {
    markDirty();
    patchCurrentProviderConfig({ baseUrl: value });
    onChange({ ...config, baseUrl: value });
  }, [config, markDirty, onChange, patchCurrentProviderConfig]);

  // 并发上限是 per-provider 设置（不属于活动 ModelConfig），只写 providerConfig，
  // 由 Save 时随 currentProviderConfig 一起持久化到 settings.models.providers。
  const handleMaxConcurrentChange = useCallback((value: number | undefined) => {
    markDirty();
    patchCurrentProviderConfig({ maxConcurrent: value });
  }, [markDirty, patchCurrentProviderConfig]);
  const handleProxyModeChange = useCallback((mode: ProxyMode) => {
    markDirty();
    patchCurrentProviderConfig({ proxyMode: mode });
  }, [markDirty, patchCurrentProviderConfig]);
  const handleCapacityAutoSwitchChange = useCallback((enabled: boolean) => {
    markDirty();
    patchCurrentProviderConfig({ capacityAutoSwitch: enabled });
  }, [markDirty, patchCurrentProviderConfig]);
  const defaultMaxConcurrent = PROVIDER_CONCURRENCY_LIMITS[config.provider]?.maxConcurrent;

  const handleResetOfficialEndpoint = useCallback(() => {
    if (!registryEndpoint) {
      return;
    }
    markDirty();
    patchCurrentProviderConfig({ baseUrl: registryEndpoint });
    onChange({ ...config, baseUrl: registryEndpoint });
    toast.success(modelText.toast.officialEndpointRestored);
  }, [config, markDirty, modelText.toast.officialEndpointRestored, onChange, patchCurrentProviderConfig, registryEndpoint]);

  const handleDisplayNameChange = useCallback((value: string) => {
    if (isProviderIdentityManaged(currentProviderConfig)) {
      toast.warning(modelText.toast.managedNameWarning);
      return;
    }
    markDirty();
    patchCurrentProviderConfig({ displayName: value });
  }, [currentProviderConfig, markDirty, modelText.toast.managedNameWarning, patchCurrentProviderConfig]);
  const handleProviderIconChange = useCallback((value: string) => {
    if (isProviderIdentityManaged(currentProviderConfig)) {
      toast.warning(modelText.toast.managedIconWarning);
      return;
    }
    const result = validateProviderIcon(value);
    if (!result.valid) {
      toast.warning(describeProviderIconValidationError(result, modelText.helpers) ?? modelText.toast.invalidIconFallback);
      return;
    }
    markDirty();
    patchCurrentProviderConfig({ icon: result.normalized });
  }, [currentProviderConfig, markDirty, modelText.helpers, modelText.toast.invalidIconFallback, modelText.toast.managedIconWarning, patchCurrentProviderConfig]);
  const handleProviderIconImageUpload = useCallback(async (dataUrl: string) => {
    const result = await saveProviderIconAssetFromDataUrl({
      provider: config.provider,
      dataUrl,
    });
    toast.success(modelText.toast.iconSaved);
    return result.icon;
  }, [config.provider, modelText.toast.iconSaved]);
  const handleProviderFavoriteChange = useCallback((favorite: boolean) => {
    markDirty();
    patchCurrentProviderConfig({ favorite });
  }, [markDirty, patchCurrentProviderConfig]);

  const handleProviderProtocolChange = useCallback((protocol: ModelProviderProtocol) => {
    markDirty();
    patchCurrentProviderConfig({ protocol });
    if (config.provider === 'longcat') {
      const baseUrl = getProviderEndpointForProtocol(config.provider, protocol) || config.baseUrl;
      patchCurrentProviderConfig({ protocol, baseUrl });
      onChange({ ...config, protocol, baseUrl });
      return;
    }
    onChange({ ...config, protocol });
  }, [config, markDirty, onChange, patchCurrentProviderConfig]);

  const buildCurrentProviderConfigForSave = useCallback((modelId: string) => buildProviderConfigForSave({
    currentProviderConfig,
    baseUrl: effectiveBaseUrl,
    protocol: effectiveProtocol,
    displayName: currentProviderConfig?.displayName,
    icon: currentProviderConfig?.icon,
    favorite: currentProviderConfig?.favorite,
    model: modelId,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    models: currentProviderConfig?.models,
    apiKey: config.apiKey,
    needsApiKey,
    hasStoredApiKey,
  }), [
    config.apiKey,
    config.maxTokens,
    config.temperature,
    currentProviderConfig,
    effectiveBaseUrl,
    effectiveProtocol,
    hasStoredApiKey,
    needsApiKey,
  ]);

  const handleSetDefaultModel = useCallback(async (modelId: string) => {
    const selectedModel = currentModels.find((model) => model.id === modelId);
    const nextConfig = {
      ...config,
      model: modelId,
      capabilities: selectedModel?.capabilities ?? config.capabilities,
      maxTokens: selectedModel?.maxTokens ?? config.maxTokens,
    };
    const providerConfigForSave = buildCurrentProviderConfigForSave(modelId);

    setSettingDefaultModelId(modelId);
    try {
      await ipcService.invokeDomain(
        IPC_DOMAINS.SETTINGS,
        'set',
        buildDefaultModelSettingsUpdate(config.provider, providerConfigForSave)
      );
      patchCurrentProviderConfig({ model: modelId });
      onChange(nextConfig);
      setProviderConfigs((prev) => ({
        ...prev,
        [config.provider]: providerConfigForSave,
      }));
      setAppSettings((prev) => prev ? {
        ...prev,
        models: {
          ...prev.models,
          default: config.provider,
          defaultProvider: config.provider,
          providers: {
            ...prev.models.providers,
            [config.provider]: providerConfigForSave,
          },
        },
      } : prev);
      setDefaultSelection({ provider: config.provider, model: modelId });
      toast.success(modelText.toast.defaultModelUpdated);
    } catch (error) {
      logger.error('Failed to set default model', error);
      toast.error(modelText.toast.defaultModelSaveFailedPrefix + (error instanceof Error ? error.message : modelText.unknownError));
    } finally {
      setSettingDefaultModelId(null);
    }
  }, [buildCurrentProviderConfigForSave, config, currentModels, modelText.toast.defaultModelSaveFailedPrefix, modelText.toast.defaultModelUpdated, modelText.unknownError, onChange, patchCurrentProviderConfig]);

  const handleToggleModelEnabled = useCallback((model: RuntimeProviderModel, enabled: boolean) => {
    markDirty();
    patchCurrentModelSettings(model, { enabled });
    const nextModels = currentModels.map((item) =>
      item.id === model.id ? { ...item, enabled } : item
    );
    const nextEnabledModels = nextModels.filter((item) => item.enabled);
    let nextModelId = config.model;
    if (enabled && !currentEnabledModels.length) {
      nextModelId = model.id;
    }
    if (!enabled && config.model === model.id) {
      nextModelId = nextEnabledModels[0]?.id || model.id;
    }
    const selectedModel = nextModels.find((item) => item.id === nextModelId);
    onChange({
      ...config,
      model: nextModelId,
      capabilities: selectedModel?.capabilities ?? config.capabilities,
      maxTokens: selectedModel?.maxTokens ?? config.maxTokens,
    });
  }, [config, currentEnabledModels.length, currentModels, markDirty, onChange, patchCurrentModelSettings]);

  // Save config to backend
  const handleSave = async () => {
    setIsSaving(true);
    try {
      const providerConfigForSave = buildCurrentProviderConfigForSave(currentProviderConfig?.model || config.model);
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', buildProviderSettingsUpdate(config.provider, providerConfigForSave));
      setProviderConfigs((prev) => ({ ...prev, [config.provider]: providerConfigForSave }));
      setAppSettings((prev) => prev ? {
        ...prev,
        models: {
          ...prev.models,
          providers: {
            ...prev.models.providers,
            [config.provider]: providerConfigForSave,
          },
        },
      } : prev);
      try {
        const latestSettings = await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
        setProviderConfigs(latestSettings.models.providers);
        setAppSettings(latestSettings);
        const promotion = await buildProviderSavePromotion(config.provider, providerConfigForSave, latestSettings, appSettings);
        if (promotion) {
          await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', promotion.update);
          const promotedModel = promotion.config.model || config.model;
          patchCurrentProviderConfig({ model: promotedModel, models: promotion.config.models });
          if (promotion.config !== providerConfigForSave && promotedModel !== config.model) {
            const model = getProviderRuntimeModels(currentProviderInfo, promotion.config).find(({ id }) => id === promotedModel);
            onChange({ ...config, model: promotedModel, capabilities: model?.capabilities, maxTokens: model?.maxTokens ?? config.maxTokens });
          }
          const promotedTaskStrategy = promotion.update.models?.taskStrategy;
          if (promotedTaskStrategy) setTaskStrategy(promotedTaskStrategy);
          setDefaultSelection({ provider: config.provider, model: promotedModel });
          const promotedLabel = promotion.config === providerConfigForSave ? promotedModel : promotion.config.models?.[promotedModel]?.label || getModelLabel(currentModels, promotedModel);
          if (promotedTaskStrategy) toast.success(`${modelText.toast.defaultPromotedPrefix}${selectedProviderRow?.name || resolveProviderLabel(config.provider, providerConfigForSave.displayName, language)} / ${promotedLabel}`);
        }
      } catch (promoteError) {
        logger.warn('Failed to auto-promote default model after provider save', {
          error: promoteError instanceof Error ? promoteError.message : String(promoteError),
        });
      }
      logger.info('Config saved', { provider: config.provider });
      setProviderFormDirty(false);
      // 保存反馈走全站统一 toast 通道（替代原按钮强制绿色 2 秒的硬 hack）
      toast.success(modelText.toast.configSaved);
    } catch (error) {
      logger.error('Failed to save config', error);
      toast.error(modelText.toast.configSaveFailedPrefix + (error instanceof Error ? error.message : modelText.unknownError));
    } finally {
      setIsSaving(false);
    }
  };

  // 自动切换改为「改动即存」（静默，无保存按钮）：开关 / 三类模型的修改立即落盘。
  const persistTaskStrategy = useCallback(async (next: TaskModelStrategySettings) => {
    setTaskStrategy(next);
    const nextStrategy: TaskModelStrategySettings = { ...next, updatedAt: Date.now() };
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', {
        models: { taskStrategy: nextStrategy },
      });
      setAppSettings((prev) => prev ? {
        ...prev,
        models: { ...prev.models, taskStrategy: nextStrategy },
      } : prev);
    } catch (error) {
      logger.error('Failed to save task strategy', error);
      toast.error(modelText.toast.taskStrategySaveFailedPrefix + (error instanceof Error ? error.message : modelText.unknownError));
    }
  }, [modelText.toast.taskStrategySaveFailedPrefix, modelText.unknownError]);

  const persistMemoryRouting = useCallback(async (route: { provider: ModelProvider; model: string } | null) => {
    try {
      // route 为 null 时是显式清除（null 哨兵）：Host merge 遇 routing.memory=null 删除该键，回到跟随快速模型
      await ipcService.invokeDomain(IPC_DOMAINS.SETTINGS, 'set', {
        models: { routing: { memory: route } },
      });
      setAppSettings((prev) => {
        if (!prev) return prev;
        const routing = { ...prev.models.routing };
        if (route) routing.memory = route;
        else delete routing.memory;
        return {
          ...prev,
          models: { ...prev.models, routing },
        };
      });
    } catch (error) {
      logger.error('Failed to save memory model routing', error);
      toast.error(modelText.toast.memoryRoutingSaveFailedPrefix + (error instanceof Error ? error.message : modelText.unknownError));
    }
  }, [modelText.toast.memoryRoutingSaveFailedPrefix, modelText.unknownError]);

  const handleTestConnection = async () => {
    if (needsApiKey && !config.apiKey && !hasStoredApiKey) {
      toast.warning(modelText.toast.apiKeyRequired);
      return;
    }
    setIsTesting(true);
    try {
      const result = await ipcService.invokeDomain<{
        success: boolean;
        latencyMs: number;
        error?: { code: string; message: string; suggestion: string };
      }>(
        IPC_DOMAINS.PROVIDER,
        'test_connection',
        { provider: config.provider, apiKey: config.apiKey || '', baseUrl: effectiveBaseUrl, model: config.model, protocol: effectiveProtocol }
      );
      if (result?.success) {
        toast.success(`${modelText.toast.connectionSuccessPrefix}${result.latencyMs}${modelText.toast.connectionSuccessSuffix}`);
      } else if (result?.error) {
        toast.error(`${result.error.message}\n${result.error.suggestion}`);
      } else {
        toast.error(modelText.toast.connectionFailed);
      }
    } catch (err) {
      toast.error(modelText.toast.connectionTestFailedPrefix + (err instanceof Error ? err.message : modelText.unknownError) + modelText.toast.connectionTestFailedSuffix);
    } finally {
      setIsTesting(false);
    }
  };

  const handleDiscoverModels = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false;
    if (!effectiveBaseUrl) {
      if (!silent) toast.warning(modelText.toast.providerAddressRequired);
      return;
    }
    setIsDiscovering(true);
    try {
      const result = await ipcService.invokeDomain<DiscoverModelsResult>(
        IPC_DOMAINS.PROVIDER,
        'discover_models',
        { provider: config.provider, apiKey: config.apiKey || '', baseUrl: effectiveBaseUrl, protocol: effectiveProtocol }
      );

      // keyless provider 的发现结果同时就是端点可达性信号（启动 Ollama 后手动发现可翻正徽章）
      if (!providerRequiresApiKey(config.provider)) {
        setKeylessReachability((prev) => ({ ...prev, [config.provider]: Boolean(result?.success) }));
      }

      if (!result?.success) {
        if (!providerRequiresApiKey(config.provider)) {
          const discoveredAt = Date.now();
          setProviderConfigs((prev) => {
            const providerConfig = prev[config.provider] ?? { enabled: true };
            return {
              ...prev,
              [config.provider]: {
                ...providerConfig,
                enabled: true,
                available: false,
                discoveredAt,
                unavailableReason: result?.error?.message || modelText.toast.modelDiscoveryFailed,
                apiKeyConfigured: Boolean(providerConfig.apiKey),
                models: {},
              },
            };
          });
        }
        if (!silent) {
          const detail = result?.error?.suggestion ? `\n${result.error.suggestion}` : '';
          toast.error(`${result?.error?.message || modelText.toast.modelDiscoveryFailed}${detail}`);
        }
        return;
      }

      if (!result.models.length) {
        if (!providerRequiresApiKey(config.provider)) {
          const discoveredAt = Date.now();
          setProviderConfigs((prev) => {
            const providerConfig = prev[config.provider] ?? { enabled: true };
            return {
              ...prev,
              [config.provider]: {
                ...providerConfig,
                enabled: true,
                available: false,
                discoveredAt,
                unavailableReason: modelText.toast.noModelsReturned,
                apiKeyConfigured: Boolean(providerConfig.apiKey),
                models: {},
              },
            };
          });
        }
        if (!silent) toast.warning(modelText.toast.noModelsReturned);
        return;
      }

      const hasEnabledModel = currentEnabledModels.length > 0;
      const discoveredAt = Date.now();
      const firstDiscovered = result.models[0];

      setProviderConfigs((prev) => {
        const providerConfig = prev[config.provider] ?? { enabled: true };
        const nextModelMap: Record<string, ModelEntrySettings> = { ...providerConfig.models };
        result.models.forEach((model, index) => {
          const existing = nextModelMap[model.id];
          const shouldEnable = existing?.enabled ?? (!hasEnabledModel && index === 0);
          nextModelMap[model.id] = mergeDiscoveredModelEntry(existing, model, shouldEnable, discoveredAt);
        });
        return {
          ...prev,
          [config.provider]: {
            ...providerConfig,
            enabled: true,
            ...(!providerRequiresApiKey(config.provider)
              ? {
                  available: true,
                  discoveredAt,
                  unavailableReason: undefined,
                  apiKeyConfigured: Boolean(providerConfig.apiKey),
                }
              : config.apiKey?.trim()
              ? { apiKey: config.apiKey.trim(), apiKeyConfigured: true }
              : { apiKeyConfigured: hasStoredApiKey }),
            baseUrl: effectiveBaseUrl,
            model: providerConfig.model || config.model || firstDiscovered.id,
            models: nextModelMap,
          },
        };
      });

      if (!hasEnabledModel && firstDiscovered) {
        onChange({
          ...config,
          model: firstDiscovered.id,
          capabilities: firstDiscovered.capabilities,
          maxTokens: firstDiscovered.maxTokens ?? config.maxTokens,
        });
      }

      // 手动（非静默）发现把模型清单合入 staged 表单，随「保存配置」落盘，计为未保存修改；
      // 静默发现（local 自动探测）只读本地清单，不打扰 dirty 状态。
      if (!silent) markDirty();
      if (!silent) toast.success(`${modelText.toast.discoveredModelsPrefix}${result.models.length}${modelText.toast.discoveredModelsSuffix}`);
    } catch (error) {
      if (!silent) toast.error(modelText.toast.modelDiscoveryFailedPrefix + (error instanceof Error ? error.message : modelText.unknownError));
    } finally {
      setIsDiscovering(false);
    }
  }, [config, currentEnabledModels, effectiveBaseUrl, effectiveProtocol, hasStoredApiKey, markDirty, modelText.toast.discoveredModelsPrefix, modelText.toast.discoveredModelsSuffix, modelText.toast.modelDiscoveryFailed, modelText.toast.modelDiscoveryFailedPrefix, modelText.toast.noModelsReturned, modelText.toast.providerAddressRequired, modelText.unknownError, onChange]);

  // 本地 Ollama：选中即自动发现已装模型，下拉框出厂预填，避免用户手敲出幽灵模型名。
  // 本地清单零成本、随时可读，静默发现（失败不弹错），每个 Provider 一个会话只跑一次。
  useEffect(() => {
    if (!settingsLoaded) return;
    if (config.provider !== 'local') return;
    if (!effectiveBaseUrl) return;
    if (autoDiscoveredRef.current.has(config.provider)) return;
    autoDiscoveredRef.current.add(config.provider);
    void handleDiscoverModels({ silent: true });
  }, [settingsLoaded, config.provider, effectiveBaseUrl, handleDiscoverModels]);

  // keyless provider（local/Ollama）：列表展示前静默探测端点，没装/没起服务时
  // 不能在左侧列表挂"已可用"（dogfood 实测：全新机器显示已可用，选了连不上）。
  useEffect(() => {
    if (!settingsLoaded) return;
    let cancelled = false;
    providers
      .filter((provider) => !providerRequiresApiKey(provider.id))
      .forEach((provider) => {
        if (keylessProbedRef.current.has(provider.id)) return;
        keylessProbedRef.current.add(provider.id);
        const baseUrl = providerConfigs[provider.id]?.baseUrl
          || getProviderEndpointForProtocol(provider.id, 'openai')
          || '';
        ipcService.invokeDomain<DiscoverModelsResult>(
          IPC_DOMAINS.PROVIDER,
          'discover_models',
          { provider: provider.id, apiKey: '', baseUrl },
        )
          .then((result) => {
            if (!cancelled) {
              setKeylessReachability((prev) => ({ ...prev, [provider.id]: Boolean(result?.success) }));
            }
          })
          .catch(() => {
            if (!cancelled) {
              setKeylessReachability((prev) => ({ ...prev, [provider.id]: false }));
            }
          });
      });
    return () => {
      cancelled = true;
    };
  }, [settingsLoaded, providers, providerConfigs]);

  const handleAddProvider = useCallback(() => {
    markDirty();
    const displayName = newProviderName.trim();
    const baseUrl = newProviderBaseUrl.trim().replace(/\/+$/, '');
    const apiKey = newProviderApiKey.trim();
    if (!displayName) {
      toast.warning(modelText.toast.providerNameRequired);
      return;
    }
    if (!baseUrl) {
      toast.warning(modelText.toast.providerAddressRequired);
      return;
    }

    const providerId = createCustomProviderId(displayName, [
      ...PROVIDER_MODELS.map((provider) => provider.id),
      ...Object.keys(providerConfigs),
    ]);
    const modelId = newProviderProtocol === 'claude' ? 'claude-sonnet-4-6' : 'custom-model';
    const modelSettings = buildManualModelSettings(
      modelId,
      newProviderProtocol === 'claude' ? 'Claude Sonnet 4.6' : 'Custom Model',
    );
    const nextProviderConfig: ModelProviderSettings = {
      enabled: true,
      displayName,
      baseUrl,
      apiKey,
      protocol: newProviderProtocol,
      model: modelId,
      updatedAt: Date.now(),
      models: {
        [modelId]: modelSettings,
      },
    };

    setProviderConfigs((prev) => ({
      ...prev,
      [providerId]: nextProviderConfig,
    }));
    onChange({
      ...config,
      provider: providerId,
      model: modelId,
      apiKey,
      baseUrl,
      protocol: newProviderProtocol,
      capabilities: modelSettings.capabilities,
      maxTokens: modelSettings.maxTokens ?? config.maxTokens,
    });
    setNewProviderName('');
    setNewProviderBaseUrl('');
    setNewProviderApiKey('');
    setNewProviderProtocol('openai');
    setModelSearch('');
    setIsAddingProvider(false);
    toast.success(modelText.toast.providerAdded);
  }, [config, markDirty, modelText.toast.providerAdded, modelText.toast.providerAddressRequired, modelText.toast.providerNameRequired, newProviderApiKey, newProviderBaseUrl, newProviderName, newProviderProtocol, onChange, providerConfigs]);

  const handleAddManualModel = useCallback(() => {
    const modelId = manualModelId.trim();
    if (!modelId) {
      toast.warning(modelText.toast.modelIdRequired);
      return;
    }

    markDirty();
    const manualModel = buildManualModelSettings(modelId, manualModelLabel);
    setProviderConfigs((prev) => {
      const providerConfig = prev[config.provider] ?? { enabled: true };
      const existing = providerConfig.models?.[modelId];
      return {
        ...prev,
        [config.provider]: {
          ...providerConfig,
          enabled: true,
          ...(config.apiKey?.trim()
            ? { apiKey: config.apiKey.trim(), apiKeyConfigured: true }
            : { apiKeyConfigured: hasStoredApiKey }),
          baseUrl: effectiveBaseUrl,
          protocol: effectiveProtocol,
          models: {
            ...providerConfig.models,
            [modelId]: {
              ...manualModel,
              ...existing,
              enabled: true,
              label: manualModel.label,
            },
          },
        },
      };
    });
    setManualModelId('');
    setManualModelLabel('');
    setModelSearch('');
    toast.success(modelText.toast.modelAdded);
  }, [config, effectiveBaseUrl, effectiveProtocol, hasStoredApiKey, manualModelId, manualModelLabel, markDirty, modelText.toast.modelAdded, modelText.toast.modelIdRequired, onChange]);

  const providerTitle = selectedProviderRow?.name || resolveProviderLabel(config.provider, currentProviderConfig?.displayName, language);
  const providerIconPresets = getProviderIconPresets(config.provider);
  const providerIdentityManaged = isProviderIdentityManaged(currentProviderConfig);

  return (
    <SettingsPage
      title={modelText.title}
      description={modelText.description}
    >
      <WebModeBanner />

      {/* ── 按任务自动切换（置顶，默认关闭；改动即存）── */}
      <TaskStrategySettingsPanel
        settings={appSettings}
        providerConfigs={providerConfigs}
        config={config}
        defaultModel={defaultSelection}
        strategy={taskStrategy}
        disabled={isWebMode()}
        onChange={persistTaskStrategy}
        onMemoryRouteChange={persistMemoryRouting}
      />

      <ServiceTierCostNote provider={defaultSelection.provider} />

      {/* ── 模型提供商：左 Provider 列表 + 右详情 ── */}
      <SettingsSection
        title={modelText.providerSection.title} description={[modelText.providerSection.description, webNote].filter(Boolean).join(' ')}
        actions={
          <Button
            size="sm"
            variant={isAddingProvider ? 'secondary' : 'primary'}
            onClick={() => setIsAddingProvider(true)}
            disabled={isWebMode()} title={webNote}
            leftIcon={<Plus className="h-3.5 w-3.5" />}
          >
            {modelText.list.addProvider}
          </Button>
        }
      >
      <ModelKeyGuide settings={appSettings} defaultProvider={defaultSelection.provider} />
      <div className="grid gap-4 lg:grid-cols-[252px_minmax(0,1fr)] lg:items-start">
        <ProviderListPanel
          configuredRows={configuredRows}
          unconfiguredRows={unconfiguredRows}
          unsavedKeyProviderIds={unsavedKeyProviderIds}
          keylessReachability={keylessReachability}
          selectedProviderId={config.provider}
          defaultProviderId={defaultSelection.provider}
          isAddingProvider={isAddingProvider}
          onSelect={handleSelectProvider}
          onOpenDoctor={() => setIsDoctorOpen(true)}
        />

        <div ref={modelPanelRef} data-model-provider={config.provider} className="min-w-0 space-y-4">
          {isAddingProvider ? (
            <AddProviderCard
              name={newProviderName}
              protocol={newProviderProtocol}
              baseUrl={newProviderBaseUrl}
              apiKey={newProviderApiKey}
              onNameChange={setNewProviderName}
              onProtocolChange={setNewProviderProtocol}
              onBaseUrlChange={setNewProviderBaseUrl}
              onApiKeyChange={setNewProviderApiKey}
              onAddProvider={handleAddProvider}
            />
          ) : (
            <>
              <ProviderSettingsHeader
                title={providerTitle} providerConfig={currentProviderConfig}
                protocol={effectiveProtocol} baseUrl={effectiveBaseUrl}
                needsApiKey={needsApiKey} hasApiKey={hasApiKey} keySaved={keySaved}
                onEnabledChange={(enabled) => { markDirty(); patchCurrentProviderConfig({ enabled }); }}
              />

              {/* ── ① 连接 ── */}
              <ProviderConnectionSection
                providerDisplayName={currentProviderConfig?.displayName ?? ''}
                providerIcon={normalizeProviderIcon(currentProviderConfig?.icon) ?? ''}
                providerIconPresets={providerIconPresets}
                providerFavorite={currentProviderConfig?.favorite === true}
                providerIdentityManaged={providerIdentityManaged}
                providerNamePlaceholder={resolveProviderLabel(config.provider, currentProviderInfo?.name, language)}
                effectiveProtocol={effectiveProtocol}
                isCustomProviderProtocolEditable={isCustomProviderProtocolEditable}
                showOfficialEndpointReset={showOfficialEndpointReset}
                registryEndpoint={registryEndpoint}
                configuredBaseUrl={configuredBaseUrl}
                apiKey={config.apiKey || ''}
                needsApiKey={needsApiKey}
                hasStoredApiKey={hasStoredApiKey}
                isTesting={isTesting}
                canTestConnection={!needsApiKey || Boolean(config.apiKey) || hasStoredApiKey}
                onDisplayNameChange={handleDisplayNameChange}
                onProviderIconChange={handleProviderIconChange}
                onProviderIconImageUpload={handleProviderIconImageUpload}
                onProviderIconUploadError={(message) => toast.warning(message)}
                onProviderFavoriteChange={handleProviderFavoriteChange}
                onProviderProtocolChange={handleProviderProtocolChange}
                onResetOfficialEndpoint={handleResetOfficialEndpoint}
                onBaseUrlChange={handleBaseUrlChange}
                onApiKeyChange={handleApiKeyChange}
                onTestConnection={handleTestConnection}
              />

              {/* ── ② 模型（配好 Key 后展示） ── */}
              <ProviderModelsSection
                hasApiKey={hasApiKey}
                provider={config.provider}
                currentModels={currentModels}
                currentEnabledModels={currentEnabledModels}
                filteredCurrentModels={filteredCurrentModels}
                effectiveBaseUrl={effectiveBaseUrl}
                isDiscovering={isDiscovering}
                onDiscoverModels={() => handleDiscoverModels()}
                modelSearch={modelSearch}
                onModelSearchChange={setModelSearch}
                manualModelId={manualModelId}
                onManualModelIdChange={setManualModelId}
                manualModelLabel={manualModelLabel}
                onManualModelLabelChange={setManualModelLabel}
                onAddManualModel={handleAddManualModel}
                defaultSelection={defaultSelection}
                settingDefaultModelId={settingDefaultModelId}
                onSetDefaultModel={handleSetDefaultModel}
                onToggleModelEnabled={handleToggleModelEnabled}
                thinkingCapabilities={thinkingCapabilities}
                modelSettings={currentProviderConfig?.models}
                onThinkingChange={(model, thinking) => patchCurrentModelSettings(model, { thinking })}
              />

              {/* ── ③ 高级（折叠） ── */}
              {hasApiKey && (
                <ProviderAdvancedSection
                  maxConcurrent={currentProviderConfig?.maxConcurrent}
                  defaultMaxConcurrent={defaultMaxConcurrent}
                  proxyMode={currentProviderConfig?.proxyMode}
                  capacitySupported={getCapacityProbeKind(config.provider, resolveCapacityBaseUrl(config.baseUrl, currentProviderConfig?.baseUrl)) !== null}
                  capacityAutoSwitch={currentProviderConfig?.capacityAutoSwitch === true}
                  onCapacityAutoSwitchChange={handleCapacityAutoSwitchChange}
                  temperature={temperatureControl.temperature ?? config.temperature ?? MODEL.DEFAULT_TEMPERATURE}
                  temperatureReason={temperatureControl.reason}
                  onMaxConcurrentChange={handleMaxConcurrentChange}
                  onProxyModeChange={handleProxyModeChange}
                  onTemperatureChange={(temperature) => {
                    markDirty();
                    patchCurrentProviderConfig({ temperature });
                    onChange({ ...config, temperature });
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>
      </SettingsSection>

      {/* 吸底的包含块必须从视口内开始。窄屏下列表面板叠在表单上方，
          表单列的顶边会落到折叠线附近，sticky 拉不出那一列。 */}
      {!isAddingProvider && (
        <ProviderSaveBar
          dirty={providerFormDirty}
          apiKeyUnsaved={isStagedApiKeyUnsaved(currentProviderConfig, needsApiKey, keySaved)}
          saving={isSaving}
          disabled={isWebMode()}
          disabledTitle={webNote}
          providerTitle={providerTitle}
          onSave={handleSave}
        />
      )}

      <ProviderDoctorDialog
        isOpen={isDoctorOpen}
        onClose={() => setIsDoctorOpen(false)}
      />
    </SettingsPage>
  );
};
