import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, ModelConfig, ModelProviderProtocol } from '@shared/contract';
import { getProviderEndpointForProtocol } from '@shared/constants';
import { resolveProviderProtocol } from '@shared/modelRuntime';
import {
  buildSavedProviderConnectionKey,
  type LiveCatalogModelOverlay,
} from '@shared/liveModelCatalogMerge';
import { interpolate } from '../../../../i18n/interpolate';
import type { Translations } from '../../../../i18n';
import { toast } from '../../../../hooks/useToast';
import {
  getMatchingLiveCatalogEntry,
  useLiveModelCatalogStore,
} from '../../../../stores/liveModelCatalogStore';

export function useModelSettingsLiveCatalog(args: {
  settingsLoaded: boolean;
  appSettings: AppSettings | null;
  config: ModelConfig;
  keySaved: boolean;
  hasDraftKeyInput: boolean;
  effectiveBaseUrl: string;
  effectiveProtocol: ModelProviderProtocol;
  toastText: Translations['settings']['model']['toast'];
}): {
  isSavedLiveRefreshMode: boolean;
  liveModels: LiveCatalogModelOverlay | undefined;
  isLiveRefreshing: boolean;
  liveRefreshStatus: string | null;
  handleRefreshLiveModels: () => Promise<void>;
} {
  const {
    settingsLoaded,
    appSettings,
    config,
    keySaved,
    hasDraftKeyInput,
    effectiveBaseUrl,
    effectiveProtocol,
    toastText,
  } = args;

  const entries = useLiveModelCatalogStore((state) => state.entries);
  const syncProviderOnOpen = useLiveModelCatalogStore((state) => state.syncProviderOnOpen);
  const refreshProvider = useLiveModelCatalogStore((state) => state.refreshProvider);

  const savedProviderConfig = appSettings?.models?.providers?.[config.provider];
  const savedProtocol = resolveProviderProtocol(config.provider, savedProviderConfig);
  const savedBaseUrl = (
    savedProviderConfig?.baseUrl?.trim()
    || getProviderEndpointForProtocol(config.provider, savedProtocol)
    || ''
  ).replace(/\/+$/, '');
  const savedConnectionKey = useMemo(
    () => buildSavedProviderConnectionKey(config.provider, savedProviderConfig),
    [config.provider, savedProviderConfig],
  );

  const normalizedDraftBaseUrl = effectiveBaseUrl.trim().replace(/\/+$/, '');
  const isSavedLiveRefreshMode = Boolean(
    settingsLoaded
    && config.provider !== 'local'
    && keySaved
    && savedBaseUrl
    && !hasDraftKeyInput
    && normalizedDraftBaseUrl === savedBaseUrl
    && effectiveProtocol === savedProtocol,
  );

  const [statusRecord, setStatusRecord] = useState<{ key: string; message: string } | null>(null);

  const prevSyncStateRef = useRef<{
    provider: ModelConfig['provider'];
    wasEligible: boolean;
    connectionKey: string;
  } | null>(null);

  // Trigger open-time snapshot + background liveCatalog sync when settings load, when switching
  // to a saved provider, or when an already-saved provider's connectionKey changes (e.g. after
  // saving config or setting default model). Do not auto-sync on first-time unsaved -> saved
  // transitions during initial key save so handleSave flows remain unaffected.
  useEffect(() => {
    if (!settingsLoaded) return;
    const prev = prevSyncStateRef.current;
    const providerChanged = prev?.provider !== config.provider;
    const savedKeyChangedWhileAlreadySaved = Boolean(
      prev?.provider === config.provider
      && prev.wasEligible
      && prev.connectionKey !== savedConnectionKey,
    );
    prevSyncStateRef.current = {
      provider: config.provider,
      wasEligible: isSavedLiveRefreshMode,
      connectionKey: savedConnectionKey,
    };
    if (!isSavedLiveRefreshMode) return;
    if (!providerChanged && !savedKeyChangedWhileAlreadySaved) return;
    void syncProviderOnOpen({
      provider: config.provider,
      baseUrl: savedBaseUrl,
      protocol: savedProtocol,
      connectionKey: savedConnectionKey,
    });
  }, [
    settingsLoaded,
    config.provider,
    isSavedLiveRefreshMode,
    savedBaseUrl,
    savedProtocol,
    savedConnectionKey,
    syncProviderOnOpen,
  ]);

  const matchingEntry = isSavedLiveRefreshMode
    ? getMatchingLiveCatalogEntry(entries, config.provider, savedConnectionKey)
    : undefined;

  const liveModels = useMemo<LiveCatalogModelOverlay | undefined>(
    () => (matchingEntry && matchingEntry.models !== null
      ? { models: matchingEntry.models, confirmed: matchingEntry.confirmed }
      : undefined),
    [matchingEntry],
  );
  const isLiveRefreshing = Boolean(matchingEntry?.refreshing);
  const liveRefreshStatus = isSavedLiveRefreshMode && statusRecord?.key === savedConnectionKey
    ? statusRecord.message
    : null;

  const handleRefreshLiveModels = useCallback(async () => {
    if (!isSavedLiveRefreshMode || !savedBaseUrl) return;
    const outcome = await refreshProvider({
      provider: config.provider,
      baseUrl: savedBaseUrl,
      protocol: savedProtocol,
      connectionKey: savedConnectionKey,
    });
    if (outcome.status === 'superseded') return;
    if (outcome.status === 'updated') {
      const message = interpolate(toastText.liveModelsRefreshed, { count: outcome.count });
      setStatusRecord({ key: savedConnectionKey, message });
      toast.success(message);
      return;
    }
    if (outcome.status === 'retained_cache') {
      const message = toastText.liveModelsRetainedCache;
      setStatusRecord({ key: savedConnectionKey, message });
      toast.warning(message);
      return;
    }
    const message = toastText.liveModelsRetainedFallback;
    setStatusRecord({ key: savedConnectionKey, message });
    toast.error(message);
  }, [
    config.provider,
    isSavedLiveRefreshMode,
    refreshProvider,
    savedBaseUrl,
    savedConnectionKey,
    savedProtocol,
    toastText.liveModelsRefreshed,
    toastText.liveModelsRetainedCache,
    toastText.liveModelsRetainedFallback,
  ]);

  return {
    isSavedLiveRefreshMode,
    liveModels,
    isLiveRefreshing,
    liveRefreshStatus,
    handleRefreshLiveModels,
  };
}
