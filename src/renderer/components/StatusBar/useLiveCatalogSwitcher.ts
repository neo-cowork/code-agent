import { useEffect, useMemo } from 'react';
import type { AppSettings, ModelProvider } from '@shared/contract';
import type { AgentEngineKind } from '@shared/contract/agentEngine';
import {
  isCurrentModelConfirmedRetired,
  resolveEligibleLiveCatalogTargets,
  type LiveCatalogModelOverlay,
} from '@shared/liveModelCatalogMerge';
import {
  getMatchingLiveCatalogEntry,
  useLiveModelCatalogStore,
} from '../../stores/liveModelCatalogStore';
import { QUICK_SWITCH_PROVIDERS } from './modelSwitcherHelpers';

interface RetiredCurrentModelInfo {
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
}): {
  liveModelsByProvider: Partial<Record<string, LiveCatalogModelOverlay>>;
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
    const next: Partial<Record<string, LiveCatalogModelOverlay>> = {};
    for (const target of eligibleTargets) {
      const entry = getMatchingLiveCatalogEntry(entries, target.provider, target.connectionKey);
      if (entry && entry.models !== null) {
        next[target.provider] = {
          models: entry.models,
          confirmed: entry.confirmed,
        };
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

    const retired = isCurrentModelConfirmedRetired({
      displayModel,
      snapshot: entry,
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
    showModelSettingsPrompt,
  ]);

  return { liveModelsByProvider, retiredCurrentModel };
}
