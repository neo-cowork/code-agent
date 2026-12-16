import { create } from 'zustand';
import { IPC_DOMAINS } from '@shared/ipc';
import type {
  LiveCatalogModelSnapshot,
  LiveCatalogTarget,
} from '@shared/liveModelCatalogMerge';
import ipcService from '../services/ipcService';

interface LiveDiscoverModelsResult {
  success: boolean;
  models: LiveCatalogModelSnapshot[];
  latencyMs: number;
  error?: { code: string; message: string; suggestion?: string };
  source?: 'live' | 'cache' | 'builtin';
  stale?: boolean;
  pendingRecheck?: boolean;
  confirmedRemovedIds?: string[];
}

interface LiveCatalogProviderEntry {
  connectionKey: string;
  models: LiveCatalogModelSnapshot[] | null;
  source: 'live' | 'cache' | null;
  stale: boolean;
  pendingRecheck: boolean;
  confirmed: boolean;
  seenModelIds: string[];
  confirmedRemovedIds: string[];
  refreshing: boolean;
  loading: boolean;
  lastAppliedSeq: number;
  hasNonSnapshotResult: boolean;
}

interface LiveCatalogRefreshOutcome {
  status: 'updated' | 'retained_cache' | 'retained_fallback' | 'superseded';
  count: number;
  errorMessage?: string;
}

interface LiveModelCatalogStoreState {
  entries: Partial<Record<string, LiveCatalogProviderEntry>>;
  syncProviderOnOpen: (target: LiveCatalogTarget) => Promise<void>;
  refreshProvider: (target: LiveCatalogTarget) => Promise<LiveCatalogRefreshOutcome>;
}

let nextRequestSeq = 0;
const inFlightOpenSync = new Map<string, Promise<void>>();

function createEmptyEntry(connectionKey: string, initialSeq: number): LiveCatalogProviderEntry {
  return {
    connectionKey,
    models: null,
    source: null,
    stale: false,
    pendingRecheck: false,
    confirmed: false,
    seenModelIds: [],
    confirmedRemovedIds: [],
    refreshing: false,
    loading: false,
    lastAppliedSeq: initialSeq,
    hasNonSnapshotResult: false,
  };
}

function mergeSeenModelIds(
  previous: readonly string[],
  incoming: readonly LiveCatalogModelSnapshot[],
): string[] {
  const seen = new Set(previous);
  for (const model of incoming) {
    if (model.id) seen.add(model.id);
  }
  return Array.from(seen);
}

async function invokeLiveDiscoverModels(payload: {
  provider: string;
  baseUrl: string;
  protocol: LiveCatalogTarget['protocol'];
  liveCatalog: true;
  forceRefresh?: boolean;
  snapshotOnly?: boolean;
}): Promise<LiveDiscoverModelsResult | null> {
  try {
    const result = await ipcService.invokeDomain<LiveDiscoverModelsResult>(
      IPC_DOMAINS.PROVIDER,
      'discover_models',
      payload,
    );
    if (!result || typeof result !== 'object' || !Array.isArray(result.models)) {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

export function getMatchingLiveCatalogEntry(
  entries: Partial<Record<string, LiveCatalogProviderEntry>>,
  provider: string,
  connectionKey: string,
): LiveCatalogProviderEntry | undefined {
  const entry = entries[provider];
  if (entry?.connectionKey !== connectionKey) return undefined;
  return entry;
}

export const useLiveModelCatalogStore = create<LiveModelCatalogStoreState>((set, get) => ({
  entries: {},

  syncProviderOnOpen: async (target) => {
    const dedupeKey = `${target.provider}|${target.connectionKey}`;
    const existingFlight = inFlightOpenSync.get(dedupeKey);
    if (existingFlight && get().entries[target.provider]?.connectionKey === target.connectionKey) {
      return existingFlight;
    }

    const requestSeq = ++nextRequestSeq;
    const current = get().entries[target.provider];
    const isSameConnection = current?.connectionKey === target.connectionKey;
    const needsDiskSnapshot = !isSameConnection || current.models === null;

    set((state) => {
      const prev = state.entries[target.provider];
      const base = prev?.connectionKey === target.connectionKey
        ? prev
        : createEmptyEntry(target.connectionKey, requestSeq);
      return {
        entries: {
          ...state.entries,
          [target.provider]: {
            ...base,
            loading: true,
          },
        },
      };
    });

    const flight = (async () => {
      const snapshotPromise = needsDiskSnapshot
        ? invokeLiveDiscoverModels({
          provider: target.provider,
          baseUrl: target.baseUrl,
          protocol: target.protocol,
          liveCatalog: true,
          snapshotOnly: true,
        }).then((snapshot) => {
          if (!snapshot?.success || (snapshot.source !== 'cache' && snapshot.source !== 'live')) {
            return;
          }
          const snapshotSource = snapshot.source;
          set((state) => {
            const latest = state.entries[target.provider];
            if (
              latest?.connectionKey !== target.connectionKey
              || latest.hasNonSnapshotResult
            ) {
              return state;
            }
            const stale = Boolean(snapshot.stale);
            const pendingRecheck = Boolean(snapshot.pendingRecheck);
            const isUnconfirmedEmpty = pendingRecheck && snapshot.models.length === 0;
            const nextModels = isUnconfirmedEmpty ? latest.models : snapshot.models;
            return {
              entries: {
                ...state.entries,
                [target.provider]: {
                  ...latest,
                  models: nextModels,
                  source: isUnconfirmedEmpty ? latest.source : snapshotSource,
                  stale,
                  pendingRecheck,
                  confirmed: !stale && !pendingRecheck,
                  seenModelIds: mergeSeenModelIds(latest.seenModelIds, snapshot.models),
                  confirmedRemovedIds: !stale && !pendingRecheck && Array.isArray(snapshot.confirmedRemovedIds)
                    ? snapshot.confirmedRemovedIds
                    : latest.confirmedRemovedIds,
                },
              },
            };
          });
        })
        : Promise.resolve();

      const livePromise = invokeLiveDiscoverModels({
        provider: target.provider,
        baseUrl: target.baseUrl,
        protocol: target.protocol,
        liveCatalog: true,
      }).then((result) => {
        set((state) => {
          const latest = state.entries[target.provider];
          if (
            latest?.connectionKey !== target.connectionKey
            || requestSeq < latest.lastAppliedSeq
          ) {
            return state;
          }
          if (result?.success && (result.source === 'live' || result.source === 'cache')) {
            const stale = Boolean(result.stale);
            const pendingRecheck = Boolean(result.pendingRecheck);
            const isUnconfirmedEmpty = pendingRecheck && result.models.length === 0;
            const nextModels = isUnconfirmedEmpty ? latest.models : result.models;
            return {
              entries: {
                ...state.entries,
                [target.provider]: {
                  ...latest,
                  models: nextModels,
                  source: isUnconfirmedEmpty ? latest.source : result.source,
                  stale,
                  pendingRecheck,
                  confirmed: !stale && !pendingRecheck,
                  seenModelIds: mergeSeenModelIds(latest.seenModelIds, result.models),
                  confirmedRemovedIds: !stale && !pendingRecheck
                    ? (Array.isArray(result.confirmedRemovedIds) ? result.confirmedRemovedIds : [])
                    : latest.confirmedRemovedIds,
                  loading: false,
                  lastAppliedSeq: requestSeq,
                  hasNonSnapshotResult: true,
                },
              },
            };
          }
          return {
            entries: {
              ...state.entries,
              [target.provider]: {
                ...latest,
                stale: latest.models !== null ? true : latest.stale,
                confirmed: false,
                loading: false,
                lastAppliedSeq: requestSeq,
              },
            },
          };
        });
      });

      await Promise.all([snapshotPromise, livePromise]);
    })().finally(() => {
      if (inFlightOpenSync.get(dedupeKey) === flight) {
        inFlightOpenSync.delete(dedupeKey);
      }
    });

    inFlightOpenSync.set(dedupeKey, flight);
    return flight;
  },

  refreshProvider: async (target) => {
    const requestSeq = ++nextRequestSeq;

    set((state) => {
      const prev = state.entries[target.provider];
      const base = prev?.connectionKey === target.connectionKey
        ? prev
        : createEmptyEntry(target.connectionKey, requestSeq);
      return {
        entries: {
          ...state.entries,
          [target.provider]: {
            ...base,
            refreshing: true,
          },
        },
      };
    });

    const result = await invokeLiveDiscoverModels({
      provider: target.provider,
      baseUrl: target.baseUrl,
      protocol: target.protocol,
      liveCatalog: true,
      forceRefresh: true,
    });

    const current = get().entries[target.provider];
    if (
      current?.connectionKey !== target.connectionKey
      || requestSeq < current.lastAppliedSeq
    ) {
      if (current?.connectionKey === target.connectionKey && current.refreshing) {
        set((state) => {
          const latest = state.entries[target.provider];
          if (latest?.connectionKey !== target.connectionKey) return state;
          return {
            entries: {
              ...state.entries,
              [target.provider]: {
                ...latest,
                refreshing: false,
              },
            },
          };
        });
      }
      return { status: 'superseded', count: 0 };
    }

    if (result?.success && (result.source === 'live' || result.source === 'cache')) {
      const resultSource = result.source;
      const stale = Boolean(result.stale);
      const pendingRecheck = Boolean(result.pendingRecheck);
      const isUnconfirmedEmpty = pendingRecheck && result.models.length === 0;
      const retainedBefore = current.models;
      set((state) => {
        const latest = state.entries[target.provider];
        if (latest?.connectionKey !== target.connectionKey || requestSeq < latest.lastAppliedSeq) {
          return state;
        }
        return {
          entries: {
            ...state.entries,
            [target.provider]: {
              ...latest,
              models: isUnconfirmedEmpty ? latest.models : result.models,
              source: isUnconfirmedEmpty ? latest.source : resultSource,
              stale,
              pendingRecheck,
              confirmed: !stale && !pendingRecheck,
              seenModelIds: mergeSeenModelIds(latest.seenModelIds, result.models),
              confirmedRemovedIds: !stale && !pendingRecheck
                ? (Array.isArray(result.confirmedRemovedIds) ? result.confirmedRemovedIds : [])
                : latest.confirmedRemovedIds,
              refreshing: false,
              loading: false,
              lastAppliedSeq: requestSeq,
              hasNonSnapshotResult: true,
            },
          },
        };
      });
      if (isUnconfirmedEmpty) {
        return {
          status: retainedBefore !== null ? 'retained_cache' : 'retained_fallback',
          count: retainedBefore?.length ?? 0,
        };
      }
      return {
        status: stale ? 'retained_cache' : 'updated',
        count: result.models.length,
        errorMessage: result.error?.message,
      };
    }

    const retainedModels = current.models;
    set((state) => {
      const latest = state.entries[target.provider];
      if (latest?.connectionKey !== target.connectionKey) return state;
      return {
        entries: {
          ...state.entries,
          [target.provider]: {
            ...latest,
            stale: latest.models !== null ? true : latest.stale,
            confirmed: false,
            refreshing: false,
            lastAppliedSeq: requestSeq,
          },
        },
      };
    });
    return {
      status: retainedModels !== null ? 'retained_cache' : 'retained_fallback',
      count: retainedModels?.length ?? 0,
      errorMessage: result?.error?.message,
    };
  },
}));
