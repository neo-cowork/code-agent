import { useEffect, useMemo } from 'react';
import type { AppSettings, ModelProvider } from '@shared/contract';
import type { AgentEngineKind } from '@shared/contract/agentEngine';
import {
  buildProviderInfoFromSettings,
  getProviderRuntimeModels,
} from '@shared/modelRuntime';
import {
  isCurrentModelConfirmedRetired,
  resolveEligibleLiveCatalogTargets,
  type LiveCatalogModelSnapshot,
} from '@shared/liveModelCatalogMerge';
import {
  getMatchingLiveCatalogEntry,
  useLiveModelCatalogStore,
} from '../../stores/liveModelCatalogStore';
import { QUICK_SWITCH_PROVIDERS } from './modelSwitcherHelpers';

export interface RetiredCurrentModelInfo {
  provider: ModelProvider;
  model: string;
}

export function useLiveCatalogSwitcher(args: {
  open: boolean;
  settingsLoaded: boolean;
  modelSettings: AppSettings | null;
  modelProviderInclusions: readonly ModelProvider[];
  displayProvider: ModelProvider;
  displayModel: string;
  engineKind: AgentEngineKind;
  showModelSettingsPrompt: boolean;
  overrideAdaptive: boolean;
  overrideModel: string | null;
}): {
  liveModelsByProvider: Partial<Record<string, readonly LiveCatalogModelSnapshot[]>>;
  retiredCurrentModel: RetiredCurrentModelInfo | null;
} {
  const {
    open,
    settingsLoaded,
    modelSettings,
    modelProviderInclusions,
    displayProvider,
    displayModel,
    engineKind,
    showModelSettingsPrompt,
    overrideAdaptive,
    overrideModel,
  } = args;

  const entries = useLiveModelCatalogStore((state) => state.entries);
  const syncProviderOnOpen = useLiveModelCatalogStore((state) => state.syncProviderOnOpen);

  const eligibleTargets = useMemo(
    () => resolveEligibleLiveCatalogTargets(modelSettings, QUICK_SWITCH_PROVIDERS, modelProviderInclusions),
    [modelProviderInclusions, modelSettings],
  );

  useEffect(() => {
    if (!open || engineKind !== 'native' || !settingsLoaded || !modelSettings || eligibleTargets.length === 0) {
      return;
    }
    for (const target of eligibleTargets) {
      void syncProviderOnOpen(target);
    }
  }, [eligibleTargets, engineKind, modelSettings, open, settingsLoaded, syncProviderOnOpen]);

  const liveModelsByProvider = useMemo(() => {
    const next: Partial<Record<string, readonly LiveCatalogModelSnapshot[]>> = {};
    for (const target of eligibleTargets) {
      const entry = getMatchingLiveCatalogEntry(entries, target.provider, target.connectionKey);
      if (entry && entry.models !== null) {
        next[target.provider] = entry.models;
      }
    }
    return next;
  }, [eligibleTargets, entries]);

  const retiredCurrentModel = useMemo<RetiredCurrentModelInfo | null>(() => {
    if (
      engineKind !== 'native'
      || showModelSettingsPrompt
      || overrideAdaptive
      || !modelSettings
      || !displayProvider
      || !displayModel
    ) {
      return null;
    }
    const target = eligibleTargets.find((item) => item.provider === displayProvider);
    if (!target) return null;
    const entry = getMatchingLiveCatalogEntry(entries, displayProvider, target.connectionKey);
    if (!entry) return null;

    const providerConfig = modelSettings.models?.providers?.[displayProvider];
    const providerInfo = buildProviderInfoFromSettings(displayProvider, providerConfig);
    const baselineModelIds = new Set(
      getProviderRuntimeModels(providerInfo, providerConfig).map((model) => model.id),
    );
    const retired = isCurrentModelConfirmedRetired({
      displayModel,
      providerConfig,
      snapshot: entry,
      baselineModelIds,
      hasExplicitSelection: overrideModel === displayModel,
    });
    return retired ? { provider: displayProvider, model: displayModel } : null;
  }, [
    displayModel,
    displayProvider,
    eligibleTargets,
    engineKind,
    entries,
    modelSettings,
    overrideAdaptive,
    overrideModel,
    showModelSettingsPrompt,
  ]);

  return { liveModelsByProvider, retiredCurrentModel };
}
