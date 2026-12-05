import React from 'react';
import { useI18n } from '../../../../hooks/useI18n';
import { Button } from '../../../primitives';

export function McpOAuthRestoreHint({ serverId, onRestore }: {
  serverId: string;
  onRestore: () => void;
}) {
  const { t } = useI18n();
  const { hint, restore } = t.settings.mcpOAuthRestore;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-card-actions>
      <p className="text-xs text-zinc-400">{hint}</p>
      <Button type="button" variant="primary" size="sm" data-testid={`mcp-oauth-restore-${serverId}`} onClick={onRestore}>
        {restore}
      </Button>
    </div>
  );
}
