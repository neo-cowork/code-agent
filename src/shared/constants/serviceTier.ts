// ============================================================================
// service_tier（OpenAI Responses 请求档位）
//
// N-MODELCAT-SERVICE-TIER-WIRE：无人值守 run 走半价档的机制接线。真机调用、
// 价格倍率 UI、provider smoke 都留在父单（N-MODELCAT-SERVICE-TIER）。
// ============================================================================

/**
 * 无人值守 run 默认下发的半价档。
 *
 * 2026-10-14 真调用：gpt-6.1-sol /v1/responses 返回 service_tier='flex'。
 * 半价倍率来自官方定价文档；usage 已核算，未对账账单。
 * 证据：N-MODELCAT-SERVICE-TIER-REALCALL（私档）；其他模型仍未真调用核对。
 */
export const UNATTENDED_SERVICE_TIER = 'flex';

const SERVICE_TIER_ELIGIBLE_PROVIDER = 'openai';

export function isServiceTierEligibleProvider(provider: string): boolean {
  return provider === SERVICE_TIER_ELIGIBLE_PROVIDER;
}

/**
 * 档位 → 计费倍率（作用于 computeUsageCostUsd 的输入、输出、缓存读、缓存写四项）。
 * 表外档位（standard/缺席及未知值）一律 1x：只有实测过的折价档才进表，绝不按档位名猜价。
 *
 * flex = 0.5：N-MODELCAT-SERVICE-TIER-REALCALL（PR #2406，真调用 gpt-6.1-sol
 * /v1/responses）——flex 请求返回 service_tier='flex'、usage 9 in / 6 out，
 * 按 input $1/M、output $5/M 计费，恰为标准价（$2/M、$10/M）的 0.5x。
 * 缓存写：2026-12-17 真调用写入 20679 token，OpenAI 账单 "flex | gpt-6.1-sol, cache
 * writes" 记 $0.03（半价 $0.0258，原价 $0.0517）。缓存读：官方价目 flex 同 Batch 价，
 * 也是半价，未用账单核对。
 */
export const SERVICE_TIER_COST_MULTIPLIER: Readonly<Record<string, number>> = {
  flex: 0.5,
};

/** JSON error.param 指向 service_tier 且状态码命中 → 判为档位拒绝。 */
const PARAM_STATUSES: readonly number[] = [400, 422];

/** error.param 匹配这个参数名才算档位拒绝（其他参数的 400/422 原样抛）。 */
const PARAM = 'service_tier';

/** error.code 命中这些值且状态码命中 → 判为档位拒绝。 */
const CODES: readonly string[] = ['unsupported_value', 'invalid_value'];

/** error.code 类信号适用的状态码（与 param 类同族）。 */
const CODE_STATUSES: readonly number[] = [400, 422];

/**
 * 半价档当前不可用 → 摘档重试，不算失败。两种到达方式：HTTP 429，或 HTTP 200 之后在流里报错。
 * 2026-12-17 真调用：gpt-6.1-sol 流式 flex 请求返回 HTTP 200，随后 error / response.failed 事件带
 * type='resource_unavailable'、code='flex_unavailable'。
 */
const UNAVAILABLE: { status: number; codes: readonly string[] } = { status: 429, codes: ['resource_unavailable', 'flex_unavailable'] };

/**
 * 档位拒绝信号全集（结构化判据，绝不按报错文本枚举——上游自由文案换版就漏）。
 *
 * 2026-10-14 真调用：gpt-6.1-sol /v1/responses，service_tier='flex_invalid'
 * 返回 HTTP 400 / code='invalid_value' / param='service_tier'，命中 code 分支。
 * 精确原始错误体由 responsesProvider.serviceTier.test.ts 离线回放。
 * UNVERIFIED：422、unsupported_value、HTTP 429 形式的不可用尚未真调用核对。
 */
export const SERVICE_TIER_REJECTION = {
  paramStatuses: PARAM_STATUSES,
  param: PARAM,
  codes: CODES,
  codeStatuses: CODE_STATUSES,
  unavailable: UNAVAILABLE,
} as const;

/**
 * 中继拒绝 Responses 内置工具（如 web_search）的信号。
 *
 * 2026-11-15 真调用：tokenrhythm.studio/v1/responses，model=deepseek-v4-flash-0731，
 * 带 tools:[{type:'web_search'}] 返回 HTTP 400 / error.code='RESPONSES_FEATURE_NOT_SUPPORTED'
 * （message 为中文「当前模型或上游不支持 Responses 能力：web_search」，param=null）；
 * 去掉该工具同请求 200。只认 status + code 令牌，不按自由文案枚举。
 */
export const RESPONSES_FEATURE_REJECTION = {
  status: 400,
  code: 'RESPONSES_FEATURE_NOT_SUPPORTED',
} as const;
