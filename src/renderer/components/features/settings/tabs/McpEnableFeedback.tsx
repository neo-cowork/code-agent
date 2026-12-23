import React, { useRef, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { McpEnableOutcome } from '@shared/ipc/schemas/mcp';
import { useI18n } from '../../../../hooks/useI18n';
import ipcService from '../../../../services/ipcService';
import { createLogger } from '../../../../utils/logger';
import { Button } from '../../../primitives';

const logger = createLogger('McpEnableFeedback');
type EnableState = 'installing' | 'cancelling' | 'authorization_not_completed' | 'registration_rejected' | 'personal_account_required';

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
      if (
        result.status === 'authorization_not_completed'
        || result.status === 'registration_rejected'
        || result.status === 'personal_account_required'
      ) {
        nextState = result.status;
      }
      onComplete(serverName, enabled && nextState === undefined);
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
  if (state === 'registration_rejected') {
    // 授权方拒绝自动登记：重新登录也没用，所以不给「登录」按钮，只说原因和出路。
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary" data-card-actions>
        <span role="status">{t.settings.mcp.grid.cardStatus.registrationRejected}</span>
      </div>
    );
  }
  const waitingText = oauth ? copy.enableSignInWaiting : remote ? copy.enableRemoteWaiting : copy.installing;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary" data-card-actions>
      {state === 'authorization_not_completed' || state === 'personal_account_required' ? (
        <>
          <span role="status">
            {state === 'personal_account_required' ? t.settings.mcpPersonalAccount.required : copy.enableSignInIncomplete}
          </span>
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
