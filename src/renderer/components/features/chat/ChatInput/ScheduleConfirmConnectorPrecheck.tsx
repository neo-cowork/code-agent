import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { IPC_CHANNELS, IPC_DOMAINS, type ConnectorStatusSummary } from '@shared/ipc';
import {
  explicitSchedulePrecheckConnectorIntent,
  type NativeConnectorIntentId,
} from '@shared/nativeConnectorIntent';
import { Button } from '../../../primitives/Button';
import { useI18n } from '../../../../hooks/useI18n';
import { useConnectorStatuses } from '../../../../hooks/useConnectorStatuses';
import { cronConnectorPrecheck } from '../../../../i18n/cronConnectorPrecheck';
import ipcService from '../../../../services/ipcService';
import { useAppStore } from '../../../../stores/appStore';
import { useScheduleSettingsDraftStore } from '../../../../stores/scheduleSettingsDraftStore';
import { getConnectorDeniedRecovery } from '../../../../utils/connectorDeniedRecovery';
import type { PendingScheduleDraft } from './useScheduleDraft';

interface MailboxCardState {
  configured: boolean;
  connected: boolean;
  needsReconnect: boolean;
  address: string | null;
}

type RowReadiness = 'ready' | 'unchecked' | 'disconnected';

interface InnerProps {
  draft: PendingScheduleDraft;
  matchedIds: readonly NativeConnectorIntentId[];
}

function ScheduleConfirmConnectorPrecheckBody({ draft, matchedIds }: InnerProps): React.ReactElement {
  const { t, language } = useI18n();
  const cc = t.cronCenter;
  const copy = cronConnectorPrecheck[language];
  const labels = t.settings.nativeConnectors.grid.labels;
  const statuses = useConnectorStatuses();
  const [probedStatuses, setProbedStatuses] = useState<ConnectorStatusSummary[] | null>(null);
  const [probingId, setProbingId] = useState<NativeConnectorIntentId | null>(null);
  const [mailbox, setMailbox] = useState<MailboxCardState | null>(null);
  const mailboxSeqRef = useRef(0);
  const probeSeqRef = useRef(0);
  const statusesEpochRef = useRef(0);

  const needsMail = matchedIds.includes('mail');

  useEffect(() => {
    statusesEpochRef.current += 1;
    setProbedStatuses(null);
  }, [statuses]);

  useEffect(() => {
    if (!needsMail) {
      mailboxSeqRef.current += 1;
      setMailbox(null);
      return;
    }
    let cancelled = false;
    const syncMailbox = () => {
      if (typeof ipcService?.invokeDomain !== 'function') return;
      const seq = ++mailboxSeqRef.current;
      void Promise.resolve(
        ipcService.invokeDomain<MailboxCardState>(IPC_DOMAINS.CONNECTOR, 'mailboxGet'),
      )
        .then((remote) => {
          if (!cancelled && seq === mailboxSeqRef.current && remote && typeof remote === 'object') {
            setMailbox(remote);
          }
        })
        .catch(() => {
          if (!cancelled && seq === mailboxSeqRef.current) setMailbox(null);
        });
    };
    syncMailbox();
    const unsubscribe = typeof ipcService?.on === 'function'
      ? ipcService.on(IPC_CHANNELS.CONNECTOR_EVENT, () => {
        syncMailbox();
      })
      : undefined;
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [needsMail]);

  const effectiveStatuses = probedStatuses ?? statuses;
  const mailboxReady = Boolean(mailbox?.connected && !mailbox.needsReconnect);

  const rows = matchedIds.map((id) => {
    const nativeStatus = effectiveStatuses.find((item) => item.id === id);
    const nativeReady = Boolean(nativeStatus?.connected && nativeStatus.readiness === 'ready');
    const isReady = id === 'mail' ? (nativeReady || mailboxReady) : nativeReady;
    // Calendar keeps readiness='unchecked' even after probe returns denied/write_only/restricted/undecided;
    // only offer "Check now" when the connector has genuinely not been checked yet.
    const isDenied = Boolean(getConnectorDeniedRecovery(nativeStatus, t));
    const isTrulyUnchecked = Boolean(
      nativeStatus?.readiness === 'unchecked'
      && !isDenied
      && (!nativeStatus.detailCode || nativeStatus.detailCode === 'unchecked'),
    );
    const state: RowReadiness = isReady
      ? 'ready'
      : isTrulyUnchecked
        ? 'unchecked'
        : 'disconnected';
    return { id, name: labels[id], state };
  });

  const hasUnready = rows.some((row) => row.state !== 'ready');

  const handleConnect = (id: NativeConnectorIntentId) => {
    useScheduleSettingsDraftStore.getState().stashDraft({ ...draft, creationErrorCode: undefined });
    useAppStore.getState().openCapabilitySettingsTarget({ kind: 'connector', id, source: 'schedule-confirm' });
  };

  const handleProbe = async (id: NativeConnectorIntentId) => {
    if (typeof ipcService?.invokeDomain !== 'function') return;
    const seq = ++probeSeqRef.current;
    const epochAtStart = statusesEpochRef.current;
    setProbingId(id);
    try {
      const next = await ipcService.invokeDomain<ConnectorStatusSummary[]>(
        IPC_DOMAINS.CONNECTOR,
        'probe',
        { connectorId: id },
      );
      if (
        Array.isArray(next)
        && seq === probeSeqRef.current
        && epochAtStart === statusesEpochRef.current
      ) {
        setProbedStatuses(next);
      }
    } catch {
      // Leave current state visible; host broadcast updates state on retry.
    } finally {
      if (seq === probeSeqRef.current) {
        setProbingId((current) => (current === id ? null : current));
      }
    }
  };

  return (
    <div data-schedule-connector-precheck className="space-y-1.5">
      {rows.map((row) => {
        const isReady = row.state === 'ready';
        const isUnchecked = row.state === 'unchecked';
        const isProbing = probingId === row.id;
        return (
          <div
            key={row.id}
            data-schedule-connector-row={row.id}
            data-connector-readiness={row.state}
            className={`flex shrink-0 items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
              isReady
                ? 'border-badge-success/25 bg-emerald-500/10 text-badge-success'
                : 'border-badge-warning/25 bg-amber-500/10 text-badge-warning'
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {isReady ? (
                <Check className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {isReady
                  ? copy.readyLine.replace('{name}', row.name)
                  : isUnchecked
                    ? copy.uncheckedLine.replace('{name}', row.name)
                    : cc.connectorNeededHint.replace('{name}', row.name)}
              </span>
            </div>
            {!isReady && (
              isUnchecked ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-schedule-connector-probe={row.id}
                  loading={isProbing}
                  disabled={isProbing}
                  onClick={() => { void handleProbe(row.id); }}
                >
                  {isProbing ? copy.checking : copy.checkNow}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-schedule-connector-connect={row.id}
                  onClick={() => handleConnect(row.id)}
                >
                  {cc.connectorConnectAction}
                </Button>
              )
            )}
          </div>
        );
      })}
      {hasUnready && (
        <p data-schedule-connector-skip-hint className="px-1 text-[11px] text-badge-warning/80 leading-relaxed">
          {copy.skipHint}
        </p>
      )}
    </div>
  );
}

export const ScheduleConfirmConnectorPrecheck: React.FC<{ draft: PendingScheduleDraft }> = ({ draft }) => {
  const matchedIds = useMemo(
    () => explicitSchedulePrecheckConnectorIntent(draft.description),
    [draft.description],
  );
  if (matchedIds.length === 0) return null;
  return <ScheduleConfirmConnectorPrecheckBody draft={draft} matchedIds={matchedIds} />;
};
