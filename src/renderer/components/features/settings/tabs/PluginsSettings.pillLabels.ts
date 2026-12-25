// 插件卡头部 pill 的显示名：中文界面把内置枚举值译成中文，英文界面与未知值保持原样。
// marketplace 名是用户给的，只翻译宿主内置官方源（SKILL_REGISTRY_MARKETPLACE_ID）。

import { lookupPluginPillLabel, type PluginPillKind } from '../../../../i18n/pluginPillLabels';

export function getPluginPillLabel(kind: PluginPillKind, value: string, language: string): string {
  return lookupPluginPillLabel(kind, value, language);
}
