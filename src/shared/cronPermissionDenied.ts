// ============================================================================
// Cron Permission-Denied Marker — 「有命令没获批准且无产出」标记的形状守卫
// ----------------------------------------------------------------------------
// N-CRON-RUN-COMPLETED-BUT-DENIED：标记由 host 从工具结果推导（host/cron/
// cronPermissionDenied.ts），挂在执行结果与待过目记录上。消费端（通知门、
// 运行列表/详情、收件箱）读的都是 unknown / DB JSON 回读值，必须过形状守卫——
// 坏形状按「没有标记」处理（回落绿色成功态），不让旧数据或脏数据炸渲染。
// ============================================================================

import type {
  CronPermissionDeniedMarker,
  CronPermissionDeniedReason,
} from './contract/sessionAutomation';

const REASONS: readonly CronPermissionDeniedReason[] = ['user', 'timeout', 'cancelled', 'other'];

export function isCronPermissionDeniedMarker(value: unknown): value is CronPermissionDeniedMarker {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.count !== 'number' || !Number.isFinite(record.count) || record.count < 1) return false;
  if (record.partialReport !== undefined && typeof record.partialReport !== 'boolean') return false;
  if (!Array.isArray(record.steps) || record.steps.length === 0) return false;
  return record.steps.every((step) => {
    if (typeof step !== 'object' || step === null || Array.isArray(step)) return false;
    const stepRecord = step as Record<string, unknown>;
    return typeof stepRecord.tool === 'string'
      && typeof stepRecord.summary === 'string'
      && (REASONS as readonly string[]).includes(stepRecord.reason as string);
  });
}

/** 每一步都是用户亲手拒绝：host 据此把紧急档封顶为 fyi，renderer 据此以落库档为准。 */
export function isUserOnlyCronDenial(value: unknown): value is CronPermissionDeniedMarker {
  return isCronPermissionDeniedMarker(value) && value.steps.every((step) => step.reason === 'user');
}

// ----------------------------------------------------------------------------
// 被拒原因的大白话（zh/en 各四条，单一真源 · Rework r2）：host 完成通知
// （cron/cronFailurePolicy）与 renderer 详情句（i18n/cronCenter 的
// permissionDeniedReason* 四键）用同一组词——host 读不了 renderer i18n，故放
// shared。改措辞只改这里，两侧同步变。
// ----------------------------------------------------------------------------
const REASON_TEXT: Record<CronPermissionDeniedReason, { zh: string; en: string }> = {
  user: { zh: '你当时拒绝了它', en: 'you declined it' },
  timeout: { zh: '等批准超时，没有人处理', en: 'nobody approved it in time' },
  cancelled: { zh: '运行被取消或重启，批准被作废', en: 'the run was cancelled or restarted, voiding the approval' },
  other: { zh: '审批链路出问题，按安全默认拒绝了', en: 'the approval chain failed and it was denied for safety' },
};

const REASON_JOINER = { zh: '、', en: ', ' } as const;

export function cronPermissionDeniedReasonText(
  reason: CronPermissionDeniedReason,
  language: 'zh' | 'en',
): string {
  return REASON_TEXT[reason][language];
}

const RUN_SENTENCE = {
  zh: '有操作没有获批准（{reason}），这次运行没有产出。',
  en: 'An action was not approved ({reason}); this run produced nothing.',
} as const;

const PARTIAL_RUN_SENTENCE = {
  zh: '已生成部分报告；有步骤未获批准（{reason}），可在详情中批准并接着做。',
  en: 'Partial report ready; a step was not approved ({reason}). Approve it in the details to continue.',
} as const;

/** The user said "No thanks": nothing left to offer. */
const PARTIAL_RUN_DECLINED_SENTENCE = {
  zh: '已生成部分报告；有步骤未获批准（{reason}）。',
  en: 'Partial report ready; a step was not approved ({reason}).',
} as const;

/** The step was approved after the timeout, so "not approved" is no longer true. */
const LATE_APPROVED_SENTENCE = {
  continuing: { zh: '你已批准，正在接着做。', en: 'You approved the step; the task is continuing.' },
  unfinished: { zh: '你批准后接着做了，但没有做完。', en: 'The task continued after you approved the step, but did not finish.' },
} as const;

/** For a run without a refusal marker: its own report still asks for the approval that was just given. */
export function cronRunContinuingSentence(language: 'zh' | 'en'): string {
  return LATE_APPROVED_SENTENCE.continuing[language];
}

/**
 * 运行记录行与完成通知共用的一句话：每种被拒原因一句，不引用被拒步骤原文
 * （步骤摘要常是整条 shell 命令或路径，只在运行详情里给出）。
 */
export function cronPermissionDeniedRunSentence(
  marker: CronPermissionDeniedMarker,
  language: 'zh' | 'en',
  lateApprovals: 'open' | 'declined' | keyof typeof LATE_APPROVED_SENTENCE = 'open',
): string {
  if (lateApprovals === 'continuing' || lateApprovals === 'unfinished') return LATE_APPROVED_SENTENCE[lateApprovals][language];
  const reasons = [...new Set(marker.steps.map((step) => step.reason))];
  if (marker.partialReport) {
    if (reasons.length === 0) return '';
    const joined = reasons.map((reason) => cronPermissionDeniedReasonText(reason, language)).join(REASON_JOINER[language]);
    return (lateApprovals === 'declined' ? PARTIAL_RUN_DECLINED_SENTENCE : PARTIAL_RUN_SENTENCE)[language].replace('{reason}', joined);
  }
  return reasons
    .map((reason) => RUN_SENTENCE[language].replace('{reason}', cronPermissionDeniedReasonText(reason, language)))
    .join(' ');
}
