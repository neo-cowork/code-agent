import { useCallback, useEffect, useState } from 'react';
import { interpolate } from '../i18n/interpolate';
import { isMcpAuthenticationFailure } from '../utils/mcpRecovery';
import type { WorkbenchCapabilityTarget } from '../utils/workbenchCapabilitySheet';
import {
  useWorkbenchCapabilityQuickActionRunner,
  type WorkbenchCapabilityQuickActionRunner,
} from './useWorkbenchCapabilityQuickActionRunner';

interface ConnectorSettingsMessage {
  type: 'success' | 'error' | 'info';
  text: string;
  connectorId?: string;
}

export function useConnectorSettingsQuickAction(
  setActiveSheetTarget: React.Dispatch<React.SetStateAction<WorkbenchCapabilityTarget | null>>,
  returnToConnector: string,
) {
  const runner = useWorkbenchCapabilityQuickActionRunner();
  const { runQuickAction } = runner;
  const [message, setMessage] = useState<ConnectorSettingsMessage | null>(null);

  useEffect(() => {
    if (!message?.connectorId) return;
    const cardTestId = CSS.escape(`mcp-connector-card-${message.connectorId}`);
    document.querySelector<HTMLElement>(`[data-testid="${cardTestId}"]`)
      ?.scrollIntoView?.({ block: 'center' });
  }, [message]);

  const runConnectorQuickAction = useCallback<WorkbenchCapabilityQuickActionRunner['runQuickAction']>(
    (capability, action) => {
      if (
        capability.kind !== 'mcp'
        || action.kind !== 'open_mcp_settings'
        || isMcpAuthenticationFailure(capability)
      ) {
        return runQuickAction(capability, action);
      }
      return runQuickAction(capability, action, () => {
        setActiveSheetTarget(null);
        setMessage({
          type: 'info',
          text: interpolate(returnToConnector, { name: capability.label }),
          connectorId: capability.id,
        });
      });
    },
    [returnToConnector, runQuickAction, setActiveSheetTarget],
  );

  return { ...runner, runQuickAction: runConnectorQuickAction, message, setMessage };
}
