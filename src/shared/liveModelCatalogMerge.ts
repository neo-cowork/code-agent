import type {
  AppSettings,
  ModelCapability,
  ModelProvider,
  ModelProviderProtocol,
  ModelProviderSettings,
} from './contract';
import {
  getModelDisplayLabel,
  getProviderEndpointForProtocol,
  type ModelPricingEntry,
  type ProviderInfo,
} from './constants';
import {
  getProviderRuntimeModels,
  inferModelCapabilities,
  inferSupportsTool,
  isDynamicCustomProviderId,
  isRuntimeProviderAvailable,
  resolveProviderProtocol,
  type RuntimeProviderModel,
} from './modelRuntime';

export interface LiveCatalogModelSnapshot {
  id: string;
  label: string;
  capabilities: ModelCapability[];
  maxTokens?: number;
  contextWindow?: number;
  supportsTool: boolean;
  supportsVision: boolean;
  supportsStreaming: boolean;
  pricing?: ModelPricingEntry | null;
}

export interface LiveCatalogModelOverlay {
  models: readonly LiveCatalogModelSnapshot[];
  confirmed: boolean;
}

export interface LiveCatalogTarget {
  provider: ModelProvider;
  baseUrl: string;
  protocol: ModelProviderProtocol;
  connectionKey: string;
}

interface LiveCatalogConfirmedSnapshot {
  models: readonly LiveCatalogModelSnapshot[] | null;
  confirmed: boolean;
  seenModelIds: readonly string[];
  confirmedRemovedIds?: readonly string[];
}

export function buildSavedProviderConnectionKey(
  providerId: string,
  providerConfig?: Partial<ModelProviderSettings> | null,
): string {
  const protocol = resolveProviderProtocol(providerId as ModelProvider, providerConfig ?? undefined);
  const rawBaseUrl = providerConfig?.baseUrl?.trim()
    || getProviderEndpointForProtocol(providerId, protocol)
    || '';
  const normalizedBaseUrl = rawBaseUrl.replace(/\/+$/, '');
  const updatedAt = providerConfig?.updatedAt ?? 0;
  const keyState = `${providerConfig?.apiKeyConfigured === true ? '1' : '0'}:${providerConfig?.apiKeySource ?? ''}`;
  return `${providerId}|${normalizedBaseUrl}|${protocol}|${keyState}|${updatedAt}`;
}

export function resolveEligibleLiveCatalogTargets(
  settings: AppSettings | null | undefined,
  providerIds: readonly ModelProvider[],
  includeDisabledProviders: readonly ModelProvider[] = [],
): LiveCatalogTarget[] {
  if (!settings) return [];
  const includedDisabled = new Set(includeDisabledProviders);
  const dynamicProviderIds = (Object.keys(settings.models?.providers ?? {}) as ModelProvider[])
    .filter(isDynamicCustomProviderId);
  const candidateIds = Array.from(new Set<ModelProvider>([...providerIds, ...dynamicProviderIds]));
  const targets: LiveCatalogTarget[] = [];

  for (const providerId of candidateIds) {
    if (providerId === 'local') continue;
    const providerConfig = settings.models?.providers?.[providerId];
    if (!providerConfig) continue;
    if (providerConfig.enabled === false && !includedDisabled.has(providerId)) continue;
    if (!isRuntimeProviderAvailable(providerId, providerConfig)) continue;

    const protocol = resolveProviderProtocol(providerId, providerConfig);
    const baseUrl = (
      providerConfig.baseUrl?.trim()
      || getProviderEndpointForProtocol(providerId, protocol)
      || ''
    ).replace(/\/+$/, '');
    if (!baseUrl) continue;

    targets.push({
      provider: providerId,
      baseUrl,
      protocol,
      connectionKey: buildSavedProviderConnectionKey(providerId, providerConfig),
    });
  }

  return targets;
}

export function getProviderRuntimeModelsWithLiveCatalog(
  provider: ProviderInfo | undefined,
  providerConfig: Partial<ModelProviderSettings> | undefined,
  liveOverlay: LiveCatalogModelOverlay | undefined,
): RuntimeProviderModel[] {
  if (liveOverlay === undefined) {
    return getProviderRuntimeModels(provider, providerConfig);
  }
  if (!provider) return [];

  const catalogById = new Map(provider.models.map((entry) => [entry.id, entry]));
  const result: RuntimeProviderModel[] = [];
  const seen = new Set<string>();

  for (const liveModel of liveOverlay.models) {
    if (!liveModel.id || seen.has(liveModel.id)) continue;
    seen.add(liveModel.id);

    const catalogEntry = catalogById.get(liveModel.id);
    const override = providerConfig?.models?.[liveModel.id];
    const capabilities: ModelCapability[] = override?.capabilities
      ?? (liveModel.capabilities.length > 0 ? liveModel.capabilities : inferModelCapabilities(liveModel.id));
    const supportsVision = override?.supportsVision ?? liveModel.supportsVision ?? capabilities.includes('vision');
    const supportsTool = override?.supportsTool ?? liveModel.supportsTool ?? inferSupportsTool(liveModel.id, capabilities);

    result.push({
      id: liveModel.id,
      label: override?.label?.trim() || liveModel.label || catalogEntry?.label || getModelDisplayLabel(liveModel.id),
      enabled: override?.enabled !== false,
      capabilities,
      maxTokens: override?.maxTokens ?? liveModel.maxTokens,
      contextWindow: override?.contextWindow ?? liveModel.contextWindow,
      supportsTool,
      supportsVision,
      supportsStreaming: override?.supportsStreaming ?? liveModel.supportsStreaming ?? true,
      source: catalogEntry ? 'catalog' : 'discovered',
      ...(liveModel.pricing !== undefined ? { pricing: liveModel.pricing } : {}),
    });
  }

  // Only a fresh, host-confirmed snapshot may authoritatively remove models present in
  // baseline settings/built-in config. Stale or pending-recheck snapshots union with baseline
  // so baseline selectable models never disappear across expired caches or failed refreshes.
  if (!liveOverlay.confirmed) {
    for (const baselineModel of getProviderRuntimeModels(provider, providerConfig)) {
      if (seen.has(baselineModel.id)) continue;
      seen.add(baselineModel.id);
      result.push(baselineModel);
    }
  }

  return result;
}

export function isCurrentModelConfirmedRetired(args: {
  displayModel: string;
  snapshot?: LiveCatalogConfirmedSnapshot | null;
}): boolean {
  const { displayModel, snapshot } = args;
  if (!displayModel || !snapshot || !snapshot.confirmed || snapshot.models === null) {
    return false;
  }
  if (snapshot.models.some((model) => model.id === displayModel)) {
    return false;
  }
  return (
    snapshot.seenModelIds.includes(displayModel)
    || Boolean(snapshot.confirmedRemovedIds?.includes(displayModel))
  );
}
