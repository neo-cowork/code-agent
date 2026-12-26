import type { AgentTreeNode } from '../../../../shared/contract/agentTree';
import { composeSessionCommandTaskResultText } from '../../../../shared/constants/sessionCommandCenter';

import { formatWrittenFiles, sessionTaskStatusLabel } from '../../../../shared/i18n/sessionTaskStatus';
import type { SubagentWrittenFiles } from '../../../agent/subagentCompletionFacts';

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
  awaitingApproval: ReadonlySet<string>,
  writtenFilesOf: (node: AgentTreeNode) => SubagentWrittenFiles | undefined,
): string[] {
  const rows = nodes.map((node) => {
    const name = node.displayName || (node.role !== 'background' && node.role !== 'agent' ? node.role : undefined)
      || shortTitle(node.task);
    const detail = composeSessionCommandTaskResultText(node.progress);
    const duration = node.createdAt === undefined ? '未知'
      : `${Math.max(0, Math.round(((node.completedAt ?? now) - node.createdAt) / 1000))} 秒`;
    // The completion notice may show only the first files, and later turns no longer see it.
    const written = writtenFilesOf(node);
    return `- ${name} ：${sessionTaskStatusLabel(awaitingApproval.has(node.id) ? 'awaiting_approval' : node.status)}，已用时${duration}`
      + (detail ? `：${detail}` : '')
      + (written ? `；${formatWrittenFiles(written.files, written.scope !== undefined)}` : '') + `（Agent ID: ${node.id}）`;
  });
  if (hasRunningCommandTasks || nodes.some((node) => node.status === 'running' || node.status === 'running-recovered' || node.status === 'unknown')) {
    rows.push('没有剩余时间数据，请勿估算完成时间。请以本次查询为准，已结束的任务不能说成仍在进行。');
  }
  return rows;
}
