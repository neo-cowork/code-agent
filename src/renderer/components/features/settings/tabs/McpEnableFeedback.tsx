import React, { useRef, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { McpEnableOutcome } from '@shared/ipc/schemas/mcp';
import { useI18n } from '../../../../hooks/useI18n';
import ipcService from '../../../../services/ipcService';
import { createLogger } from '../../../../utils/logger';
import { Button } from '../../../primitives';

const logger = createLogger('McpEnableFeedback');
type EnableState = 'installing' | 'cancelling' | 'authorization_not_completed';

export function isMcpEnablePending(state?: EnableState): boolean {
  return state === 'installing' || state === 'cancelling';
}

export function useMcpEnable(
  onComplete: (serverName: string, enabled: boolean) => void,
  onError?: () => void,
) {
  const [states, setStates] = useState<Record<string, EnableState | undefined>>({});

  const pending = useRef(new Set<string>());
  const toggle = async (serverName: string, enabled: boolean) => {
    if (pending.current.has(serverName)) return;
    pending.current.add(serverName);
    if (enabled) setStates((current) => ({ ...current, [serverName]: 'installing' }));
    let nextState: EnableState | undefined;
    try {
      const result = await ipcService.invokeDomain<McpEnableOutcome>(
        IPC_DOMAINS.MCP, 'setServerEnabled', { serverName, enabled },
      );
      const authorizationIncomplete = result.status === 'authorization_not_completed';
      if (authorizationIncomplete) nextState = 'authorization_not_completed';
      onComplete(serverName, enabled && !authorizationIncomplete);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'CANCELLED')) {
        logger.error('Failed to toggle server', error);
        onError?.();
      }
    } finally {
      pending.current.delete(serverName);
      if (enabled) setStates((current) => ({ ...current, [serverName]: nextState }));
    }
  };

  const cancel = async (serverName: string) => {
    setStates((current) => current[serverName] === 'installing'
      ? { ...current, [serverName]: 'cancelling' }
      : current);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.MCP, 'cancelServerInstall', { serverName });
    } catch (error) {
      logger.error('Failed to cancel connector enable', error);
      setStates((current) => current[serverName] === 'cancelling'
        ? { ...current, [serverName]: 'installing' }
        : current);
    }
  };

  return { states, toggle, cancel };
}

export function McpEnableFeedback({
  state,
  oauth,
  remote,
  onCancel,
  onRetry,
}: {
  state?: EnableState;
  oauth?: boolean;
  remote?: boolean;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const copy = t.settings.mcp.management;
  if (!state) return null;
  const waitingText = oauth ? copy.enableSignInWaiting : remote ? copy.enableRemoteWaiting : copy.installing;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary" data-card-actions>
      {state === 'authorization_not_completed' ? (
        <>
          <span role="status">{copy.enableSignInIncomplete}</span>
          <Button size="sm" variant="secondary" onClick={onRetry}>{copy.enableSignInRetry}</Button>
        </>
      ) : state === 'cancelling' ? (
        <span role="status">{copy.cancelling}</span>
      ) : (
        <>
          <span role="status">{waitingText}</span>
          <Button size="sm" variant="ghost" onClick={onCancel}>{copy.cancelInstall}</Button>
        </>
      )}
    </div>
  );
}
