import { findRecommendedMcpServer } from '@shared/constants/mcpCatalog';
import { WPS_PERSONAL_AUTH_MODE } from '@shared/constants';
import type { WorkbenchHistoryAction } from '../hooks/useWorkbenchCapabilities';
import type { Translations } from '../i18n';

/** Recent actions of Kingsoft Docs in words. Other connectors have no names yet and keep their tool names. */
export function nameConnectorActions(
  connectorId: string,
  actions: WorkbenchHistoryAction[],
  t: Translations,
): WorkbenchHistoryAction[] {
  if (findRecommendedMcpServer(connectorId)?.connection?.auth !== WPS_PERSONAL_AUTH_MODE) return actions;
  const text = t.settings.mcpPersonalAccount;
  const counts = new Map<string, number>();
  for (const { label, count } of actions) {
    const name = Object.hasOwn(text.actions, label) ? text.actions[label] : text.otherAction;
    counts.set(name, (counts.get(name) ?? 0) + count);
  }
  return Array.from(counts, ([label, count]) => ({ label, count }));
}
