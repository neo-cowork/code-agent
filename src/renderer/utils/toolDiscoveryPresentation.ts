import type { ToolCapabilityView } from '../types/runWorkbench';
import { defaultLanguage, type Language } from '../i18n';
import { TOOL_DISCOVERY_COPY } from '../i18n/runWorkbenchCopy';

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

function needsAuthorization(tool: ToolCapabilityView): boolean {
  const reason = tool.blockedReason || '';
  return /permission|auth|approval|授权|审批|未登录/i.test(reason);
}

export function buildToolDiscoveryGroups(
  tools: ToolCapabilityView[],
  language: Language = defaultLanguage,
): ToolDiscoveryGroup[] {
  const copy = TOOL_DISCOVERY_COPY[language];
  const callable = tools.filter((tool) => tool.callable);
  const needsAuth = tools.filter((tool) => !tool.callable && needsAuthorization(tool));
  const blocked = tools.filter((tool) => !tool.callable && !needsAuthorization(tool));
  const activatedForTurn = tools.filter((tool) => tool.activatedForTurn);

  return [
    { key: 'callable', label: copy.callable, tools: callable },
    { key: 'needsAuthorization', label: copy.needsAuthorization, tools: needsAuth },
    { key: 'blocked', label: copy.blocked, tools: blocked },
    { key: 'activatedForTurn', label: copy.activatedForTurn, tools: activatedForTurn },
  ];
}
