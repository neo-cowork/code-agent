import { CRON_NOT_DONE } from '../task/cronTerminalVerdict';
// ============================================================================
// cronRunCostMeter —— 单次 cron 运行的成本计量器（N-CRON-RUN-LEDGER-VISIBLE）。
// 用 scoped cost limit 充当纯计量：BudgetService 每落一条真实 usage 就记入当前
// scoped 上下文（budgetService.recordUsage → recordScopedUsage/recordScopedCost），
// run 结束后读 getCostUsd() 写进执行记录的 cost 字段。onCost 监听器把同一读数在
// 运行中增量窄写进 cost_usd（N-CRON-RUN-LEDGER-VISIBLE-FU1），进程中途被杀也留得下账。
//
// 任务声明了单次预算（maxRunBudget）时，计量器直接以该预算为上限——与
// runWithCronJobBudget 同阈值、同 in-flight 失败语义：越线抛 ScopedCostLimitExceededError，
// 由外层 runWithCronJobBudget 转成既有的「exceeded its $… budget limit」消息
// （该消息归 cronExecutionPolicy / N-CRON-BUDGET-STOP-NOTICE 单，这里绝不复述）。
// 未声明预算时用永不触顶的上限：真正的外层闸仍是 unattended 全局预算池。
//
// 嵌套方向（关键）：计量器必须是最内层。AsyncLocalStorage 只记最内层上下文，
// 所以 meter.run 包住真正的模型调用，runWithCronJobBudget 包在外面。带预算时
// 计量器与 job budget 用同一上限，越线仍抛 ScopedCostLimitExceededError，外层
// 原样转成既有措辞；计量器放在外层会让本次成本读成 $0。
// ============================================================================
import { createScopedCostLimit, type ScopedCostListener } from '../services/core/scopedCostLimit';
import { createCronExecutionCostWriter } from './cronPersistence';
import { isZeroPricedModel } from '../../shared/constants';
import { addCronRunCostUsd } from '../../shared/cronRunLedger';
import { wakeStoppedExecutionStatus } from '../services/roleAssets/roleWakeCancellation';
import type { CronJobAction, CronJobExecution } from '../../shared/contract/cron';
import { isCronAgentActionResult, isRecord } from './cronNormalizers';

/** 纯计量档的上限：高到永不触顶；若真越过，说明预算体系整体失守，fail-loud 合理。 */
const METER_ONLY_CAP_USD = 1_000_000;

export interface CronRunCostMeter {
  /** 在计量器作用域内执行一次模型调用；带预算时越线抛 ScopedCostLimitExceededError（同 job budget 语义）。 */
  run<T>(operation: () => Promise<T>): Promise<T>;
  /** 本次（可能多段）调用的实测成本（USD）；无模型调用时为 0。 */
  getCostUsd(): number;
}

/**
 * 模块内构造器（不走 export：生产入口一律经 createCronRunCostMeterForExecution，
 * 导出即 dead export，knip production 棘轮必报）。
 * @param maxRunBudget 任务的单次预算。传 undefined = 只计量不设闸（role-wake 历史上
 * 无预算闸，本单不扩权）。
 * @param options.onCost 每记一笔真实 usage 后收到本次尝试的累计成本（N-CRON-RUN-LEDGER-VISIBLE-FU1：
 * 运行中增量落库用；监听器抛错由 scoped 层吞掉，不影响计量与越线语义）。
 */
function createCronRunCostMeter(
  maxRunBudget: number | null | undefined,
  options?: { onCost?: ScopedCostListener },
): CronRunCostMeter {
  const scoped = createScopedCostLimit(
    maxRunBudget != null && maxRunBudget > 0 ? maxRunBudget : METER_ONLY_CAP_USD,
    options,
  );
  return {
    run: (operation) => scoped.run(operation),
    getCostUsd: () => scoped.getCostUsd(),
  };
}

/**
 * 入口接线（N-CRON-RUN-LEDGER-VISIBLE-FU1）：构建接好增量成本窄写的计量器——
 * 每笔真实 usage 落账时把累计成本窄写进仍处于 running 的执行行 cost_usd，进程
 * 中途被杀/挂死，interrupted 行也带真实花费。executionId 缺席（无执行行可写）时
 * 退回纯计量；收尾的整行写入不受影响、天然赢过增量写。
 */
export function createCronRunCostMeterForExecution(
  maxRunBudget: number | null | undefined,
  executionId: string | undefined,
): CronRunCostMeter {
  return createCronRunCostMeter(
    maxRunBudget,
    executionId === undefined ? undefined : { onCost: createCronExecutionCostWriter(executionId) },
  );
}

/**
 * 从 run 的产出读实测成本：成功路径读 result.costUsd（CronAgentActionResult 与
 * role-wake 结果两个形状），失败路径读挂在 Error 上的 cronRunCostUsd。
 * 其他 result 一律 undefined——云端结果、模型自由文本不猜成本。
 */
function readCronRunCostUsd(source: unknown): number | undefined {
  if (source instanceof Error) {
    return readPositiveCost((source as Error & { cronRunCostUsd?: unknown }).cronRunCostUsd);
  }
  if (!isRecord(source) || source.costUsd === undefined) return undefined;
  const knownShape = isCronAgentActionResult(source)
    || (typeof source.status === 'string' && typeof source.roleId === 'string');
  if (!knownShape) return undefined;
  return readPositiveCost(source.costUsd);
}

function readPositiveCost(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * 包月/免费额度标记（N-FIX-CRON-SUBSCRIPTION-COST-ALWAYS-UNRECORDED）：本次模型在价表里是 0 元、
 * 计量器也确实读到 0 → true；有正的实测成本（嵌套了计价调用）或模型不是 0 元 → undefined。
 * 不编造美元数，只给「不按美元计费」的机读标记。
 */
export function cronFlatFeeForModel(
  modelConfig: { provider: string; model: string } | undefined,
  costUsd: number,
): true | undefined {
  if (!modelConfig || costUsd > 0) return undefined;
  return isZeroPricedModel(modelConfig.provider, modelConfig.model) ? true : undefined;
}

/** role-wake 成功结果：按醒来会话实际用的模型补 flatFee（跳过的唤醒没有会话，不打标）。 */
export async function markWakeFlatFee<T extends { sessionId?: string }>(result: T): Promise<T | (T & { flatFee: true })> {
  if (!result.sessionId) return result;
  const { getSessionManager } = await import('../services/infra/sessionManager');
  const session = await getSessionManager().getSession(result.sessionId);
  return cronFlatFeeForModel(session?.modelConfig, 0) ? { ...result, flatFee: true } : result;
}

/**
 * 把一次尝试的产出（成功 result / 失败 Error）并入执行记录：累计成本 + flatFee 标记。
 * 有任何正成本即以美元为准、清掉标记；cloud/无模型调用的行两者都不写。
 */
export function applyCronRunOutcome(execution: CronJobExecution, source: unknown): void {
  // Both first attempts and retries come through here before persistence.
  // Synthetic notDone digests alone do not imply a cron_not_done verdict.
  if (execution.status === 'completed' && execution.runsOn === 'local'
    && isCronAgentActionResult(source) && source.sessionId === execution.sessionId
    && CRON_NOT_DONE in source && source[CRON_NOT_DONE] === true) {
    execution.status = 'incomplete';
    execution.error = 'cron_not_done';
  }
  execution.cost = addCronRunCostUsd(execution.cost, readCronRunCostUsd(source));
  const flagged = source instanceof Error
    ? (source as Error & { cronRunFlatFee?: unknown }).cronRunFlatFee === true
    : isRecord(source) && source.flatFee === true;
  if (execution.cost !== undefined) delete execution.flatFee;
  else if (flagged) execution.flatFee = true;
}

/** 把实测成本（或包月标记）挂到失败的 Error 上（失败路径的记账通道；成功路径走 result.costUsd / result.flatFee）。 */
export function attachCronRunCost(
  error: unknown,
  meter: CronRunCostMeter,
  modelConfig?: { provider: string; model: string },
): void {
  if (!(error instanceof Error)) return;
  const costUsd = meter.getCostUsd();
  if (costUsd <= 0) {
    if (cronFlatFeeForModel(modelConfig, costUsd) && !('cronRunFlatFee' in error)) {
      (error as Error & { cronRunFlatFee?: true }).cronRunFlatFee = true;
    }
    return;
  }
  if ('cronRunCostUsd' in error) return;
  (error as Error & { cronRunCostUsd?: number }).cronRunCostUsd = costUsd;
}

/** Agent delivery needs the final outcome before the outer attempt returns.
 * Apply each attempt's cost and terminal verdict exactly once, including retries. */
export function settleLocalCronAction(execution: CronJobExecution, type: CronJobAction['type'], result: unknown) {
  if (execution.status !== 'running') return;
  if (isCronAgentActionResult(result)) execution.sessionId = result.sessionId;
  const wakeStop = wakeStoppedExecutionStatus(type, result);
  execution.status = wakeStop ?? 'completed';
  execution.result = wakeStop ? undefined : result;
  applyCronRunOutcome(execution, result);
  return wakeStop;
}
