import type { RecommendedMcpServerEntry } from '@shared/contract/mcpCatalog';

export const COMPUTER_USE_SERVER_IDS: ReadonlySet<string> = new Set(['cua-driver', 'argus']);

export function getRegisteredServiceName(
  id: string,
  catalog: readonly RecommendedMcpServerEntry[],
  registeredServiceNames: Readonly<Record<string, string>>,
): string {
  const catalogName = catalog.find((entry) => entry.id === id)?.name;
  return catalogName || (Object.hasOwn(registeredServiceNames, id) ? registeredServiceNames[id] : id);
}

interface ServiceNameText {
  registeredServiceNames: Readonly<Record<string, string>>;
  sections: { local: { computerUseTitle: string } };
}

/** The name a user sees for an external tool service, the same on Connectors cards, banners and chat prompts. */
export function getMcpServiceName(id: string, catalog: readonly RecommendedMcpServerEntry[], text: ServiceNameText): string {
  return COMPUTER_USE_SERVER_IDS.has(id)
    ? text.sections.local.computerUseTitle
    : getRegisteredServiceName(id, catalog, text.registeredServiceNames);
}
