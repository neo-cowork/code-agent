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
 * 判断某个内置 provider 是否被指向了非官方自定义中转地址（如 openai → https://co.air-outer.com/v1）。
 * 未配 baseUrl、非内置 provider 或 host 匹配官方端点时返回 false。
 */
export function isCustomRelayBaseUrl(provider: string, baseUrl: string | undefined): boolean {
  const trimmed = baseUrl?.trim();
  if (!trimmed || !PROVIDER_REGISTRY[provider]) return false;
  let actualHost: string;
  try {
    actualHost = new URL(trimmed).host.toLowerCase();
  } catch {
    return false;
  }
  const officialEndpoints: string[] = [];
  const primary = (MODEL_API_ENDPOINTS as Record<string, string | undefined>)[provider];
  if (primary) officialEndpoints.push(primary);
  if (provider === 'zhipu' && MODEL_API_ENDPOINTS.zhipuOfficial) {
    officialEndpoints.push(MODEL_API_ENDPOINTS.zhipuOfficial);
  }
  if (provider === 'anthropic' && MODEL_API_ENDPOINTS.claude) {
    officialEndpoints.push(MODEL_API_ENDPOINTS.claude);
  }
  if (officialEndpoints.length === 0) return false;
  return !officialEndpoints.some((endpoint) => {
    try {
      return new URL(endpoint).host.toLowerCase() === actualHost;
    } catch {
      return false;
    }
  });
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
    const modelsSettings = getConfigService().getSettings().models;
    const connection = modelsSettings?.providers?.[provider];
    const configured = connection?.models?.[modelId];
    if (!configured) {
      // 自定义连接没登记这个型号：直连哪家就用哪家的型号资料。候选挑选和实际发送都走这里，不会一边说能看图、一边把图去掉。
      const vendor = PROVIDER_REGISTRY[provider] ? undefined : builtinVendorByHost(connection?.baseUrl);
      const inferred = PROVIDER_REGISTRY[vendor ?? '']?.models.find((model) => model.id === modelId);
      if (inferred) return inferred;
      // 用户显式将未注册型号配置到视觉槽位（routing.vision / taskStrategy.profiles.vision），
      // 或在自定义中转站上配置了未注册的主模型（如 openai + custom relay + step-canvas-internal）：
      // 必须与候选挑选同源声明 supportsVision: true，否则 modelReplaySanitizer 与 aiSdkAdapter 会把图片剥掉/拒发。
      const isExplicitVisionSlot =
        (modelsSettings?.routing?.vision?.provider === provider && modelsSettings?.routing?.vision?.model === modelId)
        || (modelsSettings?.taskStrategy?.profiles?.vision?.provider === provider && modelsSettings?.taskStrategy?.profiles?.vision?.model === modelId);
      const isCustomRelayConfiguredModel =
        isCustomRelayBaseUrl(provider, connection?.baseUrl)
        && connection?.model === modelId;
      if (isExplicitVisionSlot || isCustomRelayConfiguredModel) {
        return {
          id: modelId,
          name: modelId,
          capabilities: ['vision'],
          maxTokens: getModelMaxOutputTokens(modelId, provider),
          supportsTool: true,
          supportsVision: true,
          supportsStreaming: true,
        };
      }
      return null;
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
