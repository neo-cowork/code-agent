import type { ModelInfo } from '../../shared/contract';
import { getModelMaxOutputTokens, MODEL_API_ENDPOINTS, VISION_DEFAULT_MODELS, ZHIPU_VISION_MODEL } from '../../shared/constants';
import { getConfigService } from '../services/core/configService';
import { PROVIDER_REGISTRY } from './providerRegistry';

/**
 * 自定义连接直连的是哪家内置供应商（如智谱 Coding 套餐接成自定义连接）：按官方接口域名认。
 * 中转站（含 0ki）认不出，返回 undefined。
 */
export function builtinVendorByHost(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    const { host } = new URL(baseUrl);
    return Object.keys(VISION_DEFAULT_MODELS).find((vendor) => {
      // zhipu 的默认端点是 0ki 中转，官方域名另有一项
      const endpoint = (MODEL_API_ENDPOINTS as Record<string, string>)[vendor === 'zhipu' ? 'zhipuOfficial' : vendor];
      return endpoint !== undefined && new URL(endpoint).host === host;
    });
  } catch {
    return undefined;
  }
}

/**
 * 这个连接看图先用哪款。内置智谱没改过地址时走 0ki 中转，它对 glm-5.4 回 403「当前账户无权访问该模型」
 * （2026-12-17 实测），先用两边都通的那款，免得每张图白失败一次。
 */
export function visionDefaultModel(provider: string, baseUrl: string | undefined): string | undefined {
  const isRelay = provider === 'zhipu'
    && URL.parse(baseUrl?.trim() || MODEL_API_ENDPOINTS.zhipu)?.host === new URL(MODEL_API_ENDPOINTS.zhipu).host;
  return isRelay ? ZHIPU_VISION_MODEL : VISION_DEFAULT_MODELS[builtinVendorByHost(baseUrl) ?? provider];
}

/** Resolve the same catalog and user-configured capabilities for both engines. */
export function resolveModelInfo(provider: string, modelId: string): ModelInfo | null {
  const registered = PROVIDER_REGISTRY[provider]?.models.find((model) => model.id === modelId);
  if (registered) return registered;
  try {
    const connection = getConfigService().getSettings().models?.providers?.[provider];
    const configured = connection?.models?.[modelId];
    if (!configured) {
      // 自定义连接没登记这个型号：直连哪家就用哪家的型号资料。候选挑选和实际发送都走这里，不会一边说能看图、一边把图去掉。
      const vendor = PROVIDER_REGISTRY[provider] ? undefined : builtinVendorByHost(connection?.baseUrl);
      return PROVIDER_REGISTRY[vendor ?? '']?.models.find((model) => model.id === modelId) ?? null;
    }
    return {
      id: modelId,
      name: configured.label ?? modelId,
      capabilities: configured.capabilities ?? [],
      maxTokens: getModelMaxOutputTokens(modelId, provider, configured.maxTokens),
      supportsTool: configured.supportsTool !== false,
      supportsVision: configured.supportsVision === true,
      supportsStreaming: configured.supportsStreaming !== false,
    };
  } catch {
    return null;
  }
}
