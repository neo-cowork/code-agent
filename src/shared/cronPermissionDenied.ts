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

const CLOUD_RUN_SENTENCE = {
  zh: '有操作没有获批准（{reason}），云端没有执行这一步。',
  en: 'An action was not approved ({reason}), so it did not run in the cloud.',
} as const;

const PARTIAL_RUN_SENTENCE = {
  zh: '已生成部分报告；有步骤未获批准（{reason}），可在详情中批准后补跑。',
  en: 'Partial report ready; a step was not approved ({reason}) and can be re-run after you approve it.',
} as const;

/**
 * 运行记录行与完成通知共用的一句话：每种被拒原因一句，不引用被拒步骤原文
 * （步骤摘要常是整条 shell 命令或路径，只在运行详情里给出）。
 */
export function cronPermissionDeniedRunSentence(
  marker: CronPermissionDeniedMarker,
  language: 'zh' | 'en',
  runsOn?: 'local' | 'cloud',
): string {
  const reasons = [...new Set(marker.steps.map((step) => step.reason))];
  if (runsOn === 'cloud') {
    if (reasons.length === 0) return '';
    const joined = reasons.map((reason) => cronPermissionDeniedReasonText(reason, language)).join(REASON_JOINER[language]);
    return CLOUD_RUN_SENTENCE[language].replace('{reason}', joined);
  }
  if (marker.partialReport) {
    if (reasons.length === 0) return '';
    const joined = reasons.map((reason) => cronPermissionDeniedReasonText(reason, language)).join(REASON_JOINER[language]);
    return PARTIAL_RUN_SENTENCE[language].replace('{reason}', joined);
  }
  return reasons
    .map((reason) => RUN_SENTENCE[language].replace('{reason}', cronPermissionDeniedReasonText(reason, language)))
    .join(' ');
}

const TIMESTAMP_COMMAND_PATTERN =
  /`date(?:\s+[^`\r\n]+)?`|\bdate\s+(?:-[a-zA-Z0-9]+|--[a-zA-Z0-9-]+|\+[^\s，。；;,.!！?？]+)(?:\s+(?:-[a-zA-Z0-9]+|--[a-zA-Z0-9-]+|\+[^\s，。；;,.!！?？]+))*/i;

const RAW_SHELL_COMMAND_PATTERN =
  /`(?:date|bash|sh|zsh|ls|cat|curl|wget|git|python3?|node|npm|rg|grep|find|rm|mv|cp|mkdir|chmod|chown|sed|awk|echo|uname|env|pwd|touch|exec)(?:\s+[^`\r\n]*)?`|\b(?:date|bash|sh|zsh|ls|cat|curl|wget|git|python3?|node|npm|rg|grep|find|rm|mv|cp|mkdir|chmod|chown|sed|awk|echo|uname|env|pwd|touch|exec)\s+(?:-[a-zA-Z0-9]+|--[a-zA-Z0-9-]+|\+[^\s，。；;,.!！?？]+|\/[^\s，。；;,.!！?？]+)/i;

const WIRE_DENIAL_STATE_PATTERN =
  /\b(?:user[-_]denied|approval[-_](?:denied|rejected|timeout|expired)|permission[-_]?denied|allow[-_]once|completionStatus|CLOUD_CRON_APPROVAL_EXPIRED)\b|`exec`/i;

const TRAILING_DENIAL_STUB_PATTERN =
  /^(?:(?:该|此|上述)?(?:命令|指令|步骤|操作)?(?:已?被拒绝|未获批准|未能?运行|未能?执行|已跳过|被跳过|没有运行|没有执行)|(?:and\s+)?(?:the\s+)?(?:command|step|action)?\s*(?:was\s+)?(?:not\s+run|did\s+not\s+run|was\s+skipped|skipped|not\s+executed))$/i;

function hasRawCommandOrWireState(text: string): boolean {
  return TIMESTAMP_COMMAND_PATTERN.test(text)
    || RAW_SHELL_COMMAND_PATTERN.test(text)
    || WIRE_DENIAL_STATE_PATTERN.test(text);
}

function isTrailingDenialStub(text: string): boolean {
  const normalized = text.trim().replace(/[。.!！?？；;，,]+$/g, '').trim();
  return normalized.length === 0 || TRAILING_DENIAL_STUB_PATTERN.test(normalized);
}

function deniedCloudStepSentence(
  kind: 'timestamp' | 'action',
  marker: CronPermissionDeniedMarker,
  language: 'zh' | 'en',
): string {
  const allUser = isUserOnlyCronDenial(marker);
  const allTimeout = marker.steps.every((step) => step.reason === 'timeout');
  if (kind === 'timestamp') {
    if (language === 'zh') {
      if (allUser) return '标注当前时间的步骤已被拒绝，因此未执行。';
      if (allTimeout) return '标注当前时间的步骤因等待批准超时，因此未执行。';
      return '标注当前时间的步骤未获批准，因此未执行。';
    }
    if (allUser) return 'The timestamp step was declined and did not run.';
    if (allTimeout) return 'The timestamp step timed out waiting for approval and did not run.';
    return 'The timestamp step was not approved and did not run.';
  }
  if (language === 'zh') {
    if (allUser) return '需要批准的操作已被拒绝，因此未执行。';
    if (allTimeout) return '需要批准的操作因等待批准超时，因此未执行。';
    return '需要批准的操作未获批准，因此未执行。';
  }
  if (allUser) return 'The requested action was declined and did not run.';
  if (allTimeout) return 'The requested action timed out waiting for approval and did not run.';
  return 'The requested action was not approved and did not run.';
}

function stripDirtySubClauses(clause: string): string {
  const parts = clause.split(/(?<=[，,])\s*/);
  if (parts.length <= 1) return '';
  const kept: string[] = [];
  let sawDirty = false;
  for (const part of parts) {
    if (hasRawCommandOrWireState(part)) {
      sawDirty = true;
      continue;
    }
    if (sawDirty && isTrailingDenialStub(part)) continue;
    const trimmed = part.trim();
    if (trimmed) kept.push(trimmed);
  }
  return kept.join(' ').replace(/[，,\s]+$/g, '').trim();
}

function cleanDirtyLine(line: string): string {
  const clauses = line.split(/(?<=[；;。！？!?])\s*|(?<=\.)\s+/);
  const kept: string[] = [];
  let sawDirty = false;
  for (const clause of clauses) {
    if (hasRawCommandOrWireState(clause)) {
      sawDirty = true;
      const salvaged = stripDirtySubClauses(clause);
      if (salvaged) kept.push(salvaged);
      continue;
    }
    if (sawDirty && isTrailingDenialStub(clause)) continue;
    const trimmed = clause.trim();
    if (trimmed) kept.push(trimmed);
  }
  return kept.join(' ').replace(/[；;，,\s]+$/g, '').trim();
}

/**
 * Display-only cleanup for cloud runs that already carry a structured
 * `permissionDenied` marker: preserves substantive summary text while
 * replacing raw shell commands or wire states with natural language in the
 * selected UI language. Never called without a structured marker.
 */
export function formatCloudPermissionDeniedSummary(
  summary: string,
  marker: CronPermissionDeniedMarker,
  language: 'zh' | 'en',
): string {
  if (!summary.trim() || !hasRawCommandOrWireState(summary)) return summary;
  const kind = TIMESTAMP_COMMAND_PATTERN.test(summary) ? 'timestamp' : 'action';
  const replacement = deniedCloudStepSentence(kind, marker, language);
  const rawLines = summary.split(/\r?\n/);
  const keptLines: string[] = [];
  for (const line of rawLines) {
    if (!hasRawCommandOrWireState(line)) {
      if (line.trim()) keptLines.push(line.trim());
      continue;
    }
    const cleaned = cleanDirtyLine(line);
    if (cleaned) keptLines.push(cleaned);
  }
  if (keptLines.length === 0) return replacement;
  if (rawLines.length > 1) return [...keptLines, replacement].join('\n');
  const head = keptLines[0];
  if (language === 'zh') {
    return /[。！？]$/.test(head) ? `${head}${replacement}` : `${head}；${replacement}`;
  }
  return /[.!?]$/.test(head) ? `${head} ${replacement}` : `${head}. ${replacement}`;
}
