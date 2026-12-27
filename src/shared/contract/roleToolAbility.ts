import { roleToolAbilityCopyZh, unknownRoleToolAbilityZh } from '../i18n/roleToolAbility';

import { findConnectorToolMetadata } from './workbenchTools';

/**
 * 角色工具 → 用户看得懂的中文能力名。
 * 连接器类（日历/邮件/提醒事项…）沿用 workbenchTools 的连接器名；核心工具的名字与角色确认卡
 * （renderer receiptPresentation.roleCapabilityLabels）保持同一说法。
 */
function roleToolAbilityLabel(toolName: string): string {
  const name = toolName.trim();
  const connector = findConnectorToolMetadata(name);
  if (connector) return connector.connectorName;
  return roleToolAbilityCopyZh[name.toLowerCase().replace(/[-_\s]/g, '')] ?? unknownRoleToolAbilityZh;
}

/** 按能力名归并，保留原始工具 id 供模型对照：[{ label: '日历', toolNames: ['calendar', …] }] */
export function groupRoleToolsByAbility(toolNames: readonly string[]): Array<{ label: string; toolNames: string[] }> {
  const groups = new Map<string, string[]>();
  for (const raw of toolNames) {
    const name = raw.trim();
    if (!name) continue;
    const label = roleToolAbilityLabel(name);
    groups.set(label, [...(groups.get(label) ?? []), name]);
  }
  return [...groups].map(([label, names]) => ({ label, toolNames: names }));
}
