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
  inHeader?: boolean;
}

function findLandingTarget(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(testId)}"]`);
}

export function useConnectorSettingsQuickAction(
  setActiveSheetTarget: (target: null) => void,
  returnToConnector: string,
  cardDisplayName?: string,
) {
  const runner = useWorkbenchCapabilityQuickActionRunner();
  const { runQuickAction } = runner;
  const [message, setMessage] = useState<ConnectorSettingsMessage | null>(null);
  const [landing, setLanding] = useState<{ testId: string } | null>(null);

  useEffect(() => {
    if (!landing) return;
    findLandingTarget(landing.testId)?.scrollIntoView?.({ block: 'center' });
  }, [landing]);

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
        const cardTestId = `mcp-connector-card-${capability.id}`;
        const hasCard = findLandingTarget(cardTestId) !== null;
        setActiveSheetTarget(null);
        setLanding({ testId: hasCard ? cardTestId : `mcp-diagnostic-row-${capability.id}` });
        setMessage(hasCard ? {
          type: 'info',
          text: interpolate(returnToConnector, { name: cardDisplayName ?? capability.label }),
          inHeader: true,
        } : null);
      });
    },
    [cardDisplayName, returnToConnector, runQuickAction, setActiveSheetTarget],
  );

  return { ...runner, runQuickAction: runConnectorQuickAction, message, setMessage };
}
