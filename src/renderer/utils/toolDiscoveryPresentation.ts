import type { ToolCapabilityView } from '../types/runWorkbench';
import { defaultLanguage, type Language } from '../i18n';

type ToolDiscoveryGroupKey =
  | 'callable'
  | 'needsAuthorization'
  | 'blocked'
  | 'activatedForTurn';

export interface ToolDiscoveryGroup {
  key: ToolDiscoveryGroupKey;
  label: string;
  tools: ToolCapabilityView[];
}

const TOOL_DISCOVERY_LABELS: Record<ToolDiscoveryGroupKey, Record<Language, string>> = {
  callable: { zh: '可调用', en: 'Available' },
  needsAuthorization: { zh: '需要授权', en: 'Needs permission' },
  blocked: { zh: '不可调用', en: 'Unavailable' },
  activatedForTurn: { zh: '本轮临时启用', en: 'Enabled for this turn' },
};

function needsAuthorization(tool: ToolCapabilityView): boolean {
  const reason = tool.blockedReason || '';
  return /permission|auth|approval|授权|审批|未登录/i.test(reason);
}

export function buildToolDiscoveryGroups(
  tools: ToolCapabilityView[],
  language: Language = defaultLanguage,
): ToolDiscoveryGroup[] {
  const callable = tools.filter((tool) => tool.callable);
  const needsAuth = tools.filter((tool) => !tool.callable && needsAuthorization(tool));
  const blocked = tools.filter((tool) => !tool.callable && !needsAuthorization(tool));
  const activatedForTurn = tools.filter((tool) => tool.activatedForTurn);

  return [
    { key: 'callable', label: TOOL_DISCOVERY_LABELS.callable[language], tools: callable },
    { key: 'needsAuthorization', label: TOOL_DISCOVERY_LABELS.needsAuthorization[language], tools: needsAuth },
    { key: 'blocked', label: TOOL_DISCOVERY_LABELS.blocked[language], tools: blocked },
    { key: 'activatedForTurn', label: TOOL_DISCOVERY_LABELS.activatedForTurn[language], tools: activatedForTurn },
  ];
}
