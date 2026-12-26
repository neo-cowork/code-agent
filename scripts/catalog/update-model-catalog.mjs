#!/usr/bin/env node
// ============================================================================
// Model Catalog Updater (models.dev-first, fail-closed, rerunnable)
//
// Usage:
//   node scripts/catalog/update-model-catalog.mjs           # fetch & update
//   node scripts/catalog/update-model-catalog.mjs --check   # audit drift/deprecated/defaults
//   node scripts/catalog/update-model-catalog.mjs --input <file.json> [--check]
//
// Fail-closed: on any fetch, HTTP, JSON parse, or schema validation failure,
// exits non-zero without overwriting src/shared/model-catalog.json or
// src/shared/model-catalog-tables.json.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const DEFAULT_CONFIG_PATH = path.join(SCRIPT_DIR, 'catalog-config.json');
const DEFAULT_CATALOG_PATH = path.join(REPO_ROOT, 'src/shared/model-catalog.json');
const DEFAULT_TABLES_PATH = path.join(REPO_ROOT, 'src/shared/model-catalog-tables.json');
const DEFAULT_PROVIDERS_TS_PATH = path.join(REPO_ROOT, 'src/shared/constants/providers.ts');
const DEFAULT_MODELS_TS_PATH = path.join(REPO_ROOT, 'src/shared/constants/models.ts');
const FETCH_TIMEOUT_MS = 30_000;

function roundPrice(value) {
  return Number(Number(value).toFixed(6));
}

function roundRatio(num, den) {
  if (!den || den <= 0) return undefined;
  return Number((num / den).toFixed(4));
}

function derivePricingEntry(modelsDevModel, override) {
  if (override) return override;
  const cost = modelsDevModel?.cost;
  if (!cost || typeof cost.input !== 'number' || typeof cost.output !== 'number') {
    return undefined;
  }
  const entry = {
    input: roundPrice(cost.input),
    output: roundPrice(cost.output),
  };
  if (typeof cost.cache_read === 'number' && cost.cache_read > 0) {
    entry.cacheRead = roundPrice(cost.cache_read);
  }
  if (typeof cost.cache_write === 'number' && cost.cache_write > 0) {
    entry.cacheWrite = roundPrice(cost.cache_write);
  }
  if (Array.isArray(cost.tiers) && cost.tiers.length === 1) {
    const tier = cost.tiers[0];
    const threshold = tier?.tier?.type === 'context' ? tier.tier.size : undefined;
    if (
      typeof threshold === 'number'
      && threshold >= 100_000
      && typeof tier.input === 'number'
      && typeof tier.output === 'number'
      && cost.input > 0
      && cost.output > 0
    ) {
      const inputMultiplier = roundRatio(tier.input, cost.input);
      const outputMultiplier = roundRatio(tier.output, cost.output);
      if (inputMultiplier && outputMultiplier && (inputMultiplier !== 1 || outputMultiplier !== 1)) {
        const longContext = {
          thresholdPromptTokens: threshold,
          inputMultiplier,
          outputMultiplier,
        };
        if (typeof tier.cache_read === 'number' && typeof cost.cache_read === 'number' && cost.cache_read > 0) {
          const cacheMultiplier = roundRatio(tier.cache_read, cost.cache_read);
          if (cacheMultiplier) longContext.cacheMultiplier = cacheMultiplier;
        }
        entry.longContext = longContext;
      }
    }
  }
  return entry;
}

function deriveFeatures(modelsDevModel, modelSpec) {
  if (Array.isArray(modelSpec.featuresOverride)) {
    return [...modelSpec.featuresOverride];
  }
  const features = [];
  if (modelsDevModel?.tool_call === true) features.push('tool');
  const inputModalities = Array.isArray(modelsDevModel?.modalities?.input)
    ? modelsDevModel.modalities.input
    : [];
  const hasVision = modelSpec.supportsVisionOverride !== undefined
    ? modelSpec.supportsVisionOverride
    : inputModalities.includes('image');
  if (hasVision) features.push('vision');
  if (modelsDevModel?.reasoning === true) features.push('reasoning');
  return features;
}

// 同日按型号 ID 的码点顺序；缺日期排在有日期之后。价格不参与。
function pickVisionDefault(releases) {
  return Object.keys(releases).sort((a, b) => releases[b].localeCompare(releases[a]) || (a < b ? -1 : a > b ? 1 : 0))[0];
}

function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export async function fetchModelsDev({
  sourceUrl,
  inputPath,
  fetchImpl = globalThis.fetch,
  timeoutMs = FETCH_TIMEOUT_MS,
}) {
  let rawText;
  if (inputPath) {
    rawText = fs.readFileSync(inputPath, 'utf8');
  } else {
    if (typeof fetchImpl !== 'function') {
      throw new Error('fetch is not available in this Node runtime');
    }
    const controller = new globalThis.AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(sourceUrl, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
    } finally {
      globalThis.clearTimeout(timer);
    }
    if (!response || !response.ok) {
      throw new Error(`HTTP ${response?.status ?? 'unknown'} fetching ${sourceUrl}`);
    }
    rawText = await response.text();
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON from models.dev: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Unexpected models.dev payload: expected top-level object keyed by provider');
  }
  return parsed;
}

function validateUpstreamProviders(config, modelsDev) {
  const missingProviders = [];
  for (const provider of config.providers) {
    if (!provider.modelsDevProvider) continue;
    const upstream = modelsDev[provider.modelsDevProvider];
    if (!upstream || typeof upstream !== 'object' || !upstream.models || typeof upstream.models !== 'object') {
      missingProviders.push(`${provider.id} -> models.dev[${provider.modelsDevProvider}]`);
    }
    if (provider.pricingModelsDevProvider) {
      const pricingUpstream = modelsDev[provider.pricingModelsDevProvider];
      if (!pricingUpstream || typeof pricingUpstream !== 'object' || !pricingUpstream.models || typeof pricingUpstream.models !== 'object') {
        missingProviders.push(`${provider.id} (pricing) -> models.dev[${provider.pricingModelsDevProvider}]`);
      }
    }
  }
  if (missingProviders.length > 0) {
    throw new Error(`models.dev payload missing expected provider(s): ${missingProviders.join(', ')}`);
  }
}

export function buildCatalogArtifacts(config, modelsDev, { updatedDate } = {}) {
  validateUpstreamProviders(config, modelsDev);
  const dateStr = updatedDate || new Date().toISOString().slice(0, 10);

  const catalogProviders = [];
  const contextWindows = {};
  const maxOutputTokens = {};
  const pricingPer1M = {};
  const features = {};
  const temperatureUnsupportedSet = new Set();
  const reasoningTiers = {};
  const defaults = {};
  const visionDefaults = {};
  const visionReleaseDates = {};
  const uncertain = [];
  const errors = [];

  for (const provider of config.providers) {
    defaults[provider.id] = provider.default;
    const isManaged = Boolean(provider.modelsDevProvider);
    const upstreamModels = isManaged ? modelsDev[provider.modelsDevProvider].models : null;
    const pricingModels = provider.pricingModelsDevProvider
      ? modelsDev[provider.pricingModelsDevProvider]?.models
      : upstreamModels;

    const outModels = [];
    const releases = {};
    for (const modelSpec of provider.models) {
      const catalogEntry = {
        id: modelSpec.id,
        label: modelSpec.label,
      };
      if (modelSpec.group) catalogEntry.group = modelSpec.group;
      if (modelSpec.desc) catalogEntry.desc = modelSpec.desc;
      if (modelSpec.evalEligible === false) catalogEntry.evalEligible = false;
      if (modelSpec.scaffoldTier) catalogEntry.scaffoldTier = modelSpec.scaffoldTier;
      outModels.push(catalogEntry);

      if (!isManaged) continue;

      const mdModel = upstreamModels[modelSpec.id];
      const pricingMdModel = pricingModels?.[modelSpec.id] ?? mdModel;
      if (!mdModel) {
        if (modelSpec.uncertainReason) {
          uncertain.push({
            provider: provider.id,
            model: modelSpec.id,
            status: 'missing',
            reason: modelSpec.uncertainReason,
          });
        } else {
          errors.push(`Missing upstream model in models.dev[${provider.modelsDevProvider}]: ${provider.id}/${modelSpec.id}`);
          continue;
        }
      } else if (mdModel.status === 'deprecated') {
        if (modelSpec.uncertainReason) {
          uncertain.push({
            provider: provider.id,
            model: modelSpec.id,
            status: 'deprecated',
            reason: modelSpec.uncertainReason,
          });
        } else {
          errors.push(`Deprecated upstream model still in picker: ${provider.id}/${modelSpec.id}`);
        }
      }

      const ctxWindow = modelSpec.contextWindowOverride ?? mdModel?.limit?.context;
      const maxOut = modelSpec.maxOutputOverride ?? mdModel?.limit?.output;
      const pricing = derivePricingEntry(pricingMdModel, modelSpec.pricingOverride);
      const modelFeatures = deriveFeatures(mdModel, modelSpec);
      const tempSupported = modelSpec.temperatureSupportedOverride !== undefined
        ? modelSpec.temperatureSupportedOverride
        : mdModel?.temperature !== false;

      if (typeof ctxWindow === 'number' && ctxWindow > 0) {
        contextWindows[modelSpec.id] = ctxWindow;
      } else {
        errors.push(`No context window for ${provider.id}/${modelSpec.id}`);
      }

      if (typeof maxOut === 'number' && maxOut > 0) {
        maxOutputTokens[modelSpec.id] = maxOut;
      } else {
        errors.push(`No max output tokens for ${provider.id}/${modelSpec.id}`);
      }

      if (pricing) {
        pricingPer1M[modelSpec.id] = pricing;
      } else {
        errors.push(`No pricing for ${provider.id}/${modelSpec.id}`);
      }

      features[modelSpec.id] = modelFeatures;
      if (mdModel && modelFeatures.includes('vision') && !['deprecated', 'beta', 'alpha'].includes(mdModel.status)) {
        releases[modelSpec.id] = /^\d{4}-\d{2}-\d{2}$/.test(mdModel.release_date) ? mdModel.release_date : '';
      }

      if (!tempSupported) {
        temperatureUnsupportedSet.add(modelSpec.id);
      }

      const tier = {
        reasoning: mdModel?.reasoning === true || modelFeatures.includes('reasoning'),
      };
      if (modelSpec.scaffoldTier) tier.scaffoldTier = modelSpec.scaffoldTier;
      if (modelSpec.thinking) tier.thinking = modelSpec.thinking;
      reasoningTiers[modelSpec.id] = tier;
    }

    const visionDefault = pickVisionDefault(releases);
    if (visionDefault) {
      visionDefaults[provider.id] = visionDefault;
      visionReleaseDates[provider.id] = releases;
    }

    if (!outModels.some((m) => m.id === provider.default)) {
      errors.push(`Provider ${provider.id} default "${provider.default}" is not in its models list`);
    }

    const outProvider = {
      id: provider.id,
      name: provider.name,
      description: provider.description,
      apiUrl: provider.apiUrl,
    };
    if (provider.apiKeyHint) outProvider.apiKeyHint = provider.apiKeyHint;
    outProvider.default = provider.default;
    outProvider.models = outModels;
    catalogProviders.push(outProvider);
  }

  if (errors.length > 0) {
    throw new Error(`Catalog build validation failed:\n- ${errors.join('\n- ')}`);
  }

  const catalog = {
    updated: dateStr,
    providers: catalogProviders,
  };

  const tables = {
    updated: dateStr,
    source: config.sourceUrl,
    defaults,
    visionDefaults,
    visionReleaseDates,
    contextWindows,
    maxOutputTokens,
    pricingPer1M,
    features,
    temperatureUnsupported: [...temperatureUnsupportedSet].sort(),
    reasoningTiers,
  };

  return { catalog, tables, uncertain };
}

function readProvidersDefaultModelsFromTs(providersTsPath, catalog) {
  const source = fs.readFileSync(providersTsPath, 'utf8');
  const catalogDefaultById = Object.fromEntries(catalog.providers.map((p) => [p.id, p.default]));
  const result = {};

  // Match either `catalogDefault('openai')` or literal `'model-id'`
  const blockRegex = /\n {2}([a-z]+):\s*\{[\s\S]*?\n {2}\},/g;
  let match;
  while ((match = blockRegex.exec(source))) {
    const providerId = match[1];
    const block = match[0];
    const catalogCall = block.match(/defaultModel:\s*getCatalogDefaultModel\(['"]([^'"]+)['"]\)/);
    if (catalogCall) {
      result[providerId] = catalogDefaultById[catalogCall[1]];
      continue;
    }
    const literal = block.match(/defaultModel:\s*['"]([^'"]+)['"]/);
    if (literal) {
      result[providerId] = literal[1];
    }
  }
  return result;
}

function readDefaultModelsSlotsFromTs(modelsTsPath) {
  const source = fs.readFileSync(modelsTsPath, 'utf8');
  const blockMatch = source.match(/export const DEFAULT_MODELS = \{([\s\S]*?)\} as const;/);
  if (!blockMatch) return {};
  const slots = {};
  const entryRegex = /^\s*([a-zA-Z0-9_]+):\s*['"]([^'"]+)['"],/gm;
  let match;
  while ((match = entryRegex.exec(blockMatch[1]))) {
    slots[match[1]] = match[2];
  }
  return slots;
}

export async function runCatalogUpdate({
  configPath = DEFAULT_CONFIG_PATH,
  catalogPath = DEFAULT_CATALOG_PATH,
  tablesPath = DEFAULT_TABLES_PATH,
  inputPath,
  updatedDate,
  fetchImpl,
  logger = console,
} = {}) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const modelsDev = await fetchModelsDev({
    sourceUrl: config.sourceUrl,
    inputPath,
    fetchImpl,
  });
  const { catalog, tables, uncertain } = buildCatalogArtifacts(config, modelsDev, { updatedDate });
  atomicWriteJson(catalogPath, catalog);
  atomicWriteJson(tablesPath, tables);
  logger.log(
    `Updated model catalog (${catalog.updated}): ${catalog.providers.length} providers, `
    + `${Object.keys(tables.contextWindows).length} managed models, `
    + `${tables.temperatureUnsupported.length} temperature-unsupported models, `
    + `${uncertain.length} uncertain/kept entries.`,
  );
  return { catalog, tables, uncertain };
}

export async function runCatalogCheck({
  configPath = DEFAULT_CONFIG_PATH,
  catalogPath = DEFAULT_CATALOG_PATH,
  tablesPath = DEFAULT_TABLES_PATH,
  providersTsPath = DEFAULT_PROVIDERS_TS_PATH,
  modelsTsPath = DEFAULT_MODELS_TS_PATH,
  inputPath,
  fetchImpl,
  logger = console,
} = {}) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const modelsDev = await fetchModelsDev({
    sourceUrl: config.sourceUrl,
    inputPath,
    fetchImpl,
  });

  const currentCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const currentTables = fs.existsSync(tablesPath)
    ? JSON.parse(fs.readFileSync(tablesPath, 'utf8'))
    : null;

  const { catalog: expectedCatalog, tables: expectedTables, uncertain } = buildCatalogArtifacts(
    config,
    modelsDev,
    { updatedDate: currentCatalog.updated },
  );

  const retiredSet = new Set((config.retired ?? []).map((r) => r.id));
  const staleRows = [];
  const deprecatedOrMissing = [];
  const defaultMismatches = [];
  const retiredDefaults = [];
  const deprecatedKeptDefaults = [];
  const visionMismatches = [];

  const configByProvider = Object.fromEntries(config.providers.map((p) => [p.id, p]));
  const providerByModelId = new Map();
  for (const provider of config.providers) {
    for (const m of provider.models) {
      if (!providerByModelId.has(m.id)) {
        providerByModelId.set(m.id, provider.id);
      }
    }
  }
  for (const provider of currentCatalog.providers) {
    for (const m of provider.models) {
      if (!providerByModelId.has(m.id)) {
        providerByModelId.set(m.id, provider.id);
      }
    }
  }
  const formatModelRef = (modelId) => {
    const prov = providerByModelId.get(modelId);
    return prov ? `${prov}/${modelId}` : modelId;
  };

  // 1. Check current catalog providers/models against models.dev
  for (const provider of currentCatalog.providers) {
    const pConfig = configByProvider[provider.id];
    if (!pConfig?.modelsDevProvider) continue;
    const upstreamModels = modelsDev[pConfig.modelsDevProvider]?.models ?? {};
    const specById = Object.fromEntries(pConfig.models.map((m) => [m.id, m]));

    if (retiredSet.has(provider.default)) {
      retiredDefaults.push(`${provider.id}: default "${provider.default}" is retired`);
    } else if (pConfig.defaultUncertainReason) {
      deprecatedKeptDefaults.push(`${provider.id}/${provider.default}: ${pConfig.defaultUncertainReason}`);
    }

    for (const model of provider.models) {
      const upstream = upstreamModels[model.id];
      const spec = specById[model.id];
      if (retiredSet.has(model.id)) {
        deprecatedOrMissing.push(`${provider.id}/${model.id}: retired id still in catalog picker`);
      } else if (!upstream) {
        if (!spec?.uncertainReason) {
          deprecatedOrMissing.push(`${provider.id}/${model.id}: missing from models.dev[${pConfig.modelsDevProvider}]`);
        }
      } else if (
        upstream.status !== 'deprecated'
        && upstream.modalities?.input?.includes('image')
        && (!expectedTables.features[model.id]?.includes('vision') || !currentTables?.features?.[model.id]?.includes('vision'))
        && !spec?.noVisionReason?.trim()
      ) {
        visionMismatches.push(`${provider.id}/${model.id}: accepts images in models.dev but Neo marks it text-only (set noVisionReason if intended)`);
      } else if (upstream.status === 'deprecated') {
        if (!spec?.uncertainReason) {
          deprecatedOrMissing.push(`${provider.id}/${model.id}: deprecated in models.dev[${pConfig.modelsDevProvider}]`);
        }
      }
    }
  }

  // 2. Compare catalog structure & generated tables per model for stale rows
  const currentProvidersById = new Map(currentCatalog.providers.map((p) => [p.id, p]));
  const expectedProvidersById = new Map(expectedCatalog.providers.map((p) => [p.id, p]));
  for (const pid of new Set([...currentProvidersById.keys(), ...expectedProvidersById.keys()])) {
    const curP = currentProvidersById.get(pid);
    const expP = expectedProvidersById.get(pid);
    if (!curP) {
      staleRows.push(`${pid}: provider missing from model-catalog.json`);
      continue;
    }
    if (!expP) {
      staleRows.push(`${pid}: unexpected extra provider in model-catalog.json`);
      continue;
    }
    if (curP.default !== expP.default) {
      staleRows.push(`${pid}: catalog default stale (current="${curP.default}", expected="${expP.default}")`);
    }
    const curModels = new Map(curP.models.map((m) => [m.id, m]));
    const expModels = new Map(expP.models.map((m) => [m.id, m]));
    for (const mid of new Set([...curModels.keys(), ...expModels.keys()])) {
      const curM = curModels.get(mid);
      const expM = expModels.get(mid);
      if (!curM) {
        staleRows.push(`${pid}/${mid}: missing from model-catalog.json`);
      } else if (!expM) {
        staleRows.push(`${pid}/${mid}: unexpected extra model in model-catalog.json`);
      } else if (JSON.stringify(curM) !== JSON.stringify(expM)) {
        staleRows.push(`${pid}/${mid}: catalog metadata stale`);
      }
    }
  }

  if (!currentTables) {
    staleRows.push('src/shared/model-catalog-tables.json does not exist');
  } else {
    // Per-provider defaults
    const curDefaults = currentTables.defaults ?? {};
    const expDefaults = expectedTables.defaults ?? {};
    for (const pid of new Set([...Object.keys(curDefaults), ...Object.keys(expDefaults)])) {
      if (curDefaults[pid] !== expDefaults[pid]) {
        staleRows.push(`${pid}: defaults stale (current=${JSON.stringify(curDefaults[pid])}, models.dev=${JSON.stringify(expDefaults[pid])})`);
      }
    }
    const curVision = currentTables.visionDefaults ?? {};
    const expVision = expectedTables.visionDefaults ?? {};
    for (const pid of new Set([...Object.keys(curVision), ...Object.keys(expVision)])) {
      if (curVision[pid] !== expVision[pid]) {
        staleRows.push(`${pid}: visionDefaults stale (current=${JSON.stringify(curVision[pid])}, models.dev=${JSON.stringify(expVision[pid])})`);
      }
    }

    for (const pid of new Set([...Object.keys(currentTables.visionReleaseDates ?? {}), ...Object.keys(expectedTables.visionReleaseDates)])) {
      const current = currentTables.visionReleaseDates?.[pid] ?? {};
      const expected = expectedTables.visionReleaseDates[pid] ?? {};
      for (const id of new Set([...Object.keys(current), ...Object.keys(expected)])) {
        if (current[id] !== expected[id]) staleRows.push(`${pid}/${id}: visionReleaseDates stale`);
      }
    }

    // Per-model keyed sections
    for (const section of ['contextWindows', 'maxOutputTokens', 'pricingPer1M', 'features', 'reasoningTiers']) {
      const curObj = currentTables[section] ?? {};
      const expObj = expectedTables[section] ?? {};
      for (const mid of new Set([...Object.keys(curObj), ...Object.keys(expObj)])) {
        if (JSON.stringify(curObj[mid]) !== JSON.stringify(expObj[mid])) {
          staleRows.push(
            `${formatModelRef(mid)}: ${section} stale (current=${JSON.stringify(curObj[mid])}, models.dev=${JSON.stringify(expObj[mid])})`,
          );
        }
      }
    }

    // Per-model temperatureUnsupported set
    const curTemp = new Set(currentTables.temperatureUnsupported ?? []);
    const expTemp = new Set(expectedTables.temperatureUnsupported ?? []);
    for (const mid of new Set([...curTemp, ...expTemp])) {
      if (curTemp.has(mid) !== expTemp.has(mid)) {
        staleRows.push(
          `${formatModelRef(mid)}: temperatureUnsupported stale (current=${curTemp.has(mid)}, models.dev=${expTemp.has(mid)})`,
        );
      }
    }
  }

  // 3. Check providers.ts defaultModel vs catalog default
  if (fs.existsSync(providersTsPath)) {
    const tsDefaults = readProvidersDefaultModelsFromTs(providersTsPath, currentCatalog);
    for (const provider of currentCatalog.providers) {
      const tsDefault = tsDefaults[provider.id];
      if (tsDefault !== provider.default) {
        defaultMismatches.push(
          `providers.ts defaultModel mismatch for ${provider.id}: providers.ts="${tsDefault ?? '<missing>'}" vs catalog="${provider.default}"`,
        );
      }
    }
  }

  // 4. Check DEFAULT_MODELS slots (excluding compact) against retired/deprecated
  if (fs.existsSync(modelsTsPath)) {
    const slots = readDefaultModelsSlotsFromTs(modelsTsPath);
    for (const [slot, modelId] of Object.entries(slots)) {
      if (slot === 'compact') continue;
      if (retiredSet.has(modelId)) {
        retiredDefaults.push(`DEFAULT_MODELS.${slot}="${modelId}" points at a retired id`);
      }
    }
  }

  const totalProblems = staleRows.length + deprecatedOrMissing.length + defaultMismatches.length + retiredDefaults.length + visionMismatches.length;

  logger.log(`Model catalog --check (updated=${currentCatalog.updated}, source=${config.sourceUrl})`);
  logger.log(`  Managed providers checked: ${config.providers.filter((p) => p.modelsDevProvider).length}`);
  logger.log(`  Stale rows: ${staleRows.length}`);
  for (const item of staleRows) logger.log(`    - ${item}`);
  logger.log(`  Unexpected deprecated/missing ids: ${deprecatedOrMissing.length}`);
  for (const item of deprecatedOrMissing) logger.log(`    - ${item}`);
  logger.log(`  Default/catalog mismatches: ${defaultMismatches.length}`);
  for (const item of defaultMismatches) logger.log(`    - ${item}`);
  logger.log(`  Retired defaults: ${retiredDefaults.length}`);
  for (const item of retiredDefaults) logger.log(`    - ${item}`);
  logger.log(`  Vision-capable but marked text-only: ${visionMismatches.length}`);
  for (const item of visionMismatches) logger.log(`    - ${item}`);
  logger.log(`  Deprecated-but-kept defaults: ${deprecatedKeptDefaults.length}`);
  for (const item of deprecatedKeptDefaults) logger.log(`    - ${item}`);
  logger.log(`  Uncertain/kept ids (${uncertain.length}):`);
  for (const u of uncertain) {
    logger.log(`    - ${u.provider}/${u.model} [${u.status}]: ${u.reason}`);
  }

  return {
    ok: totalProblems === 0,
    staleRows,
    deprecatedOrMissing,
    defaultMismatches,
    retiredDefaults,
    deprecatedKeptDefaults,
    visionMismatches,
    uncertain,
  };
}

function parseCliArgs(argv) {
  const args = { check: false, inputPath: undefined, updatedDate: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--check') {
      args.check = true;
    } else if (token === '--input' && argv[i + 1]) {
      args.inputPath = argv[i + 1];
      i += 1;
    } else if (token === '--date' && argv[i + 1]) {
      args.updatedDate = argv[i + 1];
      i += 1;
    } else if (token === '--help' || token === '-h') {
      console.log('Usage: node scripts/catalog/update-model-catalog.mjs [--check] [--input <path>] [--date YYYY-MM-DD]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.check) {
      const report = await runCatalogCheck({ inputPath: args.inputPath });
      if (!report.ok) {
        process.exit(1);
      }
    } else {
      await runCatalogUpdate({ inputPath: args.inputPath, updatedDate: args.updatedDate });
    }
  } catch (err) {
    console.error(`[update-model-catalog] FAILED (existing catalog preserved): ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
