// ============================================================================
// toolUserLabel —— 工具名 → 用户语义名（N-FIX-UI-RAW-TOOL-NAMES-EXPOSED）
//
// host 通知、停车收件箱等「不经 renderer i18n」的面向用户文案共用这一处，
// 不再把 Bash / mail_send 之类的内部工具名原样拼进标题或正文。
// 原始命令只放在审批卡的可展开详情里，通知只说动作。
// ============================================================================

import { actionLabel, connectorLabel, externalToolLabel, TOOL_USER_LABELS, TOOL_USER_LABELS_EN } from '../i18n/toolLabels';
import { APPROVAL_NOTIFICATION_TEXT, type ApprovalNotificationContext } from '../i18n/approvalNotification';
import { WAITING_ON_USER_LABELS } from '../i18n/waitingOnUserLabels';
import { findConnectorToolMetadata, isMcpToolName } from '../contract/workbenchTools';
import { catalogConnectorToolPhrase } from './catalogConnectorToolLabel';

/** 用户看得懂的动作名；连接器工具返回连接器名（邮件/日历…），未知工具返回「操作」而不是原名。 */
export function toolUserLabel(toolName?: string, language: 'zh' | 'en' = 'zh'): string {
  return resolveToolUserLabel(toolName, language) ?? actionLabel[language];
}

/** A label suitable for naming an action in approval copy, if one is known. */
export function resolveToolUserLabel(toolName: string | undefined, language: 'zh' | 'en'): string | undefined {
  const en = language === 'en';
  const name = (toolName ?? '').trim();
  if (!name || name === actionLabel.zh) return undefined;
  if (/[\u4e00-\u9fff]/.test(name)) return name; // 已经是中文展示名
  const connector = findConnectorToolMetadata(name);
  if (connector) {
    const displayName = en ? connector.connectorNameEn : connector.connectorName;
    return connector.action ? connectorLabel[language](displayName, connector.action[language]) : displayName;
  }
  const catalog = catalogConnectorToolPhrase(name, language);
  if (catalog) return catalog;
  if (isMcpToolName(name)) return externalToolLabel[language];
  const key = name.toLowerCase().replace(/[-_\s]/g, '');
  const labels = en ? TOOL_USER_LABELS_EN : TOOL_USER_LABELS;
  return Object.hasOwn(labels, key) ? labels[key] : undefined;
}

/** Approval copy for host banners; only localized actions, never commands or tool ids. */
export function permissionNotice(
  toolName: string | undefined,
  language: 'zh' | 'en',
  context: ApprovalNotificationContext = 'approval',
  sessionTitle?: string,
): { title: string; body: string } {
  const copy = APPROVAL_NOTIFICATION_TEXT[language];
  // Keep Chinese titles with product names, but avoid appending an English chat title to a Chinese banner.
  const omitEnglishTitle = language === 'zh' && !!sessionTitle
    && /\p{Script=Latin}/u.test(sessionTitle)
    && !/\p{Script=Han}/u.test(sessionTitle);
  const title = sessionTitle && !omitEnglishTitle ? copy.namedTitle(sessionTitle) : copy.title;
  const label = resolveToolUserLabel(toolName, language);
  const body = label
    ? WAITING_ON_USER_LABELS[language].approvalWithLabel.replace('{label}', () => label)
    : copy.noTool;
  return { title, body: body + copy[context] };
}
