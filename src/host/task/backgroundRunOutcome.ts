// ============================================================================
// 后台助手的结构化结局（N-FIX-DELEGATE-FAIL-CARD-RAW-DETAILS-AND-DONE-STATUS）
// 助手最终回复的第一行是一条 JSON 标记：status = done | partial | failed，可带一句 reason。
// host 在读最终回复的地方解析并剥掉它：标记绝不进用户可见文字，也不进给父模型的任务结果。
// 没有标记 = 不下结论，沿用原判决；绝不因为「没写标记」默认成完成，也不从措辞里猜。
// ============================================================================

import type { Message } from '../../shared/contract';
import type { TaskOutcome } from '../../shared/contract/backgroundTask';
import {
  formatSessionTaskDeliveryFailure,
  formatSessionTaskOutcomeNotDone,
  formatSessionTaskUserDenied,
  sessionTaskDeliveryFailureCode,
  type SessionTaskDeliveryFailure,
  type SessionTaskResultStatusWordLocale,
} from '../../shared/constants/sessionCommandCenter';
import { CUA_HAND_BACK_REMAINING_WORK, formatCuaSensitiveStepReport } from '../../shared/constants/cuaSensitiveStep';
import { parseCuaToolName } from '../permissions/cuaAppTarget';
import { describeFailedCommand, getTaskDeliveryFailure } from './taskDeliveryVerdict';

const OUTCOME_MARKER = '__NEO_TASK_OUTCOME__';
const OUTCOME_REASON_MAX_CHARS = 300;

export function auxiliaryRunSystemContext(locale: SessionTaskResultStatusWordLocale): string {
  return [
    '你已经在一个独立的后台任务里，必须亲自执行这件任务。',
    '禁止调用、搜索或建议 Task、TaskManager、spawn_agent、AgentSpawn、delegate_task、steer_task、cancel_task、task_status 等任务拆分或指挥台工具；上层已经完成任务拆分。',
    'AskUserQuestion 是已经加载的核心工具。用户要求它时，第一步直接调用；不得先用 ToolSearch 查它或任何任务拆分工具，也不要把工具名或 JSON 当文字输出。',
    `收尾要求：你最后一条回复的第一行必须是结局标记 ${OUTCOME_MARKER}{"status":"done|partial|failed","reason":"一句大白话原因"}，下一行起才是写给用户的说明。`,
    'status：done = 交代的事全部做成；partial = 只做成一部分；failed = 没做成（文件不存在、命令失败、缺权限等）。reason 不含命令、路径、错误码。写完回复不等于任务完成，没做成就如实写 failed。',
    '交回给用户的步骤：用户已亲手完成的步骤算已完成。你没有派发该动作，汇报时必须把它明确归给用户，不得重做或建议重做。若另有未完成工作，在结局 JSON 中加 "remainingWork":true，只说明该项工作。',
    locale === 'en'
      ? 'Write the reason and the note to the user in English.'
      : '结局标记里的 reason 和写给用户的说明都用中文。',
  ].join('\n');
}

const OUTCOME_STATUSES = new Set(['done', 'partial', 'failed']);

/** 剥掉含标记的行；能读出结局时一并返回。标记只认第一行，别处出现的标记行只剥不认。 */
function extractTaskOutcome(text: string | undefined): { text: string; outcome?: TaskOutcome; remainingWork?: true } {
  const source = text?.trim() ?? '';
  if (!source.includes(OUTCOME_MARKER)) return { text: source };
  const lines = source.split('\n');
  let outcome: TaskOutcome | undefined;
  let remainingWork: true | undefined;
  const first = lines[0]?.trim() ?? '';
  if (first.startsWith(OUTCOME_MARKER)) {
    try {
      const parsed = JSON.parse(first.slice(OUTCOME_MARKER.length)) as { status?: unknown; reason?: unknown; remainingWork?: unknown };
      if (typeof parsed.status === 'string' && OUTCOME_STATUSES.has(parsed.status)) {
        const reason = typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, OUTCOME_REASON_MAX_CHARS) : '';
        outcome = { status: parsed.status as TaskOutcome['status'], ...(reason ? { reason } : {}) };
        if (parsed.remainingWork === true) remainingWork = true;
      }
    } catch {
      // 标记坏了：仍然剥掉，不当作任何结局。
    }
  }
  const kept = lines.filter((line) => !line.includes(OUTCOME_MARKER)).join('\n').trim();
  return { text: kept, ...(outcome ? { outcome } : {}), ...(remainingWork ? { remainingWork } : {}) };
}

function resolveSensitiveStepReport(messages: readonly Message[], locale: SessionTaskResultStatusWordLocale) {
  const seen = new Set<string>();
  const lines: string[] = [];
  let onlyCompletedHandbacks = true;
  let hasIndependentWork = false;
  for (const message of messages) {
    if (message.toolCalls?.some((call) => call.name !== 'ToolSearch' && !parseCuaToolName(call.name))) {
      hasIndependentWork = true;
    }
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      if (!result.success) hasIndependentWork = true;
      const { code, outcome, executionStarted, sensitiveStepKind } = result.metadata ?? {};
      if (!result.success || code !== 'SENSITIVE_STEP_HANDBACK' || executionStarted !== false
        || (outcome !== 'done_by_user' && outcome !== 'skipped') || seen.has(result.toolCallId)) continue;
      seen.add(result.toolCallId);
      onlyCompletedHandbacks &&= outcome === 'done_by_user';
      lines.push(formatCuaSensitiveStepReport(locale, sensitiveStepKind, outcome));
    }
  }
  return lines.length ? { report: lines.join('\n\n'), canSettleAsCompleted: onlyCompletedHandbacks && !hasIndependentWork } : undefined;
}

type BackgroundRunTerminal = (
  | { type: 'task_cancelled'; data: { detail: string; conclusion?: string } }
  | { type: 'task_error'; data: { error: string; rawDetail?: string; outcome?: TaskOutcome; verdict?: SessionTaskDeliveryFailure } }
  | { type: 'task_completed'; data: { conclusion?: string; outcome?: TaskOutcome } }
) & { data: { sensitiveStepReport?: string } };

/**
 * 后台助手跑完后的终态事件。error / conclusion 是折叠面的那一句；命令行、报错原文、助手自己的说明
 * 放 rawDetail，只在展开详情里出现。宿主已有更具体的判决（等不到批准 / 工具连续出错）时，那句是折叠句，
 * 判决码随 verdict 一起下发：各界面据它取同一句，不被助手自报的通用句盖掉。
 */
export function resolveBackgroundRunTerminal(input: {
  messages: readonly Message[];
  finalText: string | undefined;
  artifactCount: number;
  workingDirectory: string | undefined;
  locale: SessionTaskResultStatusWordLocale;
}): BackgroundRunTerminal {
  const { messages, locale } = input;
  const parsed = extractTaskOutcome(input.finalText);
  const deliveryFailure = getTaskDeliveryFailure(messages, input.artifactCount);
  const handback = resolveSensitiveStepReport(messages, locale);
  const sensitiveStepReport = handback?.report;
  const reportField = sensitiveStepReport ? { sensitiveStepReport } : {};
  // A hand-back receipt proves the user's part only. Keep host failures and
  // independently unfinished work ahead of any correction to the child verdict.
  const outcome: TaskOutcome | undefined = handback
    ? { status: parsed.remainingWork ? 'partial'
      : !deliveryFailure && handback.canSettleAsCompleted ? 'done'
        : parsed.outcome?.status ?? (deliveryFailure ? 'failed' : 'done') }
    : parsed.outcome;
  const text = sensitiveStepReport ?? parsed.text;
  if (deliveryFailure === 'user_denied') {
    // Only forward the worker's wrap-up when its structured marker agrees the task did not finish;
    // unmarked or self-reported "done" prose must not contradict the cancelled card (#3711).
    const declinedConclusion = !sensitiveStepReport && outcome && outcome.status !== 'done' && text ? text : undefined;
    return {
      type: 'task_cancelled',
      data: { ...reportField, detail: formatSessionTaskUserDenied(locale), ...(declinedConclusion ? { conclusion: declinedConclusion } : {}) },
    };
  }
  const reportedNotDone = outcome && outcome.status !== 'done' ? outcome.status : undefined;
  if (!deliveryFailure && !reportedNotDone) {
    return { type: 'task_completed', data: { ...reportField, conclusion: text || undefined, ...(outcome ? { outcome } : {}) } };
  }
  const verdict = sessionTaskDeliveryFailureCode(deliveryFailure);
  const verdictSentence = verdict ? formatSessionTaskDeliveryFailure(verdict, locale) : undefined;
  if (deliveryFailure === 'command_failed' || reportedNotDone) {
    const command = describeFailedCommand(messages, input.workingDirectory, locale, reportedNotDone !== undefined);
    const rawDetail = [command, outcome?.reason, sensitiveStepReport ? undefined : text].filter(Boolean).join('\n\n');
    return {
      type: 'task_error',
      data: {
        // 宿主有更具体的白话判决时沿用它；助手自报 done 的 reason 绝不放进「没做完」句。
        ...reportField,
        error: verdictSentence ?? (sensitiveStepReport
          ? CUA_HAND_BACK_REMAINING_WORK[locale]
          : formatSessionTaskOutcomeNotDone(locale, reportedNotDone ?? 'failed', reportedNotDone ? outcome?.reason : undefined)),
        ...(rawDetail ? { rawDetail } : {}),
        ...(outcome ? { outcome } : {}),
        ...(verdict ? { verdict } : {}),
      },
    };
  }
  return {
    type: 'task_error',
    data: { ...reportField, error: verdictSentence || (sensitiveStepReport ? CUA_HAND_BACK_REMAINING_WORK[locale] : text) || 'Task delivery failed.', ...(verdict ? { verdict } : {}) },
  };
}
