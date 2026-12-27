// ============================================================================
// Tool Status Labels - Per-tool dynamic status text
// Inspired by QoderWork's granular tool status system
// 词表整表在 i18n（t.toolStatus.tools），本文件只做查表与 enrich。
// ============================================================================

import type { ToolStatus } from './styles';
import type { ToolCall } from '@shared/contract';
import type { Translations } from '../../../../../i18n';
import { humanizeToolFailureReason, resolveParkedApprovalClosureCopy, resolveToolTerminalOutcomeKey } from '../../../../../utils/toolExecutionPresentation';
import { resolveStreamInterruptionOutcomeKey } from '../../../../../i18n/outcomeWords';
import type { StreamInterruptionReason } from '@shared/contract';
import { interpolatePlural } from '../../../../../i18n/interpolate';
import { legacySearchCount } from './summarizers/searchResultLines';

type StatusLabels = Pick<Translations['toolStatus']['default'], 'preparing' | 'running'>;

/**
 * Get the dynamic status label for a tool call.
 * Uses two-phase pending: _streaming → preparing, !_streaming → running.
 *
 * 成功且没有可报的结果数据时返回 null：步骤行主文案本身已经是一句过去时人话
 * （「写入了 notes.md」），再前置一个「已创建」就是同一个动词讲两遍，且成败已由
 * 左侧 StatusIndicator 的符号表达。带结果的状态词（找到 N 处 / 已读取 N 行 /
 * 退出码 N）继续显示——那不是重复动词，是新信息。
 */
export function getToolStatusLabel(
  toolCall: ToolCall,
  status: ToolStatus,
  t: Translations,
  awaitingApproval = false,
  interruptionReason?: StreamInterruptionReason,
): string | null {
  if (awaitingApproval) return t.toolStepHumanize.pendingApprovalStatus;
  const toolName = toolCall.name;

  const tools = t.toolStatus.tools as Record<string, StatusLabels | undefined>;
  let labels = tools[toolName];
  if (!labels && (toolName.startsWith('mcp_') || toolName.startsWith('mcp__'))) {
    labels = t.toolStatus.mcp;
  }
  if (!labels) labels = t.toolStatus.default;

  switch (status) {
    case 'pending':
      return toolCall._streaming ? labels.preparing : labels.running;
    case 'success':
      if (toolCall.name === 'spawn_agent') {
        const metadata = toolCall.result?.metadata;
        // 已改写成人话的回执（toDelegationDisplayToolCall）里找不到英文标记；
        // 结构化的派发事实（后台标记 / 派发时状态 running）才是判据，别因改写退成「已完成」。
        const background = metadata?.transferredToBackground === true
          || metadata?.background === true
          || (metadata?.result as { background?: unknown } | undefined)?.background === true
          || (metadata?.action === 'spawn' && metadata?.status === 'running')
          || toolCall.result?.output?.includes('exceeded foreground budget and continues in background')
          || toolCall.result?.output?.includes('spawned in background')
          || toolCall.result?.output?.includes('Status: running');
        return background
          ? t.chat.delegationReceipt.dispatched
          : t.chat.delegationReceipt.completed;
      }
      return enrichCompletedLabel(toolCall, t);
    case 'error': {
      const notRun = resolveParkedApprovalClosureCopy(toolCall, t);
      if (notRun) return notRun;
      if (toolCall.result?.metadata?.outcomeUnknown === true) return t.toolErrors.outcomeUnknown;
      const outcome = t.outcomeWords[resolveToolTerminalOutcomeKey(toolCall)].timeline;
      const reason = humanizeToolFailureReason(toolCall, t);
      if (reason === outcome.label || reason === `${outcome.label} · ${outcome.reason}`) return reason;
      return `${outcome.label} · ${reason}`;
    }
    case 'interrupted':
      return t.outcomeWords[resolveStreamInterruptionOutcomeKey(interruptionReason)].timeline.label;
  }
}

/**
 * 从结果里抽出可报的数据做状态词（Grep → 找到 N 处匹配，Glob → 找到 N 个文件…）。
 * 抽不出东西时返回 null —— 光秃秃的「已完成/已创建」不值得占一个视觉位置。
 */
function enrichCompletedLabel(toolCall: ToolCall, t: Translations): string | null {
  const { name, result } = toolCall;
  const output = result?.output;
  if (name === 'Grep' || name === 'Glob') {
    const total = result?.metadata?.totalMatches;
    // Positive structured counts belong to the summary, which can also show the location.
    if (typeof total === 'number') return total === 0 ? t.toolStatus.grepNoMatches : null;
    if (typeof output !== 'string') return null;
    const count = legacySearchCount(name, output);
    if (count === undefined) return null;
    if (count === 0) return t.toolStatus.grepNoMatches;
    return interpolatePlural(name === 'Grep' ? t.toolStatus.grepMatches : t.toolStatus.globFiles, count);
  }

  if (!output || typeof output !== 'string') return null;

  if (name === 'Read') {
    const match = output.match(/(\d+)\s*lines?\b/i);
    if (match) return interpolatePlural(t.toolStatus.readLines, Number(match[1]));
  }

  if (name === 'Bash' || name === 'bash') {
    // P0 #4：success 态下退出码非 0，仍把退出码 surface 出来（信息保留），但**不再**附「结果判定
    // 可能不可靠」——success 与「不可靠」自相矛盾（真正失败会走 error 态）。中性展示，去噪不误导。
    const exitCode = (toolCall.result?.metadata as { exitCode?: unknown } | undefined)?.exitCode;
    if (typeof exitCode === 'number' && exitCode !== 0) {
      return t.toolStatus.bashExitCode.replace('{code}', String(exitCode));
    }
  }

  return null;
}
