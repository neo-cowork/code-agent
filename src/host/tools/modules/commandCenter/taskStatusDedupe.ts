// ============================================================================
// task_status 按用户请求去重
//
// 派活后模型常在几秒内连查 2-3 次 task_status，全量回答每次都重画一张「进行中」
// 卡片。这里按会话记上次全量回答的签名与发起请求的 sourceMessageId：
//   - 签名 = 任务 id/短名/状态/是否在等审批/结果文本 + 子代理 id/状态/是否在等审批/详情；已用时（每查必变）
//     与 snapshot.generatedAt 不进签名，否则去重永远不命中。
//   - 同一用户请求内签名未变且仍有活跃项 → 回短提示（见 TASK_STATUS_UNCHANGED_HINT），
//     meta 仍由调用方原样带上，卡片文案与 foldSessionTaskStatus 折叠不受影响。
//   - 签名变化（含任务刚进终态）、换了用户消息、缺 sourceMessageId、或会话里已无活跃项 → 照旧
//     全量回答并覆盖记录。已结束的旧任务会一直留在列表里，不能因此让去重失效：
//     终态结果在它首次出现的全量回答里已交付，签名未变即无新信息。
// 记录只存几十字节级签名串；条目按 TASK_STATUS_DEDUPE_MAX_SESSIONS 封顶，
// 会话里已无可跟踪的任务/子代理时由调用方顺路清掉。
// ============================================================================

import { getHeldBackgroundShellCopy } from '../../../../shared/i18n/heldBackgroundShell';
import { resolveSessionTaskResultLocale } from '../../../services/commandCenter/sessionTaskResultLocale';
import { describeTimeLimit } from '../shell/timeLimitNote';
import type { AgentTreeNode } from '../../../../shared/contract/agentTree';
import type { SessionCommandTask } from '../../../services/commandCenter/sessionCommandCenter';
import {
  composeSessionCommandTaskResultText,
  TASK_STATUS_DEDUPE_MAX_SESSIONS,
  TASK_STATUS_HINT_TITLE_MAX_CHARS,
  TASK_STATUS_UNCHANGED_HINT,
} from '../../../../shared/constants/sessionCommandCenter';
import { sessionTaskStatusLabel } from '../../../../shared/i18n/sessionTaskStatus';
import { delegateTaskSchema } from './sessionCommandCenter.schema';

interface TaskStatusAnswerRecord {
  requestKey: string | undefined;
  signature: string;
}

const recordsBySession = new Map<string, TaskStatusAnswerRecord>();

/** 与指挥台服务侧 TERMINAL 同口径（killed 只出现在子代理节点上），保持内联避免新增散落常量。 */
function isTerminalStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'killed';
}

/** 指挥台从不移除已结束任务；只有仍有活跃项时「完成会自动通知」的提示才成立。 */
function hasActiveState(tasks: SessionCommandTask[], subagents: AgentTreeNode[]): boolean {
  return tasks.some((task) => !isTerminalStatus(task.status))
    || subagents.some((node) => !isTerminalStatus(node.status));
}

function signatureOf(tasks: SessionCommandTask[], subagents: AgentTreeNode[], awaitingApproval: ReadonlySet<string>): string {
  return JSON.stringify({
    tasks: tasks.map((task) => ({
      id: task.id,
      shortName: task.shortName,
      status: task.status,
      commandLimitMs: task.commandLimitMs,
      earlierStop: task.earlierStop,
      awaitingApproval: awaitingApproval.has(task.id),
      // 与全量输出行同口径：resultText 优先，缺省回落 240 字 summary
      resultText: task.resultText ?? task.summary ?? '',
    })),
    subagents: subagents.map((node) => ({
      id: node.id,
      status: node.status,
      awaitingApproval: awaitingApproval.has(node.id),
      detail: composeSessionCommandTaskResultText(node.progress) ?? '',
    })),
  });
}

export function commandTimeoutRow(task: SessionCommandTask, locale = resolveSessionTaskResultLocale(), awaiting = false): string | undefined {
  if (!task.commandLimitMs) return;
  const timeout = describeTimeLimit(task.commandLimitMs, locale);
  const state = awaiting ? 'awaiting_approval' : isTerminalStatus(task.status) ? task.status : undefined;
  return state ? sessionTaskStatusLabel(state, locale) + ' · ' + timeout : timeout;
}

/** What the task says under that row. A result that opens with the same limit does not repeat it. */
export function resultAfterTimeout(task: SessionCommandTask, resultText: string | undefined): string | undefined {
  const limit = task.commandLimitMs && describeTimeLimit(task.commandLimitMs, resolveSessionTaskResultLocale());
  return limit && resultText?.startsWith(limit) ? resultText.slice(limit.length).trim() : resultText;
}

/** Why an open task is not the run the user saw stop. */
export function earlierStopNote(task: SessionCommandTask, locale = resolveSessionTaskResultLocale()): string | undefined {
  const stop = task.earlierStop;
  return stop && getHeldBackgroundShellCopy(locale).stoppedEarlier(stop.limitMs / 60_000, stop.again);
}

/** For meta.modelGuidance only. The CLI prints output as is, so the row states facts and the instruction stays here. */
export function commandTimeoutGuidance(tasks: SessionCommandTask[], rerunRequested = false): string | undefined {
  const locale = resolveSessionTaskResultLocale();
  const copy = getHeldBackgroundShellCopy(locale);
  const wentOn = tasks.findLast((task) => task.earlierStop)?.earlierStop;
  const parts = [
    // Its helper already runs the command again, so nothing is left to call for.
    rerunRequested && !wentOn?.again && copy.rerunRequested(delegateTaskSchema.name),
    tasks.some((task) => task.commandLimitMs) && copy.timeoutGuidance(delegateTaskSchema.name),
    wentOn && copy.stoppedEarlierGuidance(wentOn.again),
  ].flatMap((part) => part ? [part.trim()] : []);
  return parts.length ? parts.join(locale === 'zh' ? '' : ' ') : undefined;
}

/** 同一用户请求、签名未变且仍有活跃项时才允许用短提示替代全量回答。 */
export function shouldReturnTaskStatusUnchangedHint(
  sessionId: string,
  requestKey: string | undefined,
  tasks: SessionCommandTask[],
  subagents: AgentTreeNode[],
  awaitingApproval: ReadonlySet<string>,
): boolean {
  if (!requestKey) return false;
  const record = recordsBySession.get(sessionId);
  if (record?.requestKey !== requestKey) return false;
  if (!hasActiveState(tasks, subagents)) return false;
  return record.signature === signatureOf(tasks, subagents, awaitingApproval);
}

/**
 * 短提示：固定句 + 与全量同口径的标识符行（活跃任务序号供 cancel/steer 用、
 * 子代理（Agent ID: …）后缀供 collect 用）；不重复结果文本与已用时。
 */
export function taskStatusUnchangedHint(
  tasks: SessionCommandTask[],
  subagents: AgentTreeNode[],
  awaitingApproval: ReadonlySet<string>,
): string {
  const activeIds = tasks.filter((task) => !isTerminalStatus(task.status)).map((task) => task.id);
  // 行名与 backgroundSubagentTaskRows 全量行同源：displayName → 角色（background/agent 除外）→ 任务标题
  const subagentRows = subagents.map((node) => {
    const rawName = node.displayName || (node.role !== 'background' && node.role !== 'agent' ? node.role : undefined)
      || node.task || '后台任务';
    // 截断口径与 backgroundSubagentTaskRows.shortTitle 一致（超宽加省略号），提示行与全量行不出现两个名字
    const nameChars = Array.from(rawName);
    const name = nameChars.length <= TASK_STATUS_HINT_TITLE_MAX_CHARS
      ? rawName
      : `${nameChars.slice(0, TASK_STATUS_HINT_TITLE_MAX_CHARS - 1).join('')}…`;
    return `- ${name} ：${sessionTaskStatusLabel(awaitingApproval.has(node.id) ? 'awaiting_approval' : node.status)}（Agent ID: ${node.id}）`;
  });
  const taskRows = tasks.map((task) => {
    const activeIndex = activeIds.indexOf(task.id);
    const label = activeIndex >= 0 ? `${activeIndex + 1}.` : '-';
    const timeout = commandTimeoutRow(task, undefined, awaitingApproval.has(task.id));
    if (timeout) return `${label} ${task.shortName} — ${timeout}`;
    const earlier = earlierStopNote(task);
    return `${label} ${task.shortName}：${sessionTaskStatusLabel(awaitingApproval.has(task.id) ? 'awaiting_approval' : task.status)}${earlier ? ` · ${earlier}` : ''}`;
  });
  const rows = [...taskRows, ...subagentRows];
  if (tasks.some((task) => task.commandLimitMs)) {
    return [getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).unchanged, ...rows].join('\n');
  }
  return rows.length > 0 ? `${TASK_STATUS_UNCHANGED_HINT}\n${rows.join('\n')}` : TASK_STATUS_UNCHANGED_HINT;
}

export function recordTaskStatusAnswer(
  sessionId: string,
  requestKey: string | undefined,
  tasks: SessionCommandTask[],
  subagents: AgentTreeNode[],
  awaitingApproval: ReadonlySet<string>,
): void {
  while (recordsBySession.size >= TASK_STATUS_DEDUPE_MAX_SESSIONS) {
    const oldest = recordsBySession.keys().next().value;
    if (oldest === undefined) break;
    recordsBySession.delete(oldest);
  }
  recordsBySession.set(sessionId, { requestKey, signature: signatureOf(tasks, subagents, awaitingApproval) });
}

/** 会话里已无可跟踪的任务/子代理时清掉旧记录（「finished 会话不占位」的落地钩子）。 */
export function dropTaskStatusRecordIfIdle(
  sessionId: string,
  tasks: SessionCommandTask[],
  subagents: AgentTreeNode[],
): void {
  if (tasks.length === 0 && subagents.length === 0) recordsBySession.delete(sessionId);
}
