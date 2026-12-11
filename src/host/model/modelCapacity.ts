// 调用前看免费池占用：「自动」模式或打开了「满载自动换模型」时，当前模型满载就换同一家里空闲的已启用模型。
// 只认能公开查占用的服务（AMD Token Factory 的 /load、OpenRouter :free 的 endpoints 在线率）；
// 查不到、超时、解析失败一律当「不知道」，原样用当前模型，绝不因为探测挡住请求。
import type { ModelConfig } from '../../shared/contract/model';
import { getCapacityProbeKind, resolveCapacityBaseUrl } from '../../shared/modelRuntime';
import { getConfigService } from '../services';
import { createLogger } from '../services/infra/logger';
import { makeAiSdkFetch } from './adapters/aiSdkFetch';

const logger = createLogger('ModelCapacity');

interface ModelLoad {
  full: boolean;
  /** 0–100，越大越忙 */
  utilization: number;
}

export interface CapacitySwap {
  model: string;
  /** 换到的模型在用户配置里的输出上限（没配就 undefined，由调用方按目录重算）。 */
  maxTokens?: number;
  from: ModelLoad;
  to: ModelLoad;
  source: string;
}

const CACHE_MS = 30_000;
const PROBE_TIMEOUT_MS = 1_500;
// OpenRouter 一个模型一次请求，满载时最多再看这么多个候选。
const MAX_PER_MODEL_PROBES = 4;
// OpenRouter 所有上游近 5 分钟在线率都低于这个值才算满载。
const OPENROUTER_FULL_UPTIME = 50;

const jsonCache = new Map<string, { at: number; value: Promise<unknown> }>();

function getJson(url: string, provider: string): Promise<unknown> {
  const hit = jsonCache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = (async () => {
    const res = await makeAiSdkFetch(provider)(url, { method: 'GET', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  })().catch((error: unknown) => {
    logger.debug(`[capacity] probe ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  jsonCache.set(url, { at: Date.now(), value });
  return value;
}

interface LoadSource {
  name: string;
  /** 只在这类模型之间换（OpenRouter 只在 :free 之间换，免得换到付费模型）。 */
  eligible(model: string): boolean;
  read(model: string): Promise<ModelLoad | null>;
}

function amdTokenFactorySource(origin: string, provider: string): LoadSource {
  return {
    name: 'AMD Token Factory',
    eligible: () => true,
    async read(model) {
      const json = await getJson(`${origin}/radeon/api/tokenfactory/load`, provider) as
        { models?: Record<string, { state?: string; utilization?: number }> } | null;
      const entry = json?.models?.[model];
      if (!entry || typeof entry.utilization !== 'number') return null;
      return { full: entry.state === 'full', utilization: entry.utilization };
    },
  };
}

function openRouterFreeSource(baseUrl: string, provider: string): LoadSource {
  return {
    name: 'OpenRouter',
    eligible: (model) => model.endsWith(':free'),
    async read(model) {
      const json = await getJson(`${baseUrl}/models/${model}/endpoints`, provider) as
        { data?: { endpoints?: Array<{ uptime_last_5m?: number | null }> } } | null;
      const endpoints = json?.data?.endpoints;
      if (!Array.isArray(endpoints) || endpoints.length === 0) return null;
      const best = Math.max(...endpoints.map((e) => (typeof e.uptime_last_5m === 'number' ? e.uptime_last_5m : 100)));
      return { full: best < OPENROUTER_FULL_UPTIME, utilization: 100 - best };
    },
  };
}

function sourceFor(provider: string, baseUrl: string | undefined): LoadSource | null {
  const kind = getCapacityProbeKind(provider, baseUrl);
  const base = (baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  if (kind === 'amd-token-factory') return amdTokenFactorySource(new URL(base).origin, provider);
  if (kind === 'openrouter') return openRouterFreeSource(base, provider);
  return null;
}

/**
 * 当前模型满载时返回同家里最空的已启用模型；其余情况（含查不到）返回 null。
 * 默认只在「自动」模式（adaptive=true）下换：用户明确指定的模型严格照用（契约 shared/contract/model.ts adaptive，
 * 12-11 林晨拍板）；用户在该服务设置里打开「满载自动换模型」（capacityAutoSwitch）才对指定模型也换。
 */
export async function pickCapacitySwap(config: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl' | 'adaptive'>): Promise<CapacitySwap | null> {
  try {
    const providerConfig = getConfigService().getSettings().models?.providers?.[config.provider];
    if (config.adaptive !== true && providerConfig?.capacityAutoSwitch !== true) return null;
    const source = sourceFor(config.provider, resolveCapacityBaseUrl(config.baseUrl, providerConfig?.baseUrl));
    if (!source || !source.eligible(config.model)) return null;
    const current = await source.read(config.model);
    if (!current?.full) return null;

    // 只看用户配置里显式启用的模型（不含目录默认项：OpenRouter 目录模型默认 enabled）。
    const all = Object.entries(providerConfig?.models ?? {})
      .filter(([, m]) => m?.enabled === true)
      .map(([id, m]) => ({ id, ...m }));
    const self = all.find((m) => m.id === config.model);
    const candidates = all.filter((m) => m.id !== config.model
      && source.eligible(m.id)
      && m.supportsTool !== false
      && (self?.supportsVision !== true || m.supportsVision === true));
    // AMD 一次请求就拿到全部模型，全看；按模型查的只看前几个。
    const probed = source.name === 'OpenRouter' ? candidates.slice(0, MAX_PER_MODEL_PROBES) : candidates;
    let best: { model: string; maxTokens?: number; load: ModelLoad } | null = null;
    for (const candidate of probed) {
      const load = await source.read(candidate.id);
      if (load && !load.full && (!best || load.utilization < best.load.utilization)) best = { model: candidate.id, maxTokens: candidate.maxTokens, load };
    }
    if (!best) {
      logger.info(`[capacity] ${config.provider}/${config.model} 满载（${current.utilization}%），同家没有更空的已启用模型，照常调用`);
      return null;
    }
    return { model: best.model, maxTokens: best.maxTokens, from: current, to: best.load, source: source.name };
  } catch (error) {
    logger.debug(`[capacity] probe skipped: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
