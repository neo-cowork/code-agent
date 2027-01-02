// ============================================================================
// 闸2：软评审闸 —— 派一个带工具的 Reviewer 子代理（路由强模型）评无法落退出码
// 的软条件（如"重构是否合理 / 有没有引入坏味道"），给出 PASS/FAIL 裁决。
//
// 与闸1（goalVerifyGate）的本质区别：闸1 是确定性的（看退出码），闸2 靠 LLM 判
// 软条件，天然非确定性。所以 verdict 解析必须 robust——找不到明确 VERDICT 时默认
// FAIL，宁可让模型多跑一轮也别误放行（见 内部文档 §3 闸2）。
// ============================================================================

import { AgentFailureCode, inferAgentFailureCode } from '../../shared/contract/agentFailure';
import { goalReviewCopy } from '../../shared/i18n/goalReviewGate';
import type { SubagentResult } from './subagentExecutorTypes';
import { getSubagentExecutor } from './subagentExecutor';
import {
  buildReviewPrompt,
  REPLY_REVIEW_SYSTEM_PROMPT,
  REVIEW_SYSTEM_PROMPT,
  type ReviewEvidence,
} from '../prompts/goalReview';
import { getToolResolver } from '../tools/dispatch/toolResolver';
import { getModelConfig } from './hybrid/coreAgents';
import { resolveProviderApiKey } from '../model/providers/providerResolution';
import { getProviderHealthMonitor } from '../model/providerHealthMonitor';
import { GOAL_MODE } from '../../shared/constants';
import { resolveServiceTier, withServiceTier } from './serviceTier';
import { createLogger } from '../services/infra/logger';
import type { ModelConfig } from '../../shared/contract';
import type { HookManager } from '../hooks/hookManager';

const logger = createLogger('GoalReviewGate');

export interface ReviewGateResult {
  pass: boolean;
  /** reviewer 给出的简短理由 + 关键证据（注回模型用） */
  reason: string;
  /** 是否成功解析出明确 VERDICT；false → 默认 FAIL（防误放行） */
  parsed: boolean;
  /** 评审判定条件在本会话内根本不可达成 → 调用方主动止损（roadmap 1.4） */
  impossible?: boolean;
  /**
   * 评审基础设施不可用（auth/4xx 类 infra 错误，降级重试后仍失败）→ 未产生任何
   * 评审结论。调用方不得按"评审不过"处理（不烧修复预算、不注误导反馈），应走
   * 降级放行诚实收尾。infra 故障是环境信号，不是能力信号。
   */
  unverifiable?: boolean;
}

/**
 * auth/4xx 类 infra 错误判别（对齐 retryStrategy 的 NON_RETRYABLE_PATTERNS 中
 * key/配额/权限一族）：这类错误意味着"评审子代理根本没跑起来"，与被评审内容
 * 的质量无关，绝不能落成评审 FAIL。
 */
const REVIEW_INFRA_ERROR_PATTERNS = [
  'invalid_api_key',
  'invalid api key',
  'invalid token',
  'api key',
  'unauthorized',
  'authentication',
  'forbidden',
  'insufficient_quota',
  'insufficient balance',
  'payment required',
  'no available accounts',
];

/**
 * 状态码用词边界匹配（Gemini R1-H1）：裸 substring '401' 会误伤
 * "Request failed after 4013ms" 这类消息，把普通错误误吞成 infra。
 */
const REVIEW_INFRA_STATUS_CODE_RE = /\b40[123]\b/;

function isReviewInfraError(message: string): boolean {
  const normalized = message.toLowerCase();
  if (REVIEW_INFRA_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern))) return true;
  return REVIEW_INFRA_STATUS_CODE_RE.test(message);
}

/**
 * 健康监视器已判 unavailable 的 provider（如持续 401）在选型时直接跳过。
 * 监视器的键有两套口径（retryStrategy 路径用显示名 'Xiaomi'，aiSdkAdapter/
 * modelRouter 用 provider id 'xiaomi'），按大小写不敏感匹配。
 * fail-open：健康信号缺失/监视器没初始化 → 返回 false 保持现行为。
 */
function isProviderUnavailable(provider: string): boolean {
  try {
    for (const [name, health] of getProviderHealthMonitor().getHealthMap()) {
      if (name.toLowerCase() === provider.toLowerCase() && health.status === 'unavailable') {
        return true;
      }
    }
  } catch { /* fail-open */ }
  return false;
}

/** 从 RuntimeContext 凑出来的派发依赖 */
export interface ReviewGateDeps extends ReviewEvidence {
  /** run 的工作目录（reviewer 据此读真实文件） */
  workingDirectory: string;
  sessionId: string;
  abortSignal?: AbortSignal;
  hookManager?: HookManager;
  /** 主 run 正在用的模型（powerful tier 无可用 key 时的降级目标） */
  parentModelConfig?: ModelConfig;
}

/**
 * 评审强制 standard 档（resolveServiceTier isReview=true 恒无档）：评审是交互链路的
 * 质量闸，父 run 的半价档（无人值守省钱）不该拖慢它；带档也要摘掉。
 */
function stripTierForReview(config: ModelConfig): ModelConfig {
  return withServiceTier(config, resolveServiceTier('default', config.serviceTier, true));
}

/**
 * 解析评审类子代理（闸2 / delivery critic）使用的模型 —— 可用性降级链。
 *
 * powerful tier（默认 DEFAULT_PROVIDER/DEFAULT_MODEL = xiaomi/mimo）指向的 provider
 * 在用户机器上可能根本没配 key：主 run 能跑 ≠ powerful 能跑，两者是独立配置。
 * 实测无 XIAOMI_API_KEY 时评审子代理报 'Invalid API Key' → 闸2 永远默认 FAIL →
 * 软目标在这类机器上永远完不成（只能跑满轮次被闸3 强停）；delivery critic 则永远
 * 被静默跳过（质量门形同虚设）。
 *
 * 降级链：powerful 有可解析的 key → 用 powerful（保留强模型评审的设计意图）；
 * 没有 → 降级用主 run 的模型（主 run 本身在跑，证明它一定可用）。
 */
export function resolveReviewModelConfig(parentModelConfig?: ModelConfig): ModelConfig {
  const powerful: ModelConfig = { ...getModelConfig('powerful') };
  // 子代理路径的 key 解析策略（trustConfigKey:false）：configService → env
  if (resolveProviderApiKey(powerful, { trustConfigKey: false })) {
    // key 存在 ≠ key 有效：key 配了但已失效（持续 401）时健康监视器会把该
    // provider 判成 unavailable——选型消费该信号，省一次注定失败的往返。
    if (parentModelConfig && isProviderUnavailable(powerful.provider)) {
      logger.warn('[GoalGate] powerful tier provider 健康状态 unavailable（key 可能已失效），评审子代理降级用主 run 模型', {
        powerful: `${powerful.provider}/${powerful.model}`,
        fallback: `${parentModelConfig.provider}/${parentModelConfig.model}`,
      });
      return stripTierForReview({ ...parentModelConfig });
    }
    return stripTierForReview(powerful);
  }
  if (parentModelConfig) {
    logger.warn('[GoalGate] powerful tier 无可用 API key，评审子代理降级用主 run 模型', {
      powerful: `${powerful.provider}/${powerful.model}`,
      fallback: `${parentModelConfig.provider}/${parentModelConfig.model}`,
    });
    return stripTierForReview({ ...parentModelConfig });
  }
  return stripTierForReview(powerful);
}

/**
 * 从 reviewer 输出里解析裁决。
 * 取【最后】一个 VERDICT（容忍模型在前文复述格式说明）。容忍 markdown 加粗、
 * 中英文冒号、PASS/FAIL 大小写。找不到明确 VERDICT → parsed=false，调用方默认 FAIL。
 */
export function parseVerdict(output: string): { pass: boolean; parsed: boolean; impossible?: boolean } {
  const matches = [...output.matchAll(/VERDICT\s*[:：]\s*\*{0,2}\s*(PASS|FAIL|IMPOSSIBLE)/gi)];
  if (matches.length === 0) {
    return { pass: false, parsed: false };
  }
  const last = matches[matches.length - 1][1].toUpperCase();
  if (last === 'IMPOSSIBLE') {
    return { pass: false, parsed: true, impossible: true };
  }
  return { pass: last === 'PASS', parsed: true };
}

function reviewFailureReason(
  failure: Pick<SubagentResult, 'failureCode' | 'cancellationReason' | 'error'>,
  infra = false,
): string {
  if (infra) {
    return /\b402\b|quota|balance|no available accounts/i.test(failure.error ?? '')
      ? goalReviewCopy.quota : goalReviewCopy.access;
  }
  switch (inferAgentFailureCode(failure)) {
    case AgentFailureCode.Timeout:
      return goalReviewCopy.timeout;
    case AgentFailureCode.StepCapReached:
    case AgentFailureCode.BudgetExhausted:
      return goalReviewCopy.limit;
    case AgentFailureCode.CancelledByUser:
    case AgentFailureCode.CancelledByParent:
    case AgentFailureCode.ParentGone:
      return goalReviewCopy.stopped;
    default:
      return goalReviewCopy.failed;
  }
}

/** 单次评审派发的结果：产生了评审结论，或撞上 infra 类错误（没有结论） */
type ReviewAttemptOutcome =
  | { kind: 'result'; result: ReviewGateResult }
  | { kind: 'infra'; error: string };

async function executeReviewAttempt(
  modelConfig: ModelConfig,
  reviewCondition: string,
  goal: string,
  deps: ReviewGateDeps,
): Promise<ReviewAttemptOutcome> {
  // reviewer 只给只读检索工具（read/grep/glob/ls，不含 bash/write/edit）：
  // 闸2 评的是"无法落退出码的软判断"，跑命令/测试是闸1 的活；且子代理权限策略
  // 默认就拦 execute 级 bash，给了也只会被拒、白费迭代还污染上下文（实测）。
  // 配合 requestPermission 自动放行——只读工具无副作用，自动放行安全。
  let result;
  try {
    result = await getSubagentExecutor().execute({
      prompt: buildReviewPrompt(reviewCondition, goal, deps),
      config: {
        name: 'goal-review',
        systemPrompt: deps.replyEvidence ? REPLY_REVIEW_SYSTEM_PROMPT : REVIEW_SYSTEM_PROMPT,
        availableTools: deps.replyEvidence ? [] : ['Read', 'Grep', 'Glob', 'ListDirectory'],
        maxIterations: GOAL_MODE.REVIEW_MAX_ITERATIONS,
      },
      context: {
        sessionId: deps.sessionId,
        cwd: deps.workingDirectory,
        modelConfig,
        resolver: getToolResolver(),
        permission: { request: async () => true },
        events: { emit: () => undefined },
        abortSignal: deps.abortSignal ?? new AbortController().signal,
        hooks: deps.hookManager,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 取消/中止不算 infra（对称 result.cancellationReason 的过滤，Gemini R1-M1）：
    // 即使中止错误的消息碰巧含 infra 词（如 "request forbidden by abort signal"）
    const isAborted = (err instanceof Error && err.name === 'AbortError') || deps.abortSignal?.aborted;
    // infra 类错误（auth/4xx）→ 交给调用方走降级重试/unverifiable，不落评审 FAIL
    if (!isAborted && isReviewInfraError(message)) {
      return { kind: 'infra', error: message };
    }
    // 其余抛错 → 默认 FAIL（不误放行），只把固定说明注回模型
    logger.warn('[GoalGate] review subagent threw, defaulting to FAIL', { error: message });
    const reason = reviewFailureReason({
      error: message,
      failureCode: isAborted ? AgentFailureCode.CancelledByParent : undefined,
    });
    return { kind: 'result', result: { pass: false, parsed: false, reason } };
  }

  // 子代理执行失败（取消/预算耗尽/child-error）→ 默认 FAIL；
  // 但 child-error 若是 infra 类（非取消）同样不许伪装成评审不过
  if (!result.success) {
    if (!result.cancellationReason && result.error && isReviewInfraError(result.error)) {
      return { kind: 'infra', error: result.error };
    }
    logger.warn('[GoalGate] review subagent failed, defaulting to FAIL', {
      error: result.error,
      cancellationReason: result.cancellationReason,
    });
    return {
      kind: 'result',
      result: {
        pass: false,
        parsed: false,
        reason: reviewFailureReason(result),
      },
    };
  }

  const lastLine = result.output.trimEnd().split('\n').at(-1)?.trim() ?? '';
  const verdict = parseVerdict(deps.replyEvidence
    ? (/^VERDICT: (?:PASS|FAIL|IMPOSSIBLE)$/.test(lastLine) ? lastLine : '')
    : result.output);
  const reason = result.output.slice(0, GOAL_MODE.REVIEW_OUTPUT_MAX_CHARS).trim() || goalReviewCopy.empty;
  logger.debug('[GoalGate] review finished', {
    pass: verdict.pass,
    parsed: verdict.parsed,
    iterations: result.iterations,
    toolsUsed: result.toolsUsed,
    // 诊断：模型最终输出尾部，确认 VERDICT 行是否真的产出（非确定性闸的可观测性）
    outputTail: result.output.slice(-220),
  });

  return { kind: 'result', result: { pass: verdict.pass, parsed: verdict.parsed, impossible: verdict.impossible, reason } };
}

/**
 * 跑闸2：派 Reviewer 子代理（强模型 'powerful' tier）评 reviewCondition。
 * 仅在 goal 契约带 reviewCondition 时由 messageProcessor 在闸1 pass 后调用。
 *
 * infra 故障降级链：评审模型撞 auth/4xx 类错误（key 配了但已失效等）时，用主
 * run 模型降级重试一次（主 run 本身在跑，它的 key 必然可用）；重试仍是 infra
 * 错误 → 返回 unverifiable（没有评审结论），绝不伪装成评审 FAIL。
 */
export async function runReviewGate(
  reviewCondition: string,
  goal: string,
  deps: ReviewGateDeps,
): Promise<ReviewGateResult> {
  logger.debug('[GoalGate] running review gate', { reviewCondition, cwd: deps.workingDirectory });

  // 强模型路由 + 可用性降级链（见 resolveReviewModelConfig）。只传 provider+model 时
  // apiKey/baseUrl 由 executor 内部 modelRouter/适配器自解析。
  const primary: ModelConfig = resolveReviewModelConfig(deps.parentModelConfig);
  let outcome = await executeReviewAttempt(primary, reviewCondition, goal, deps);

  if (outcome.kind === 'infra') {
    const parent = deps.parentModelConfig;
    const canRetryWithParent =
      parent && (parent.provider !== primary.provider || parent.model !== primary.model);
    if (canRetryWithParent) {
      logger.warn('[GoalGate] review model hit infra error, retrying once with parent run model', {
        error: outcome.error,
        primary: `${primary.provider}/${primary.model}`,
        fallback: `${parent.provider}/${parent.model}`,
      });
      outcome = await executeReviewAttempt(stripTierForReview({ ...parent }), reviewCondition, goal, deps);
    }
  }

  if (outcome.kind === 'infra') {
    logger.warn('[GoalGate] review infrastructure unavailable, marking unverifiable (not a review FAIL)', {
      error: outcome.error,
    });
    return {
      pass: false,
      parsed: false,
      unverifiable: true,
      reason: reviewFailureReason(outcome, true),
    };
  }

  return outcome.result;
}
