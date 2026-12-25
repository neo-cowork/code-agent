import { SKILL_REGISTRY_MARKETPLACE_ID } from '@shared/contract/skillRegistry';
import type { Language } from './index';

export type PluginPillKind = 'marketplace' | 'scope' | 'type';

interface PluginPillLabels {
  marketplace: Record<typeof SKILL_REGISTRY_MARKETPLACE_ID, string>;
  scope: Record<'user' | 'project', string>;
  type: Record<'skill' | 'command' | 'ui' | 'theme' | 'provider', string>;
}

const ZH_PILL_LABELS: PluginPillLabels = {
  marketplace: { [SKILL_REGISTRY_MARKETPLACE_ID]: '官方' },
  scope: { user: '用户级', project: '项目级' },
  type: { skill: '技能', command: '命令', ui: '界面', theme: '主题', provider: '模型服务' },
};

const EN_PILL_LABELS: PluginPillLabels = {
  marketplace: { [SKILL_REGISTRY_MARKETPLACE_ID]: SKILL_REGISTRY_MARKETPLACE_ID },
  scope: { user: 'user', project: 'project' },
  type: { skill: 'skill', command: 'command', ui: 'ui', theme: 'theme', provider: 'provider' },
};

const PILL_LABELS_BY_LANGUAGE: Record<Language, Record<PluginPillKind, Record<string, string>>> = {
  zh: ZH_PILL_LABELS,
  en: EN_PILL_LABELS,
};

export function lookupPluginPillLabel(kind: PluginPillKind, value: string, language: string): string {
  const table = language === 'zh' ? PILL_LABELS_BY_LANGUAGE.zh : PILL_LABELS_BY_LANGUAGE.en;
  return table[kind][value] ?? value;
}
