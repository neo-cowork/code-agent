import { BACKGROUND_TASK_DELETE_INCOMPLETE, formatSessionTaskDeliveryFailure, pickSafeOutcomeReason } from '@shared/constants';
import type { AgentTreeNode } from '@shared/contract/agentTree';
import { getDeleteIncompleteText } from '@shared/i18n/deleteIncomplete';
import type { Task } from '@shared/contract/backgroundTask';
import { AgentFailureCode, inferAgentFailureCode, isAgentFailureCode } from '@shared/contract/agentFailure';
import { getSystemPromptHint, withAutomationPromptTimeoutHint } from '@shared/i18n/sessionTaskSlot';
import { languages, type Translations } from '../i18n';
import { agentFailureHostPhrases } from '../i18n/agentFailureHostPhrases';
import { stripPairedEmphasis } from './stripPairedEmphasis';
import { containsCjk } from '@shared/containsCjk';

/** The translation table requires a copy entry for every AgentFailureCode. */
export function agentFailureCopy(code: AgentFailureCode | undefined, t: Translations, hostReason?: string): string | null {
  const copy = {
    ...t.toolStepHumanize.failureCodes,
    ...t.toolStepHumanize.agentFailureReasons,
  } satisfies Record<AgentFailureCode, string>;
  if (code) return copy[code] ?? null;
  // useI18n returns these builtin tables. Keep historical Chinese copy byte-for-byte.
  if (t === languages.zh) return hostReason || null;
  const reason = hostReason?.trim() ?? '';
  if (reason && !containsCjk(reason)) return hostReason || null;
  const inferred = Object.hasOwn(agentFailureHostPhrases, reason)
    ? agentFailureHostPhrases[reason]
    : inferAgentFailureCode({ error: reason });
  return copy[inferred];
}

const INTERNAL_AGENT_DETAIL = /^[ \t]*(?:Tool (?:results:|[\w-]+:)|(?:\w*Error|\w*Exception|HTTP)[: ]|Calling \S+\(|\[cwd:|Max iterations reached|Subagent failed|The sub-agent could not produce a result:|(?:Permission denied|Access denied|Operation not permitted)(?:[:.]|$)|(?:EACCES|EPERM|ENOENT|ECONNRESET|ETIMEDOUT)\b)/im;

function readableAgentDetail(text: string | undefined): string | undefined {
  const value = text?.trim();
  return value && !isAgentFailureCode(value.toLowerCase()) && !INTERNAL_AGENT_DETAIL.test(value) ? text : undefined;
}

/** A rehydrated context can end with tool output, so only its explicit failure fact is safe to use. */
export function agentFailureReason(node: AgentTreeNode, t: Translations): string {
  const liveProgress = node.sources.includes('backgroundRegistry') && !node.sources.includes('subagentContext')
    ? node.progress : undefined;
  const plainReason = readableAgentDetail(node.failureReason || liveProgress);
  const code = node.failureCode
    ?? (!plainReason ? AgentFailureCode.Unknown : undefined);
  return agentFailureCopy(code, t, plainReason) ?? t.toolStepHumanize.agentFailureReasons.unknown;
}

export function agentOutputAfterFailure(node: AgentTreeNode, t: Translations, ledgerOutput?: string): string {
  const reason = agentFailureReason(node, t);
  const progress = node.progress?.trim() === node.task?.trim() ? undefined : node.progress;
  const failureDetails = [node.failureReason?.trim(), reason.trim()];
  const output = [ledgerOutput, progress].map(readableAgentDetail)
    .find((text) => text && !failureDetails.includes(text.trim()));
  return output ? `${reason}\n\n${output}` : reason;
}

/** 助手自报 failed / partial（结构化字段，不看文字）。 */
export function notDoneOutcome(task: Pick<Task, 'failure'>): 'failed' | 'partial' | undefined {
  const status = task.failure?.outcome?.status;
  return status === 'failed' || status === 'partial' ? status : undefined;
}

/** Session-work recovery has its own stable reason, distinct from parent-gone. */
export function backgroundTaskFailureCopy(task: Task, t: Translations): string | null {
  if (task.failure?.reason === BACKGROUND_TASK_DELETE_INCOMPLETE) {
    return getDeleteIncompleteText(t === languages.en ? 'en' : 'zh', task.deletePrivacyFolder).reason;
  }
  if (task.failure?.reason === 'session_command_task_interrupted_by_restart') return t.backgroundPanel.interrupted;
  // 宿主已有更具体的判决（等不到批准 / 工具连续出错）时，折叠句由它决定，排在助手自报的通用句前面：
  // 通用句让用户「补上缺少的内容」，可这时用户要做的是去批准。
  const locale = t === languages.en ? 'en' : 'zh';
  const hostMessage = task.failure?.message;
  const hasAutomationHint = task.metadata?.automationPromptLikely === true
    || Boolean(hostMessage?.startsWith(getSystemPromptHint('zh')) || hostMessage?.startsWith(getSystemPromptHint('en')));
  // 同一判决可能有几种说法（如发信被拦：连接器开关 / 定时任务 / 其他规则）：按宿主写下的那句取同一说法。
  const hostVerdict = task.failure?.verdict
    ? formatSessionTaskDeliveryFailure(task.failure.verdict, locale, hostMessage)
    : undefined;
  if (hostVerdict) return withAutomationPromptTimeoutHint(hostVerdict, locale, hasAutomationHint);
  if (task.failure?.reason === AgentFailureCode.StepCapReached) return agentFailureCopy(AgentFailureCode.StepCapReached, t);
  const outcome = notDoneOutcome(task);
  if (outcome) {
    const reason = pickSafeOutcomeReason(task.failure?.outcome?.reason, locale);
    const base = reason
      ? t.backgroundPanel.helperNotDoneWithReason[outcome].replace('{reason}', reason)
      : t.backgroundPanel.helperNotDone[outcome];
    return withAutomationPromptTimeoutHint(base, locale, hasAutomationHint);
  }
  const shellCopy = shellBackgroundTaskFailureCopy(task, t.backgroundPanel);
  if (shellCopy || isShellBackgroundTask(task)) return shellCopy;
  const reason = task.failure?.message || (task.summary && stripPairedEmphasis(task.summary));
  return agentFailureCopy(isAgentFailureCode(task.failure?.reason) ? task.failure.reason : undefined, t, reason);
}

export function deleteIncompleteFileNames(paths?: readonly string[]): string | undefined {
  return paths?.length ? paths.map((path) => path.split(/[\\/]/).at(-1)).join(', ') : undefined;
}

/**
 * What a delete retry asks for: a file inside the session folder by its path from that folder
 * (`reports/cache.json`), so a same-named file elsewhere in the folder is never pulled in; any other
 * file by its name, as before.
 */
export function deleteIncompleteRetryTargets(paths?: readonly string[], folder?: string | null): string | undefined {
  if (!paths?.length) return undefined;
  // macOS reports some folders through /private (`/var` → `/private/var`); either spelling is the same folder.
  const comparable = (value: string) => value.replace(/^\/private(?=\/)/, '').replace(/[\\/]+$/, '');
  const root = folder ? comparable(folder) : '';
  return paths.map((path) => {
    const target = comparable(path);
    return root && target.startsWith(`${root}/`) ? target.slice(root.length + 1) : path.split(/[\\/]/).at(-1);
  }).join(', ');
}

export function isShellBackgroundTask(task: Pick<Task, 'source'>): boolean {
  return task.source === 'shell' || task.source === 'pty';
}

export function shellBackgroundTaskFailureCopy(
  task: Task,
  copy: Pick<Translations['backgroundPanel'], 'shellCommandFailed'>,
): string | null {
  if (task.failure?.reason === 'shell_command_failed' || (isShellBackgroundTask(task) && (task.status === 'failed' || task.failure))) {
    return copy.shellCommandFailed;
  }
  return null;
}
