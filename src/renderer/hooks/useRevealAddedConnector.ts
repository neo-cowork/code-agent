import { useEffect, useState } from 'react';

/** After a connector is added, bring its new card into view: it lands in another section, far above the catalog. */
export function useRevealAddedConnector(connectorIds: readonly string[]): (connectorId: string) => void {
  const [addedId, setAddedId] = useState<string | null>(null);
  const isListed = addedId !== null && connectorIds.includes(addedId);

  useEffect(() => {
    if (!isListed) return;
    document.querySelector(`[data-testid="mcp-connector-card-${CSS.escape(addedId)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setAddedId(null);
  }, [addedId, isListed]);

  return setAddedId;
}
