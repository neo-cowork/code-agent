// ============================================================================
// 内置本机连接器审批卡（memory-kv / code-index 等进程内 MCP）：
// 按动作给出明确标题、「只在本机运行，不联网。」后果行，以及连接器 / 操作 / 参数详情行。
// ============================================================================

import type { Language } from '../../i18n';
import { localConnectorApprovalEn, localConnectorApprovalZh } from '../../i18n/localConnectorApproval';
import type { PermissionRequest } from './types';

function copyFor(language: Language) {
  return language === 'en' ? localConnectorApprovalEn : localConnectorApprovalZh;
}

export function describeLocalConnectorApproval(
  request: PermissionRequest,
  language: Language,
): { title: string; question: string; consequence: string } {
  const copy = copyFor(language);
  const local = request.details.localConnector;
  const serverId = local?.serverId ?? '';
  const fill = (template: string): string => template.replace('{connector}', () => serverId);
  switch (local?.action) {
    case 'read':
      return { title: fill(copy.titleRead), question: fill(copy.questionRead), consequence: copy.consequenceOffline };
    case 'write':
      return { title: fill(copy.titleWrite), question: fill(copy.questionWrite), consequence: copy.consequenceOffline };
    case 'delete':
      return { title: fill(copy.titleDelete), question: fill(copy.questionDelete), consequence: copy.consequenceOffline };
    default:
      return { title: fill(copy.titleUse), question: fill(copy.questionUse), consequence: copy.consequenceOffline };
  }
}

function parseGenericPreviewRows(diff: string | undefined): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];
  for (const line of (diff ?? '').split('\n')) {
    if (/^\s/u.test(line) && rows.length > 0) {
      const text = line.trim();
      if (text) rows[rows.length - 1].value += `\n${text}`;
      continue;
    }
    const at = line.indexOf(':');
    if (at < 0) continue;
    const label = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (!label || !value) continue;
    rows.push({ label, value });
  }
  return rows;
}

export function localConnectorDetailRows(
  request: PermissionRequest,
  language: Language,
): Array<{ label: string; value: string }> {
  const local = request.details.localConnector;
  if (!local) return [];
  const copy = copyFor(language);
  const rows: Array<{ label: string; value: string }> = [
    {
      label: copy.connectorLabel,
      value: copy.connectorValue.replace('{connector}', () => local.serverId),
    },
  ];
  if (local.action) {
    const actionText = local.action === 'read'
      ? copy.actionRead
      : local.action === 'write'
        ? copy.actionWrite
        : copy.actionDelete;
    rows.push({ label: copy.actionLabel, value: actionText });
  }
  if (request.details.preview?.type === 'generic') {
    rows.push(...parseGenericPreviewRows(request.details.preview.diff));
  }
  return rows;
}
