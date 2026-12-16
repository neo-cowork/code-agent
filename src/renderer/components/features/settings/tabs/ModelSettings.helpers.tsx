import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { localizeModelLabel } from '../../../../i18n/modelLabelDisplay';
import { getProviderDisplayName } from '../../../../i18n/settingsVocabulary';
import type {
  AppSettings,
  ModelConfig,
  ModelCapability,
  ModelEntrySettings,
  ModelProvider,
  ModelProviderProtocol,
  ModelProviderSettings,
  TaskModelStrategySettings,
} from '@shared/contract';
import { getProviderEndpointForProtocol, getProviderInfo, PROVIDER_MODELS_MAP } from '@shared/constants';
import type { ProviderInfo, ProviderModelEntry } from '@shared/constants';
import {
  getEnabledProviderModels,
  getProviderRuntimeModels,
  hasConfiguredDefaultRuntimeModel,
  inferModelCapabilities,
  inferSupportsTool,
  isDynamicCustomProviderId,
  isPureGenerationModel,
  isRuntimeProviderAvailable,
  normalizeProviderIcon,
  type ProviderIconValidationResult,
  type RuntimeProviderModel,
} from '@shared/modelRuntime';
import { IPC_DOMAINS } from '@shared/ipc';
import type { Translations } from '../../../../i18n';
import { zh } from '../../../../i18n/zh';
import ipcService from '../../../../services/ipcService';
import { toast } from '../../../../hooks/useToast';
import { createLogger } from '../../../../utils/logger';

const logger = createLogger('ModelSettings');

export type ModelSettingsHelperLabels = typeof zh.settings.model.helpers;

export interface ProviderDisplayInfo {
  id: ModelProvider;
  name: string;
  description: string;
  models: ProviderModelEntry[];
}

export interface ProviderManagementRow {
  id: ModelProvider;
  name: string;
  icon?: string;
  favorite: boolean;
  description: string;
  modelCount: number;
  evalEligibleCount: number;
  defaultModel: string;
  endpoint: string;
  selected: boolean;
  selectedModelLabel: string;
  enabledModelCount: number;
  /** true=无需 API Key 的本地 provider，可用性取决于本地服务是否在跑而非 Key */
  keyless: boolean;
}

export type ProviderConfigMap = Partial<Record<string, ModelProviderSettings>>;

export interface DiscoverModelsResult {
  success: boolean;
  models: Array<{
    id: string;
    label: string;
    capabilities: ModelCapability[];
    maxTokens?: number;
    contextWindow?: number;
    supportsTool: boolean;
    supportsVision: boolean;
    supportsStreaming: boolean;
  }>;
  latencyMs: number;
  error?: { code: string; message: string; suggestion?: string };
}

export interface BuildProviderConfigForSaveOptions {
  currentProviderConfig?: ModelProviderSettings;
  baseUrl: string;
  protocol?: ModelProviderProtocol;
  displayName?: string;
  icon?: string;
  favorite?: boolean;
  model: string;
  temperature?: number;
  maxTokens?: number;
  models?: Record<string, ModelEntrySettings>;
  apiKey?: string;
  needsApiKey: boolean;
  hasStoredApiKey: boolean;
  updatedAt?: number;
}

export function describeProviderIconValidationError(
  result: ProviderIconValidationResult,
  labels: ModelSettingsHelperLabels = zh.settings.model.helpers,
): string | null {
  if (result.valid) return null;
  if (result.reason === 'image-too-large') {
    const sizeDetail = result.imageBytes !== undefined
      ? `${labels.iconSizePrefix}${(result.imageBytes / 1024).toFixed(1)}${labels.iconSizeMiddle}`
      : '';
    return `${sizeDetail}${labels.iconTooLarge}`;
  }
  if (result.reason === 'unsupported-asset-ref') {
    return labels.iconUnsupportedAssetRef;
  }
  return labels.iconUnsupportedValue;
}

export function isProviderIdentityManaged(providerConfig?: Pick<ModelProviderSettings, 'managedByCloud'> | null): boolean {
  return providerConfig?.managedByCloud === true;
}

export function buildProviderConfigForSave({
  currentProviderConfig,
  baseUrl,
  protocol,
  displayName,
  icon = currentProviderConfig?.icon,
  favorite = currentProviderConfig?.favorite,
  model,
  temperature,
  maxTokens,
  models,
  apiKey,
  needsApiKey,
  hasStoredApiKey,
  updatedAt = Date.now(),
}: BuildProviderConfigForSaveOptions): ModelProviderSettings {
  const providerIdentityManaged = isProviderIdentityManaged(currentProviderConfig);
  const providerConfigWithoutKey: ModelProviderSettings = {
    ...(currentProviderConfig ?? { enabled: true }),
  };
  delete providerConfigWithoutKey.apiKey;

  const nextConfig: ModelProviderSettings = {
    ...providerConfigWithoutKey,
    enabled: true,
    baseUrl,
    protocol,
    displayName: providerIdentityManaged ? currentProviderConfig?.displayName : displayName,
    icon: normalizeProviderIcon(providerIdentityManaged ? currentProviderConfig?.icon : icon),
    favorite,
    model,
    temperature,
    maxTokens,
    updatedAt,
    models,
    apiKeyConfigured: needsApiKey ? Boolean(apiKey?.trim() || hasStoredApiKey) : false,
  };

  if (apiKey?.trim()) {
    nextConfig.apiKey = apiKey.trim();
  }

  return nextConfig;
}

export function buildProviderSettingsUpdate(
  provider: ModelProvider,
  providerConfig: ModelProviderSettings,
): Partial<AppSettings> {
  return {
    models: {
      providers: {
        [provider]: providerConfig,
      },
    },
  } as Partial<AppSettings>;
}

/** 保存 provider 配置后，是否应把全局默认模型自动切到该 provider。
 *  默认指针与"已配置 provider"是两份状态：出厂默认（xiaomi/mimo）没 key 时，
 *  用户配好别家 key 后默认指针不会自己动，发送被门禁拦下（"明明配置了还说没配置"）。
 *  仅当刚保存的 provider 可用、且当前默认模型不可用时才接管，不抢用户已生效的默认。 */
function shouldPromoteProviderToDefault(
  provider: ModelProvider,
  providerConfig: ModelProviderSettings,
  settings: AppSettings | null | undefined,
): boolean {
  if (providerConfig.enabled === false) return false;
  if (!isRuntimeProviderAvailable(provider, providerConfig)) return false;
  return !hasConfiguredDefaultRuntimeModel(settings);
}

function pickDiscoveredDefaultModel(
  provider: ModelProvider,
  models: DiscoverModelsResult['models'],
): DiscoverModelsResult['models'][number] | undefined {
  const registryDefault = getProviderInfo(provider)?.defaultModel;
  const catalog = PROVIDER_MODELS_MAP[provider]?.models;
  return models.find(({ id }) => id === registryDefault)
    ?? models.find(({ id }) => catalog?.some((model) => model.id === id))
    ?? models[0];
}

async function resolvePromotionModel(
  provider: ModelProvider,
  config: ModelProviderSettings,
): Promise<ModelProviderSettings> {
  try {
    // The provider key has already been saved. Discovery resolves it in the host.
    const result = await ipcService.invokeDomain<DiscoverModelsResult>(IPC_DOMAINS.PROVIDER, 'discover_models', {
      provider, baseUrl: config.baseUrl, protocol: config.protocol, includeAllModels: true,
    });
    if (!result?.success) {
      logger.warn('Default model discovery failed during provider save', { provider, code: result?.error?.code });
      return config;
    }

    if (!result.models.length) {
      logger.warn('Default model discovery returned no models during provider save', { provider });
      return config;
    }

    // Discovered IDs can become keys in the persisted model settings object.
    const selectableModels = result.models.filter(({ id }) =>
      !Object.hasOwn(Object.prototype, id) && config.models?.[id]?.enabled !== false
    );
    const model = pickDiscoveredDefaultModel(provider, selectableModels);
    if (!model) {
      logger.warn('Default model discovery returned no selectable models during provider save', { provider });
      return config;
    }
    const existing = config.models?.[model.id];
    const catalog = PROVIDER_MODELS_MAP[provider]?.models;
    if (existing?.enabled || catalog?.some(({ id }) => id === model.id)) return { ...config, model: model.id };
    return {
      ...config,
      model: model.id,
      models: {
        ...config.models,
        [model.id]: mergeDiscoveredModelEntry(existing, model, true, config.updatedAt ?? Date.now()),
      },
    };
  } catch (error) {
    logger.warn('Default model discovery failed during provider save', { provider, errorType: error instanceof Error ? error.name : typeof error });
    return config;
  }
}

export async function buildProviderSavePromotion(
  provider: ModelProvider,
  config: ModelProviderSettings,
  latestSettings: AppSettings,
  previousSettings: AppSettings | null,
): Promise<{ config: ModelProviderSettings; update: Partial<AppSettings> } | undefined> {
  const previousConfig = previousSettings?.models.providers[provider];
  const shouldDiscover = !previousConfig?.model
    && Boolean(config.baseUrl)
    && hasCustomEndpointOverride(provider, config.baseUrl, config.protocol);

  // The just-saved key can make a factory default on this same provider look already configured.
  const beforeKeySave = (settings: AppSettings): AppSettings => ({
    ...settings,
    models: {
      ...settings.models,
      providers: { ...settings.models.providers, [provider]: previousConfig ?? { enabled: false } },
    },
  });
  const usePreviousAvailability = shouldDiscover && Boolean(previousSettings);
  if (!shouldPromoteProviderToDefault(provider, config, usePreviousAvailability ? beforeKeySave(latestSettings) : latestSettings)) return undefined;

  const resolvedConfig = shouldDiscover ? await resolvePromotionModel(provider, config) : config;
  // Read again after the network request so the promotion respects changes made during discovery.
  const currentSettings = shouldDiscover ? await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get') : latestSettings;
  const currentConfig = currentSettings.models.providers[provider];
  const latestConfig = latestSettings.models.providers[provider];
  if (currentConfig?.model !== latestConfig?.model
    || currentConfig?.baseUrl !== latestConfig?.baseUrl
    || currentConfig?.updatedAt !== latestConfig?.updatedAt) return undefined;

  const settingsForPromotion = usePreviousAvailability && resolvedConfig !== config ? beforeKeySave(currentSettings) : currentSettings;
  if (!shouldPromoteProviderToDefault(provider, resolvedConfig, settingsForPromotion)) return undefined;
  const currentMain = currentSettings.models.taskStrategy?.profiles.main;
  const latestMain = latestSettings.models.taskStrategy?.profiles.main;
  const mainChanged = currentMain?.provider !== latestMain?.provider || currentMain?.model !== latestMain?.model;
  const update = buildDefaultModelSettingsUpdate(provider, resolvedConfig, mainChanged ? null : settingsForPromotion);
  return { config: resolvedConfig, update };
}

/** promote 时一并接管的「任务主模型」档（FB-1800）：运行时的代码/文件/产物任务走
 *  profiles.main（modelDecision.applyStrategySlot），它不跟随默认模型指针。仅当当前
 *  main 档指向的 provider 运行时不可用（没 key）时，把 main 切到刚保存的 provider/model；
 *  main 已指向可用 provider（用户显式选过且能用）时不改写。reasoningEffort / maxTokens
 *  保留原 main 档的值。settings 缺省（手动「设为默认模型」路径）不接管。 */
function buildPromotedTaskStrategy(
  provider: ModelProvider,
  providerConfig: ModelProviderSettings,
  settings?: AppSettings | null,
): TaskModelStrategySettings | undefined {
  const strategy = settings?.models?.taskStrategy;
  const mainSlot = strategy?.profiles?.main;
  if (!strategy || !mainSlot) return undefined;
  if (isRuntimeProviderAvailable(mainSlot.provider, settings.models.providers?.[mainSlot.provider])) return undefined;
  const model = providerConfig.model || getProviderInfo(provider)?.defaultModel;
  if (!model) return undefined;
  return {
    ...strategy,
    profiles: {
      ...strategy.profiles,
      main: { ...mainSlot, provider, model },
    },
  };
}

export function buildDefaultModelSettingsUpdate(
  provider: ModelProvider,
  providerConfig: ModelProviderSettings,
  settings?: AppSettings | null,
): Partial<AppSettings> {
  const promotedTaskStrategy = buildPromotedTaskStrategy(provider, providerConfig, settings);
  return {
    models: {
      default: provider,
      defaultProvider: provider,
      providers: {
        [provider]: providerConfig,
      },
      ...(promotedTaskStrategy ? { taskStrategy: promotedTaskStrategy } : {}),
    },
  } as Partial<AppSettings>;
}

export function getModelLabel(models: ProviderModelEntry[], modelId: string): string {
  return models.find((model) => model.id === modelId)?.label || modelId;
}

export function resolveModelForProvider(
  provider: ProviderInfo | undefined,
  currentModel: string,
  providerConfig?: Partial<ModelProviderSettings>,
): string {
  if (!provider) {
    return currentModel;
  }
  const models = getEnabledProviderModels(provider, providerConfig);
  const selectableModels = models.length > 0 ? models : getProviderRuntimeModels(provider, providerConfig);
  if (selectableModels.some((model) => model.id === currentModel)) {
    return currentModel;
  }
  const registryDefault = getProviderInfo(provider.id)?.defaultModel;
  if (registryDefault && selectableModels.some((model) => model.id === registryDefault)) {
    return registryDefault;
  }
  return selectableModels[0]?.id || currentModel;
}

export function buildProviderManagementRows({
  providers,
  config,
  providerConfigs,
  labels = zh.settings.model.helpers,
  language,
}: {
  providers: ProviderDisplayInfo[];
  language: 'zh' | 'en';
  config: ModelConfig;
  providerConfigs?: ProviderConfigMap;
  labels?: ModelSettingsHelperLabels;
}): ProviderManagementRow[] {
  return providers.map((provider) => {
    const registryInfo = getProviderInfo(provider.id);
    const providerConfig = providerConfigs?.[provider.id];
    const runtimeModels = getProviderRuntimeModels(provider, providerConfig);
    const enabledModels = runtimeModels.filter((model) => model.enabled);
    const rowDefaultModel = providerConfig?.model || registryInfo?.defaultModel || runtimeModels[0]?.id || '-';
    const selectedModelId = config.provider === provider.id ? config.model : rowDefaultModel;
    return {
      id: provider.id,
      name: getProviderDisplayName(provider.id, providerConfig?.displayName, provider.name, language),
      ...(normalizeProviderIcon(providerConfig?.icon) ? { icon: normalizeProviderIcon(providerConfig?.icon) } : {}),
      favorite: providerConfig?.favorite === true,
      description: `${provider.description}${providerConfig?.protocol === 'claude' ? labels.claudeProtocolSuffix : ''}`,
      modelCount: runtimeModels.length,
      evalEligibleCount: provider.models.filter((model) => model.evalEligible !== false).length,
      enabledModelCount: enabledModels.length,
      defaultModel: rowDefaultModel,
      endpoint: providerConfig?.baseUrl || registryInfo?.endpoint || '-',
      selected: config.provider === provider.id,
      selectedModelLabel: localizeModelLabel(selectedModelId, getModelLabel(runtimeModels, selectedModelId), language),
      keyless: !providerRequiresApiKey(provider.id),
    };
  });
}

/** keyless provider（local/Ollama）的可用性展示：探测结果 → 状态 + 文案。
 *  undefined=探测未完成，不能直接展示成已可用（假性可用是 dogfood 实测踩坑）。 */
export function describeKeylessReadiness(
  reachable: boolean | undefined,
  labels: ModelSettingsHelperLabels = zh.settings.model.helpers,
): {
  state: 'checking' | 'running' | 'unavailable';
  label: string;
} {
  if (reachable === true) return { state: 'running', label: labels.keylessRunning };
  if (reachable === false) return { state: 'unavailable', label: labels.keylessUnavailable };
  return { state: 'checking', label: labels.keylessChecking };
}

export function getProtocolLabel(
  protocol: ModelProviderProtocol | undefined,
  labels: ModelSettingsHelperLabels = zh.settings.model.helpers,
): string {
  return protocol === 'claude' ? labels.protocolClaude : labels.protocolOpenai;
}

export function providerRequiresApiKey(providerId: ModelProvider): boolean {
  return providerId !== 'local';
}

export function isModelMetadataLocked(providerId: ModelProvider, model: RuntimeProviderModel): boolean {
  return model.source === 'catalog' && providerId !== 'custom' && !isDynamicCustomProviderId(providerId);
}

export function normalizeLongCatModelId(modelId?: string): string {
  return modelId?.toLowerCase() === 'longcat-2.0-preview'
    ? 'LongCat-2.0'
    : modelId || 'LongCat-2.0';
}

export function isLegacyLongCatProviderConfig(
  providerId: ModelProvider,
  providerConfig?: Partial<ModelProviderSettings>,
): boolean {
  if (providerId !== 'custom' || !providerConfig) {
    return false;
  }
  const baseUrl = providerConfig.baseUrl?.toLowerCase() || '';
  const displayName = providerConfig.displayName?.trim().toLowerCase() || '';
  return baseUrl.includes('api.longcat.chat') || displayName === 'longcat';
}

export function buildLegacyLongCatProviderMigration(
  config: ModelConfig,
  providerConfigs: ProviderConfigMap,
): { providerConfigs: ProviderConfigMap; config: ModelConfig } | null {
  const legacy = providerConfigs.custom;
  if (config.provider !== 'custom' || !isLegacyLongCatProviderConfig('custom', legacy)) return null;

  const model = normalizeLongCatModelId(legacy?.model || config.model);
  const protocol = legacy?.protocol ?? 'openai';
  const baseUrl = legacy?.baseUrl || getProviderEndpointForProtocol('longcat', protocol) || '';
  const legacyModelSettings = legacy?.models?.[legacy.model || ''] ?? legacy?.models?.[model];
  const capabilities: ModelCapability[] = ['general', 'code', 'reasoning', 'longContext'];
  const longcat: ModelProviderSettings = {
    ...(providerConfigs.longcat ?? { enabled: true }),
    ...(legacy ?? { enabled: true }),
    enabled: true,
    displayName: 'LongCat',
    protocol,
    baseUrl,
    model,
    models: {
      ...legacy?.models,
      [model]: {
        enabled: true,
        label: 'LongCat 2.0',
        capabilities,
        supportsTool: true,
        supportsVision: false,
        supportsStreaming: true,
        ...legacyModelSettings,
      },
    },
  };
  return {
    providerConfigs: {
      longcat,
      custom: {
        ...(providerConfigs.custom ?? { enabled: false }),
        enabled: false,
        displayName: 'Custom Provider',
        baseUrl: undefined,
        model: 'custom-model',
        models: undefined,
      },
    },
    config: {
      ...config,
      provider: 'longcat',
      model,
      baseUrl,
      protocol,
      apiKey: legacy?.apiKey || config.apiKey,
      capabilities: longcat.models?.[model]?.capabilities,
      maxTokens: longcat.models?.[model]?.maxTokens ?? config.maxTokens,
    },
  };
}

export function hasCustomEndpointOverride(
  providerId: ModelProvider,
  configuredBaseUrl?: string,
  protocol?: ModelProviderProtocol,
): boolean {
  if (providerId === 'custom' || isDynamicCustomProviderId(providerId)) {
    return false;
  }
  const officialEndpoint = getProviderEndpointForProtocol(providerId, protocol);
  if (!officialEndpoint) {
    return false;
  }
  const normalizeEndpoint = (value: string) => value.trim().replace(/\/+$/, '');
  return normalizeEndpoint(configuredBaseUrl ?? '') !== normalizeEndpoint(officialEndpoint);
}

// 默认 provider 置顶，其余保持稳定顺序（不再按「选中」排序，避免点击就跳到最前）。
export function orderProviderManagementRows(
  rows: ProviderManagementRow[],
  defaultProviderId?: string,
): ProviderManagementRow[] {
  if (!defaultProviderId) return rows;
  const def = rows.filter((row) => row.id === defaultProviderId);
  if (def.length === 0) return rows;
  const rest = rows.filter((row) => row.id !== defaultProviderId);
  return [...def, ...rest];
}

export function buildManualModelSettings(
  modelId: string,
  label?: string,
  discoveredAt = Date.now(),
): ModelEntrySettings {
  const trimmedId = modelId.trim();
  const capabilities = inferModelCapabilities(trimmedId);
  return {
    label: label?.trim() || trimmedId,
    enabled: true,
    capabilities,
    supportsTool: inferSupportsTool(trimmedId, capabilities),
    supportsVision: capabilities.includes('vision'),
    supportsStreaming: true,
    discoveredAt,
  };
}

/**
 * 重发现时合并单个模型条目。
 * 纯生成模型（新推断判定）用新推断 caps 覆盖已存（修正旧 vision 误标 + 补 gen 标签 + 移出聊天）；
 * 聊天/混合模型保留已存 caps（不丢 API 来源的 vision 等）。其余结构字段保留用户已存偏好。
 */
export function mergeDiscoveredModelEntry(
  existing: ModelEntrySettings | undefined,
  discovered: {
    id: string;
    label: string;
    capabilities: ModelCapability[];
    maxTokens?: number;
    contextWindow?: number;
    supportsTool?: boolean;
    supportsVision?: boolean;
    supportsStreaming?: boolean;
  },
  shouldEnable: boolean,
  discoveredAt: number,
): ModelEntrySettings {
  const overwriteGenCaps = isPureGenerationModel(discovered.capabilities);
  const capabilities = overwriteGenCaps
    ? discovered.capabilities
    : (existing?.capabilities || discovered.capabilities);
  return {
    ...existing,
    label: existing?.label || discovered.label,
    enabled: shouldEnable,
    capabilities,
    maxTokens: existing?.maxTokens ?? discovered.maxTokens,
    contextWindow: existing?.contextWindow ?? discovered.contextWindow,
    supportsTool: overwriteGenCaps
      ? (discovered.supportsTool ?? false)
      : (existing?.supportsTool ?? discovered.supportsTool),
    supportsVision: overwriteGenCaps
      ? capabilities.includes('vision')
      : (existing?.supportsVision ?? discovered.supportsVision),
    supportsStreaming: existing?.supportsStreaming ?? discovered.supportsStreaming,
    discoveredAt,
  };
}

export function createCustomProviderId(name: string, existingIds: Iterable<string>): ModelProvider {
  const existing = new Set(existingIds);
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const baseId = `custom-${slug || 'provider'}`;
  let candidate = baseId;
  let suffix = 2;
  while (existing.has(candidate)) {
    candidate = `${baseId}-${suffix}`;
    suffix += 1;
  }
  return candidate as ModelProvider;
}

export function useModelSettingsDiscovery(args: {
  settingsLoaded: boolean;
  config: ModelConfig;
  onChange: (config: ModelConfig) => void;
  providers: ProviderDisplayInfo[];
  providerConfigs: ProviderConfigMap;
  setProviderConfigs: Dispatch<SetStateAction<ProviderConfigMap>>;
  currentEnabledModels: RuntimeProviderModel[];
  effectiveBaseUrl: string;
  effectiveProtocol: ModelProviderProtocol;
  hasStoredApiKey: boolean;
  markDirty: () => void;
  modelText: Translations['settings']['model'];
}): {
  isDiscovering: boolean;
  keylessReachability: Partial<Record<string, boolean>>;
  handleDiscoverModels: (options?: { silent?: boolean }) => Promise<void>;
} {
  const {
    settingsLoaded,
    config,
    onChange,
    providers,
    providerConfigs,
    setProviderConfigs,
    currentEnabledModels,
    effectiveBaseUrl,
    effectiveProtocol,
    hasStoredApiKey,
    markDirty,
    modelText,
  } = args;

  const [isDiscovering, setIsDiscovering] = useState(false);
  const autoDiscoveredRef = useRef<Set<string>>(new Set());
  const [keylessReachability, setKeylessReachability] = useState<Partial<Record<string, boolean>>>({});
  const keylessProbedRef = useRef<Set<string>>(new Set());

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
        { provider: config.provider, apiKey: config.apiKey || '', baseUrl: effectiveBaseUrl, protocol: effectiveProtocol },
      );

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

      if (!silent) markDirty();
      if (!silent) toast.success(`${modelText.toast.discoveredModelsPrefix}${result.models.length}${modelText.toast.discoveredModelsSuffix}`);
    } catch (error) {
      if (!silent) toast.error(modelText.toast.modelDiscoveryFailedPrefix + (error instanceof Error ? error.message : modelText.unknownError));
    } finally {
      setIsDiscovering(false);
    }
  }, [
    config,
    currentEnabledModels,
    effectiveBaseUrl,
    effectiveProtocol,
    hasStoredApiKey,
    markDirty,
    modelText.toast.discoveredModelsPrefix,
    modelText.toast.discoveredModelsSuffix,
    modelText.toast.modelDiscoveryFailed,
    modelText.toast.modelDiscoveryFailedPrefix,
    modelText.toast.noModelsReturned,
    modelText.toast.providerAddressRequired,
    modelText.unknownError,
    onChange,
    setProviderConfigs,
  ]);

  useEffect(() => {
    if (!settingsLoaded) return;
    if (config.provider !== 'local') return;
    if (!effectiveBaseUrl) return;
    if (autoDiscoveredRef.current.has(config.provider)) return;
    autoDiscoveredRef.current.add(config.provider);
    void handleDiscoverModels({ silent: true });
  }, [settingsLoaded, config.provider, effectiveBaseUrl, handleDiscoverModels]);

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

  return {
    isDiscovering,
    keylessReachability,
    handleDiscoverModels,
  };
}
