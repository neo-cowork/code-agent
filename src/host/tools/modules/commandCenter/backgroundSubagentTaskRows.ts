import type { AgentTreeNode } from '../../../../shared/contract/agentTree';
import { composeSessionCommandTaskResultText } from '../../../../shared/constants/sessionCommandCenter';

import { sessionTaskStatusLabel } from '../../../../shared/i18n/sessionTaskStatus';

const BACKGROUND_SUBAGENT_TITLE_MAX_CHARS = 30;

function shortTitle(title: string | undefined): string {
  const normalized = title?.replace(/\s+/g, ' ').trim();
  if (!normalized) return '后台任务';
  const chars = Array.from(normalized);
  if (chars.length <= BACKGROUND_SUBAGENT_TITLE_MAX_CHARS) return normalized;
  return `${chars.slice(0, BACKGROUND_SUBAGENT_TITLE_MAX_CHARS - 1).join('')}…`;
}

export function formatBackgroundSubagentRows(
  nodes: AgentTreeNode[],
  now: number,
  hasRunningCommandTasks: boolean,
  awaitingAgentIds?: ReadonlySet<string>,
): string[] {
  const rows = nodes.map((node) => {
    const name = node.displayName || (node.role !== 'background' && node.role !== 'agent' ? node.role : undefined)
      || shortTitle(node.task);
    const detail = composeSessionCommandTaskResultText(node.progress);
    const duration = node.createdAt === undefined ? '未知'
      : `${Math.max(0, Math.round(((node.completedAt ?? now) - node.createdAt) / 1000))} 秒`;
    const displayStatus = awaitingAgentIds?.has(node.id) ? 'awaiting_approval' : node.status;
    return `- ${name} ：${sessionTaskStatusLabel(displayStatus)}，已用时${duration}`
      + (detail ? `：${detail}` : '') + `（Agent ID: ${node.id}）`;
  });
  if (hasRunningCommandTasks || nodes.some((node) => node.status === 'running' || node.status === 'running-recovered' || node.status === 'unknown')) {
    rows.push('没有剩余时间数据，请勿估算完成时间。请以本次查询为准，已结束的任务不能说成仍在进行。');
  }
  return rows;
}
