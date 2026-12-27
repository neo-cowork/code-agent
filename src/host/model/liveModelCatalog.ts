// ============================================================================
// Live Model Catalog — host-side persisted cache for /models discovery
// ============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  GUMMY_REALTIME_MODEL,
  LIVE_MODEL_CATALOG_TIMEOUTS,
  QWEN_OMNI_REALTIME_TRANSCRIPTION_MODEL,
  getCuratedModelPricing,
  getProviderEndpointForProtocol,
  normalizeProviderId,
  resolveContextWindow,
  resolveRetiredModelMigration,
  type ModelPricingEntry,
} from '../../shared/constants';
import type { ModelCapability, ModelInfo, ModelProviderProtocol } from '../../shared/contract';
import { inferModelCapabilities, isPureGenerationModel, modelIdClassificationParts } from '../../shared/modelRuntime';
import { getUserConfigDir } from '../config/configPaths';
import type {
  DiscoverModelsPayload,
  DiscoverModelsResult,
  DiscoveredProviderModel,
} from '../ipc/provider.ipc';
import { createLogger } from '../services/infra/logger';
import { trimTrailingSlash, type TestConnectionResult } from './providerConnectionTest';
import { PROVIDER_REGISTRY } from './providerRegistry';

const logger = createLogger('LiveModelCatalog');

const CACHE_FILE_NAME = 'live-model-catalog.json';
const CACHE_SCHEMA_VERSION = 1;
const MAX_BACKOFF_EXPONENT = 10;

const NON_CHAT_MODEL_ID_PATTERN =
  /embed|embedding|rerank|tts|audio|whisper|speech|cogvideo|cogview|dall-?e|stable-diffusion|midjourney|ideogram|recraft|seedream|kolors|(?:^|[/\s_-])(bge|asr|realtime|transcribe|transcription|flux|imagen|wanx|sdxl)(?:[/\s_.-]|$)/i;

const NON_CHAT_RELAY_MODEL_ID_PATTERN =
  /^(?:~?google\/)?(?:lyria-|gemini-nano-banana-|gemini-omni-1\.[12]-flash$)/;

const KNOWN_NON_CHAT_MODEL_IDS = new Set<string>([
  QWEN_OMNI_REALTIME_TRANSCRIPTION_MODEL.toLowerCase(),
  GUMMY_REALTIME_MODEL.toLowerCase(),
]);

const inFlightRequests = new Map<string, Promise<DiscoverModelsResult>>();
const latestSuccessSeq = new Map<string, number>();
let nextRequestSeq = 0;

interface LiveCatalogCacheEntry {
  stamp: string;
  models: DiscoveredProviderModel[];
  fetchedAt: number;
  failureCount: number;
  holdUntil: number;
  recheckAt: number;
  lastError?: TestConnectionResult['error'];
  confirmedRemovedIds?: string[];
}

interface LiveCatalogDiskStore {
  version: typeof CACHE_SCHEMA_VERSION;
  entries: Record<string, LiveCatalogCacheEntry>;
}

function getCacheFilePath(): string {
  return path.join(getUserConfigDir(), CACHE_FILE_NAME);
}

function isValidError(value: unknown): value is TestConnectionResult['error'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.code === 'string'
    && typeof record.message === 'string'
    && typeof record.suggestion === 'string'
  );
}

function isValidCacheEntry(value: unknown): value is LiveCatalogCacheEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.stamp === 'string'
    && Array.isArray(record.models)
    && typeof record.fetchedAt === 'number'
    && Number.isFinite(record.fetchedAt)
    && typeof record.failureCount === 'number'
    && Number.isFinite(record.failureCount)
    && typeof record.holdUntil === 'number'
    && Number.isFinite(record.holdUntil)
    && typeof record.recheckAt === 'number'
    && Number.isFinite(record.recheckAt)
    && (record.lastError === undefined || isValidError(record.lastError))
  );
}

function isEnoent(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && (error as NodeJS.ErrnoException).code === 'ENOENT',
  );
}

function readDiskStore(): { store: LiveCatalogDiskStore; ok: boolean } {
  const filePath = getCacheFilePath();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logger.warn('Ignoring malformed live model catalog cache file');
      return { store: { version: CACHE_SCHEMA_VERSION, entries: {} }, ok: false };
    }
    const record = parsed as Record<string, unknown>;
    if (
      record.version !== CACHE_SCHEMA_VERSION
      || !record.entries
      || typeof record.entries !== 'object'
      || Array.isArray(record.entries)
    ) {
      logger.warn('Ignoring unsupported live model catalog cache schema');
      return { store: { version: CACHE_SCHEMA_VERSION, entries: {} }, ok: false };
    }
    const entries: Record<string, LiveCatalogCacheEntry> = {};
    for (const [key, value] of Object.entries(record.entries as Record<string, unknown>)) {
      if (isValidCacheEntry(value)) {
        entries[key] = {
          ...value,
          models: value.models.filter(
            (model) => typeof model?.id === 'string' && !isNonChatModel(model.id, model.capabilities),
          ),
        };
      }
    }
    return { store: { version: CACHE_SCHEMA_VERSION, entries }, ok: true };
  } catch (error) {
    if (!isEnoent(error)) {
      logger.warn('Failed to read live model catalog cache', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { store: { version: CACHE_SCHEMA_VERSION, entries: {} }, ok: false };
    }
    return { store: { version: CACHE_SCHEMA_VERSION, entries: {} }, ok: true };
  }
}

function writeDiskStore(store: LiveCatalogDiskStore): void {
  const filePath = getCacheFilePath();
  const dir = path.dirname(filePath);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    logger.warn('Failed to write live model catalog cache', {
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function computeStamp(
  provider: string,
  baseUrl: string,
  protocol: ModelProviderProtocol,
  apiKey: string,
  includeAllModels: boolean,
): string {
  const scopeSuffix = includeAllModels ? '|all' : '';
  return crypto
    .createHash('sha256')
    .update(`${provider}|${baseUrl}|${protocol}|${apiKey}${scopeSuffix}`)
    .digest('hex');
}

function computeBackoffHoldMs(failureCount: number): number {
  const exponent = Math.min(Math.max(failureCount - 1, 0), MAX_BACKOFF_EXPONENT);
  return Math.min(
    LIVE_MODEL_CATALOG_TIMEOUTS.FAILURE_BACKOFF_BASE_MS * (2 ** exponent),
    LIVE_MODEL_CATALOG_TIMEOUTS.FAILURE_BACKOFF_MAX_MS,
  );
}

function sanitizeError(
  error: TestConnectionResult['error'] | undefined,
  apiKey: string,
): TestConnectionResult['error'] | undefined {
  if (!error) return undefined;
  if (!apiKey) return error;
  const encoded = encodeURIComponent(apiKey);
  const redact = (text: string): string => {
    let out = text.split(apiKey).join('[REDACTED]');
    if (encoded !== apiKey) {
      out = out.split(encoded).join('[REDACTED]');
    }
    return out;
  };
  return {
    code: error.code,
    message: redact(error.message),
    suggestion: redact(error.suggestion),
  };
}

function clonePricing(entry: ModelPricingEntry | undefined): ModelPricingEntry | null {
  if (!entry) return null;
  return {
    ...entry,
    ...(entry.longContext ? { longContext: { ...entry.longContext } } : {}),
  };
}

function isNonChatModelPart(id: string): boolean {
  const bareId = id.slice(id.lastIndexOf('/') + 1);
  return KNOWN_NON_CHAT_MODEL_IDS.has(bareId)
    // Explicit image output takes precedence over vision or omni input hints.
    || /-image(?:-|$)/.test(bareId)
    || NON_CHAT_MODEL_ID_PATTERN.test(id)
    || NON_CHAT_RELAY_MODEL_ID_PATTERN.test(id);
}

function isNonChatModel(modelId: string, capabilities?: ModelCapability[]): boolean {
  if (modelIdClassificationParts(modelId).some(isNonChatModelPart)) return true;
  if (capabilities && isPureGenerationModel(capabilities)) {
    return true;
  }
  return isPureGenerationModel(inferModelCapabilities(modelId));
}

function findCatalogModel(provider: string, modelId: string): ModelInfo | undefined {
  const normalizedProvider = normalizeProviderId(provider) ?? provider;
  const directProvider = PROVIDER_REGISTRY[normalizedProvider];
  if (directProvider) {
    return directProvider.models.find((model) => model.id === modelId);
  }
  for (const config of Object.values(PROVIDER_REGISTRY)) {
    const match = config.models.find((model) => model.id === modelId);
    if (match) return match;
  }
  return undefined;
}

function filterAndEnrichLiveModels(
  provider: string,
  models: DiscoveredProviderModel[],
): DiscoveredProviderModel[] {
  const enriched: DiscoveredProviderModel[] = [];

  for (const model of models) {
    const catalogModel = findCatalogModel(provider, model.id);
    if (isNonChatModel(model.id, catalogModel?.capabilities)) {
      continue;
    }

    const pricing = clonePricing(getCuratedModelPricing(provider, model.id));

    if (catalogModel) {
      const resolvedCtx = resolveContextWindow(model.id);
      const contextWindow = resolvedCtx.known ? resolvedCtx.tokens : model.contextWindow;
      enriched.push({
        id: model.id,
        label: catalogModel.name,
        capabilities: [...catalogModel.capabilities],
        maxTokens: catalogModel.maxTokens ?? model.maxTokens,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        supportsTool: catalogModel.supportsTool,
        supportsVision: catalogModel.supportsVision,
        supportsStreaming: catalogModel.supportsStreaming,
        pricing,
      });
    } else {
      enriched.push({
        id: model.id,
        label: model.label,
        capabilities: ['general'],
        ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
        ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
        supportsTool: true,
        supportsVision: false,
        supportsStreaming: true,
        pricing,
      });
    }
  }

  return enriched;
}

function buildBuiltinCatalogModels(provider: string): DiscoveredProviderModel[] {
  const normalizedProvider = normalizeProviderId(provider) ?? provider;
  const providerConfig = PROVIDER_REGISTRY[normalizedProvider];
  if (!providerConfig) return [];

  const models: DiscoveredProviderModel[] = [];
  for (const model of providerConfig.models) {
    if (resolveRetiredModelMigration(normalizedProvider, model.id) !== undefined) {
      continue;
    }
    if (isNonChatModel(model.id, model.capabilities)) {
      continue;
    }
    const resolvedCtx = resolveContextWindow(model.id);
    models.push({
      id: model.id,
      label: model.name,
      capabilities: [...model.capabilities],
      maxTokens: model.maxTokens,
      ...(resolvedCtx.known ? { contextWindow: resolvedCtx.tokens } : {}),
      supportsTool: model.supportsTool,
      supportsVision: model.supportsVision,
      supportsStreaming: model.supportsStreaming,
      pricing: clonePricing(getCuratedModelPricing(normalizedProvider, model.id)),
    });
  }
  return models;
}

function mergeModelUnion(
  previous: DiscoveredProviderModel[],
  incoming: DiscoveredProviderModel[],
): DiscoveredProviderModel[] {
  const incomingById = new Map(incoming.map((model) => [model.id, model]));
  const merged: DiscoveredProviderModel[] = [];
  const seen = new Set<string>();

  for (const oldModel of previous) {
    merged.push(incomingById.get(oldModel.id) ?? oldModel);
    seen.add(oldModel.id);
  }
  for (const nextModel of incoming) {
    if (!seen.has(nextModel.id)) {
      merged.push(nextModel);
      seen.add(nextModel.id);
    }
  }

  return merged;
}

async function fetchAndUpdateLiveCatalog(
  payload: DiscoverModelsPayload,
  apiKey: string,
  cacheKey: string,
  stamp: string,
  flightKey: string,
  fetchOnce: () => Promise<DiscoverModelsResult>,
): Promise<DiscoverModelsResult> {
  const requestSeq = ++nextRequestSeq;
  const requestStartedAt = Date.now();
  const liveResult = await fetchOnce();
  const afterFetchNow = Date.now();

  const { store: latestStore } = readDiskStore();
  const rawLatest = latestStore.entries[cacheKey];
  const latestEntry = rawLatest?.stamp === stamp ? rawLatest : undefined;
  const supersededByNewerSuccess = Boolean(
    latestEntry
    && latestEntry.fetchedAt > 0
    && (
      (latestSuccessSeq.get(flightKey) ?? 0) > requestSeq
      || latestEntry.fetchedAt > requestStartedAt
    ),
  );

  if (supersededByNewerSuccess && latestEntry) {
    return {
      success: true,
      models: latestEntry.models,
      latencyMs: liveResult.latencyMs,
      source: 'cache',
      ...(latestEntry.recheckAt > 0 ? { pendingRecheck: true } : {}),
    };
  }

  if (!liveResult.success) {
    const nextFailureCount = (latestEntry?.failureCount ?? 0) + 1;
    const holdUntil = afterFetchNow + computeBackoffHoldMs(nextFailureCount);
    const sanitizedError = sanitizeError(liveResult.error, apiKey);
    const previousEntry = latestEntry && latestEntry.fetchedAt > 0 && latestEntry.models.length > 0
      ? latestEntry
      : undefined;

    latestStore.entries[cacheKey] = {
      stamp,
      models: previousEntry ? previousEntry.models : [],
      fetchedAt: previousEntry ? previousEntry.fetchedAt : 0,
      failureCount: nextFailureCount,
      holdUntil,
      recheckAt: previousEntry ? previousEntry.recheckAt : 0,
      ...(previousEntry?.confirmedRemovedIds?.length
        ? { confirmedRemovedIds: previousEntry.confirmedRemovedIds }
        : {}),
      ...(sanitizedError ? { lastError: sanitizedError } : {}),
    };
    writeDiskStore(latestStore);

    if (previousEntry) {
      return {
        success: true,
        models: previousEntry.models,
        latencyMs: liveResult.latencyMs,
        source: 'cache',
        stale: true,
        ...(sanitizedError ? { error: sanitizedError } : {}),
      };
    }

    return {
      success: false,
      models: [],
      latencyMs: liveResult.latencyMs,
      source: 'live',
      ...(sanitizedError ? { error: sanitizedError } : {}),
    };
  }

  const liveModels = filterAndEnrichLiveModels(payload.provider, liveResult.models);
  const existingModels = latestEntry && latestEntry.models.length > 0 ? latestEntry.models : undefined;
  const isShorterListing =
    existingModels !== undefined
    && (liveModels.length === 0 || liveModels.length < existingModels.length);
  const isInitialEmptyListing = existingModels === undefined && liveModels.length === 0;
  const isAtOrAfterRecheck = Boolean(
    latestEntry && latestEntry.recheckAt > 0 && afterFetchNow >= latestEntry.recheckAt,
  );

  const shouldHoldUnion = isShorterListing && !isAtOrAfterRecheck && existingModels !== undefined;
  const shouldScheduleRecheck = shouldHoldUnion || (isInitialEmptyListing && !isAtOrAfterRecheck);
  const finalModels = shouldHoldUnion ? mergeModelUnion(existingModels, liveModels) : liveModels;
  const nextRecheckAt = shouldScheduleRecheck
    ? (latestEntry && latestEntry.recheckAt > afterFetchNow
      ? latestEntry.recheckAt
      : afterFetchNow + LIVE_MODEL_CATALOG_TIMEOUTS.SHORT_LISTING_RECHECK_MS)
    : 0;

  const finalIds = new Set(finalModels.map((model) => model.id));
  const priorRemoved = (latestEntry?.confirmedRemovedIds ?? []).filter((id) => !finalIds.has(id));
  const newlyConfirmedRemoved = !shouldHoldUnion && existingModels !== undefined
    ? existingModels.filter((model) => !finalIds.has(model.id)).map((model) => model.id)
    : [];
  const confirmedRemovedIds = Array.from(new Set([...priorRemoved, ...newlyConfirmedRemoved]));

  latestStore.entries[cacheKey] = {
    stamp,
    models: finalModels,
    fetchedAt: afterFetchNow,
    failureCount: 0,
    holdUntil: 0,
    recheckAt: nextRecheckAt,
    ...(confirmedRemovedIds.length > 0 ? { confirmedRemovedIds } : {}),
  };
  writeDiskStore(latestStore);
  latestSuccessSeq.set(flightKey, requestSeq);

  return {
    success: true,
    models: finalModels,
    latencyMs: liveResult.latencyMs,
    source: 'live',
    ...(nextRecheckAt > 0 ? { pendingRecheck: true } : {}),
    ...(nextRecheckAt === 0 && confirmedRemovedIds.length > 0 ? { confirmedRemovedIds } : {}),
  };
}

function readSnapshotOnlyResult(
  entry: LiveCatalogCacheEntry | undefined,
  now: number,
): DiscoverModelsResult {
  if (!entry || entry.fetchedAt <= 0) {
    return {
      success: false,
      models: [],
      latencyMs: 0,
      source: 'cache',
    };
  }
  const isExpired = now - entry.fetchedAt >= LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS;
  const isHeld = entry.holdUntil > now;
  const isConfirmed = !isExpired && !isHeld && entry.recheckAt === 0;
  return {
    success: true,
    models: entry.models,
    latencyMs: 0,
    source: 'cache',
    ...(isExpired || isHeld ? { stale: true } : {}),
    ...(entry.recheckAt > 0 ? { pendingRecheck: true } : {}),
    ...(isConfirmed && entry.confirmedRemovedIds?.length ? { confirmedRemovedIds: entry.confirmedRemovedIds } : {}),
    ...(isHeld && entry.lastError ? { error: entry.lastError } : {}),
  };
}

export async function discoverLiveModelCatalog(
  payload: DiscoverModelsPayload,
  apiKey: string,
  fetchOnce: () => Promise<DiscoverModelsResult>,
): Promise<DiscoverModelsResult> {
  if (!apiKey) {
    if (payload.snapshotOnly) {
      return {
        success: false,
        models: [],
        latencyMs: 0,
        source: 'cache',
      };
    }
    return {
      success: true,
      models: buildBuiltinCatalogModels(payload.provider),
      latencyMs: 0,
      source: 'builtin',
    };
  }

  const normalizedProvider = normalizeProviderId(payload.provider) ?? payload.provider;
  const effectiveProtocol: ModelProviderProtocol =
    payload.protocol ?? (normalizedProvider === 'claude' ? 'claude' : 'openai');
  const rawEndpoint =
    payload.baseUrl?.trim() || getProviderEndpointForProtocol(payload.provider, effectiveProtocol);
  if (!rawEndpoint) {
    if (payload.snapshotOnly) {
      return {
        success: false,
        models: [],
        latencyMs: 0,
        source: 'cache',
      };
    }
    return fetchOnce();
  }

  const effectiveBaseUrl = trimTrailingSlash(rawEndpoint);
  const includeAllModels = payload.includeAllModels === true;
  const stamp = computeStamp(
    normalizedProvider,
    effectiveBaseUrl,
    effectiveProtocol,
    apiKey,
    includeAllModels,
  );
  const cacheKey = includeAllModels ? `${normalizedProvider}:all` : normalizedProvider;
  const now = Date.now();

  const { store } = readDiskStore();
  const rawEntry = store.entries[cacheKey];
  const entry = rawEntry?.stamp === stamp ? rawEntry : undefined;

  if (payload.snapshotOnly) {
    return readSnapshotOnlyResult(entry, now);
  }

  if (!payload.forceRefresh && entry) {
    if (entry.holdUntil > now) {
      if (entry.fetchedAt > 0 && entry.models.length > 0) {
        return {
          success: true,
          models: entry.models,
          latencyMs: 0,
          source: 'cache',
          stale: true,
          ...(entry.recheckAt > 0 ? { pendingRecheck: true } : {}),
          ...(entry.lastError ? { error: entry.lastError } : {}),
        };
      }
      return {
        success: false,
        models: [],
        latencyMs: 0,
        source: 'cache',
        stale: true,
        ...(entry.lastError ? { error: entry.lastError } : {}),
      };
    }

    if (entry.recheckAt > 0) {
      if (now < entry.recheckAt) {
        return {
          success: true,
          models: entry.models,
          latencyMs: 0,
          source: 'cache',
          pendingRecheck: true,
        };
      }
    } else if (
      entry.fetchedAt > 0
      && now - entry.fetchedAt < LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS
    ) {
      return {
        success: true,
        models: entry.models,
        latencyMs: 0,
        source: 'cache',
        ...(entry.confirmedRemovedIds?.length ? { confirmedRemovedIds: entry.confirmedRemovedIds } : {}),
      };
    }
  }

  const flightKey = `${getCacheFilePath()}|${cacheKey}|${stamp}`;
  if (!payload.forceRefresh) {
    const existingFlight = inFlightRequests.get(flightKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const requestPromise = fetchAndUpdateLiveCatalog(
    payload,
    apiKey,
    cacheKey,
    stamp,
    flightKey,
    fetchOnce,
  ).finally(() => {
    if (inFlightRequests.get(flightKey) === requestPromise) {
      inFlightRequests.delete(flightKey);
    }
  });

  if (!payload.forceRefresh) {
    inFlightRequests.set(flightKey, requestPromise);
  }

  return requestPromise;
}
