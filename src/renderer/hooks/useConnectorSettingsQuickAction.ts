import { useCallback, useEffect, useState } from 'react';
import { interpolate } from '../i18n/interpolate';
import { isMcpAuthenticationFailure } from '../utils/mcpRecovery';
import {
  useWorkbenchCapabilityQuickActionRunner,
  type WorkbenchCapabilityQuickActionRunner,
} from './useWorkbenchCapabilityQuickActionRunner';

interface ConnectorSettingsMessage {
  type: 'success' | 'error' | 'info';
  text: string;
  connectorId?: string;
}

function findMcpConnectorCard(connectorId: string): HTMLElement | null {
  const cardTestId = CSS.escape(`mcp-connector-card-${connectorId}`);
  return document.querySelector<HTMLElement>(`[data-testid="${cardTestId}"]`);
}

export function useConnectorSettingsQuickAction(
  setActiveSheetTarget: (target: null) => void,
  returnToConnector: string,
  cardDisplayName?: string,
) {
  const runner = useWorkbenchCapabilityQuickActionRunner();
  const { runQuickAction } = runner;
  const [message, setMessage] = useState<ConnectorSettingsMessage | null>(null);

  useEffect(() => {
    if (!message?.connectorId) return;
    findMcpConnectorCard(message.connectorId)?.scrollIntoView?.({ block: 'center' });
  }, [message]);

  const runConnectorQuickAction = useCallback<WorkbenchCapabilityQuickActionRunner['runQuickAction']>(
    (capability, action) => {
      if (
        !cardDisplayName
        || capability.kind !== 'mcp'
        || action.kind !== 'open_mcp_settings'
        || isMcpAuthenticationFailure(capability)
      ) {
        return runQuickAction(capability, action);
      }
      return runQuickAction(capability, action, () => {
        if (!findMcpConnectorCard(capability.id)) return;
        setActiveSheetTarget(null);
        setMessage({
          type: 'info',
          text: interpolate(returnToConnector, { name: cardDisplayName }),
          connectorId: capability.id,
        });
      });
    },
    [cardDisplayName, returnToConnector, runQuickAction, setActiveSheetTarget],
  );

  return { ...runner, runQuickAction: runConnectorQuickAction, message, setMessage };
}
