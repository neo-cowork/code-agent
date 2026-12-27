// 「本会话的代理」行的两处共用口径：停的时候打给谁、状态怎么说。
// 右栏「专家」面板与侧栏「后台任务」区共用，避免同一个任务两处说法不同、停的通道不同。
import type { Translations } from '../i18n';
import { isStandaloneSpawnTrace } from './agentNodeLifecycle';
import type { AgentRow } from './agentRows';
import type { StopSessionAgentTarget } from './stopSessionAgent';

/**
 * A standalone background helper can also have a synthetic team row.
 * Its live cancellation handle is the ordinary agent in the parent session.
 */
export function agentRowStopTarget(row: AgentRow): StopSessionAgentTarget {
  return row.node?.background && isStandaloneSpawnTrace(row.key, row.member?.record?.runId)
    ? { kind: 'agent', key: row.key }
    : row;
}

export function agentRowStatusLabel(row: AgentRow, t: Translations): string {
  if (row.hold === 'approval') return t.taskStatusPanels.runWorkbench.statusWaitingApproval;
  if (row.task?.kind === 'cron' && row.task.metadata?.cronStatus === 'incomplete') return t.cronCenter.incompleteBadge;
  const label = row.outcomeKey ? t.outcomeWords[row.outcomeKey].badge.label : t.expert.memberBar.panel.status[row.status];
  return row.status === 'failed' && row.failureReason
    ? t.chat.delegationReceipt.failureDetail.replace('{status}', label).replace('{reason}', row.failureReason)
    : label;
}
