import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type {
  ModelConfig,
  ModelEntrySettings,
  ModelProviderProtocol,
} from '@shared/contract';
import { getProviderEndpointForProtocol } from '@shared/constants';
import type { RuntimeProviderModel } from '@shared/modelRuntime';
import { IPC_DOMAINS } from '@shared/ipc';
import type { Translations } from '../../../../i18n';
import ipcService from '../../../../services/ipcService';
import { toast } from '../../../../hooks/useToast';
import {
  mergeDiscoveredModelEntry,
  providerRequiresApiKey,
  type DiscoverModelsResult,
  type ProviderConfigMap,
  type ProviderDisplayInfo,
} from './ModelSettings.helpers';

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
