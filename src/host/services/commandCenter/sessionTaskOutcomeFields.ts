import { readTurnSignals, turnJudgeReady } from '../../model/jevTurnSignals';
import { RESULT_QUESTIONS } from '../../../shared/constants/jevTurnQuestions';
import type { SessionCommandTask } from './sessionCommandCenter';
// 后台任务终态事件里的结构化结局字段（助手自报的 outcome + 宿主判决 verdict + 只进展开详情的 rawDetail）。
import type { TaskOutcome } from '../../../shared/contract/backgroundTask';
import {
  composeSessionCommandTaskDisplayText,
  sessionTaskDeliveryFailureCode,
  type SessionTaskDeliveryFailure,
} from '../../../shared/constants/sessionCommandCenter';
import { composeTaskResultForModel } from './taskResultHandback';

export type UnconfirmedWriteOutcome = 'unconfirmed' | 'partial' | 'uncertain';

export function parseUnconfirmedWriteOutcome(value: unknown): UnconfirmedWriteOutcome | undefined {
  return value === 'unconfirmed' || value === 'partial' || value === 'uncertain' ? value : undefined;
}

export function readTaskUnconfirmedWriteOutcome(task: object | undefined): UnconfirmedWriteOutcome | undefined {
  if (!task || !('unconfirmedWriteOutcome' in task)) return undefined;
  // An incomplete deletion is a verified failure, including on deferred projection.
  if ('leftoverPaths' in task && task.leftoverPaths) return undefined;
  return parseUnconfirmedWriteOutcome(task.unconfirmedWriteOutcome);
}

/** task_completed / task_error 事件数据 → 任务上要记的结局与原始详情。形状不对一律当没有。 */
export function readOutcomeFields(event: object | undefined): {
  outcome?: TaskOutcome;
  rawDetail?: string;
  desktopVerification?: 'unverified';
  sensitiveStepReport?: string;
  verdict?: SessionTaskDeliveryFailure;
  unconfirmedWriteOutcome?: UnconfirmedWriteOutcome;
  unconfirmedWriteNotice?: string;
} {
  const data = event as {
    desktopVerification?: unknown;
    outcome?: unknown;
    rawDetail?: unknown;
    sensitiveStepReport?: unknown;
    verdict?: unknown;
    unconfirmedWriteOutcome?: unknown;
    error?: unknown;
  } | undefined;
  const raw = data?.outcome as { status?: unknown; reason?: unknown } | undefined;
  const status = raw?.status;
  const outcome: TaskOutcome | undefined = status === 'done' || status === 'partial' || status === 'failed'
    ? { status, ...(typeof raw?.reason === 'string' && raw.reason ? { reason: raw.reason } : {}) }
    : undefined;
  const rawDetail = typeof data?.rawDetail === 'string' && data.rawDetail.trim() ? data.rawDetail : undefined;
  const verdict = sessionTaskDeliveryFailureCode(data?.verdict);
  const sensitiveStepReport = typeof data?.sensitiveStepReport === 'string' ? data.sensitiveStepReport : undefined;
  const unconfirmedWriteOutcome = parseUnconfirmedWriteOutcome(data?.unconfirmedWriteOutcome);
  return { ...(data?.desktopVerification === 'unverified' ? { desktopVerification: 'unverified' } : {}),
    ...(outcome ? { outcome } : {}), ...(rawDetail ? { rawDetail } : {}), ...(verdict ? { verdict } : {}),
    ...(sensitiveStepReport ? { sensitiveStepReport } : {}),
    ...(unconfirmedWriteOutcome ? { unconfirmedWriteOutcome } : {}),
    // Settlement can replace detail with an independent delete-incomplete verdict.
    ...(unconfirmedWriteOutcome && typeof data?.error === 'string' ? { unconfirmedWriteNotice: data.error } : {}) };
}

/** 折叠那一句 + 原始详情。折叠面（summary / failure.message）只用 detail；给模型的结果文本与成员页展开详情带上 rawDetail。 */
function withRawDetail(task: { rawDetail?: string }, detail: string | undefined): string | undefined {
  return task.rawDetail ? `${detail ?? ''}\n\n${task.rawDetail}`.trim() : detail;
}

export function composeModelResultText(
  task: { id: string; sessionId: string; rawDetail?: string; sensitiveStepReport?: string },
  detail: string | undefined,
) {
  const report = task.sensitiveStepReport;
  const reportedDetail = report && report !== detail ? [report, detail].filter(Boolean).join('\n\n') : detail;
  return composeTaskResultForModel(task, withRawDetail(task, reportedDetail));
}

export function composeExpandedDetailText(task: { rawDetail?: string; detail?: string }) {
  return composeSessionCommandTaskDisplayText(withRawDetail(task, task.detail));
}

export interface SessionTaskEventData {
  taskId?: unknown;
  error?: unknown;
  conclusion?: unknown;
  detail?: unknown;
  artifacts?: unknown;
  requestedWrite?: { outcome: 'written_this_run'; files: { path: string }[] };
  cancellationReason?: unknown;
  serviceKey?: unknown;
}

/** A terminal event has arrived. Only its explanation is still pending.
 * A subsequent cancel cannot take ownership of this result. */
export class CompletionChecks {
  private readonly pending = new Set<string>();

  has(id: string): boolean { return this.pending.has(id); }

  check(task: SessionCommandTask, detail: string | undefined, eligible: boolean): Promise<boolean> | undefined {
    if (!eligible || !detail || task.status !== 'running' || task.verdict || task.outcome
      || task.browserFormReceipt || task.screenshotReport || !turnJudgeReady()) return;
    const revision = task.userInputCount;
    this.pending.add(task.id);
    return readTurnSignals('worker', detail, RESULT_QUESTIONS)
      .then(({ unfinished }) => unfinished === true && task.userInputCount === revision && task.status === 'running')
      .finally(() => this.pending.delete(task.id));
  }
}
