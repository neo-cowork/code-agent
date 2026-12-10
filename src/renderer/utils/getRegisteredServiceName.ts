import type { RecommendedMcpServerEntry } from '@shared/contract/mcpCatalog';

export function getRegisteredServiceName(
  id: string,
  catalog: readonly RecommendedMcpServerEntry[],
  registeredServiceNames: Readonly<Record<string, string>>,
): string {
  const catalogName = catalog.find((entry) => entry.id === id)?.name;
  return catalogName || (Object.hasOwn(registeredServiceNames, id) ? registeredServiceNames[id] : id);
}
