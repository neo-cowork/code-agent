import React, { useEffect, useState } from 'react';
import { Server } from 'lucide-react';
import type {
  McpSyncConfirmResult,
  McpSyncMode,
  McpSyncState,
  PendingMcpSyncItem,
} from '@shared/contract/externalImport';
import { IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolatePlural } from '../../../../i18n/interpolate';
import ipcService from '../../../../services/ipcService';
import { useExternalImportHistoryStore } from '../../../../stores/externalImportHistoryStore';
import { ConfirmDialog } from '../../../composites/ConfirmDialog';
import { Button, Toggle } from '../../../primitives';

interface RowOutcome {
  status: 'added-enabled' | 'added-needs-key' | 'dismissed' | 'conflict' | 'failed';
  neededEnvKeys?: string[];
}

const EMPTY_STATE: McpSyncState = {
  mode: 'off',
  available: false,
  pending: [],
};

export const ExternalMcpSyncSection: React.FC<{ refreshKey?: number }> = ({ refreshKey = 0 }) => {
  const { t } = useI18n();
  const mcpCopy = t.settings.externalImportMcp;
  const syncCopy = mcpCopy.sync;
  const sourceNames: Record<string, string> = t.settings.externalImport.sourceNames;
  const [sync, setSync] = useState<McpSyncState>(EMPTY_STATE);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingMcpSyncItem | null>(null);
  const [rowOutcomes, setRowOutcomes] = useState<Record<string, RowOutcome>>({});

  useEffect(() => {
    let alive = true;
    ipcService
      .invokeDomain<McpSyncState>(IPC_DOMAINS.AGENT_ENGINE, 'getMcpSync')
      .then((state) => {
        if (alive && state) {
          setSync(state);
          setRowOutcomes({});
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [refreshKey]);

  const changeSync = async (mode: McpSyncMode): Promise<void> => {
    setBusy('mode');
    setFailed(false);
    try {
      const next = await ipcService.invokeDomain<McpSyncState>(
        IPC_DOMAINS.AGENT_ENGINE,
        'setMcpSync',
        { mode },
      );
      if (next) {
        setSync(next);
        setRowOutcomes({});
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const confirmItem = async (item: PendingMcpSyncItem): Promise<void> => {
    setBusy(item.itemId);
    setFailed(false);
    try {
      const result = await ipcService.invokeDomain<McpSyncConfirmResult>(
        IPC_DOMAINS.AGENT_ENGINE,
        'confirmMcpSyncItem',
        { itemId: item.itemId },
      );
      if (!result) return;
      const outcome: RowOutcome = result.added
        ? (result.enabled
          ? { status: 'added-enabled' }
          : { status: 'added-needs-key', neededEnvKeys: result.neededEnvKeys })
        : result.reason === 'name-conflict'
          ? { status: 'conflict' }
          : { status: 'failed' };
      setRowOutcomes((current) => ({ ...current, [item.itemId]: outcome }));
      if (result.added) {
        void useExternalImportHistoryStore.getState().load();
      }
    } catch {
      setRowOutcomes((current) => ({ ...current, [item.itemId]: { status: 'failed' } }));
    } finally {
      setBusy(null);
    }
  };

  const dismissItem = async (item: PendingMcpSyncItem): Promise<void> => {
    setBusy(item.itemId);
    setFailed(false);
    try {
      await ipcService.invokeDomain<McpSyncState>(
        IPC_DOMAINS.AGENT_ENGINE,
        'dismissMcpSyncItem',
        { itemId: item.itemId },
      );
      setRowOutcomes((current) => ({ ...current, [item.itemId]: { status: 'dismissed' } }));
    } catch {
      setRowOutcomes((current) => ({ ...current, [item.itemId]: { status: 'failed' } }));
    } finally {
      setBusy(null);
    }
  };

  const status = !sync.available
    ? syncCopy.statusUnavailable
    : sync.mode === 'paused'
      ? syncCopy.statusPaused
      : sync.mode === 'on'
        ? (sync.pending.length > 0
          ? interpolatePlural(syncCopy.statusNew, sync.pending.length)
          : syncCopy.statusOnEmpty)
        : syncCopy.statusOff;
  const keptNeo = sync.mode === 'on' ? (sync.lastRun?.keptNeo ?? 0) : 0;

  return (
    <div
      data-testid="external-mcp-sync"
      className="rounded-lg border border-zinc-700/70 bg-zinc-900/60 p-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-200">{syncCopy.title}</div>
          <div className="mt-1 text-xs text-zinc-500">{syncCopy.description}</div>
          <div className="mt-1 text-xs text-zinc-400" data-testid="external-mcp-sync-status">
            {status}
          </div>
          {keptNeo > 0 && (
            <div className="mt-1 text-xs text-zinc-500" data-testid="external-mcp-sync-kept-neo">
              {interpolatePlural(syncCopy.keptNeoLine, keptNeo)}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Toggle
            checked={sync.mode === 'on'}
            disabled={!sync.available || busy !== null}
            aria-label={syncCopy.toggleLabel}
            onChange={(checked) => void changeSync(checked ? 'on' : 'paused')}
          />
        </div>
      </div>

      {sync.mode === 'on' && sync.pending.length > 0 && (
        <div className="mt-3 space-y-2" data-testid="external-mcp-sync-list">
          {sync.pending.map((item) => {
            const outcome = rowOutcomes[item.itemId];
            return (
              <div
                key={item.itemId}
                data-testid={`external-mcp-sync-row-${item.sourceId}-${item.name}`}
                className="flex items-start justify-between gap-3 rounded border border-zinc-800 bg-zinc-950/40 px-2.5 py-2"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <Server className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs text-zinc-200">
                      {item.name}
                      <span className="mx-1.5 text-zinc-500">·</span>
                      <span className="text-zinc-400">{sourceNames[item.sourceId]}</span>
                      <span className="mx-1.5 text-zinc-500">·</span>
                      <span className="text-zinc-500">{mcpCopy.kindLabels[item.kind]}</span>
                    </div>
                    {item.commandSummary && (
                      <div className="truncate font-mono text-[11px] text-zinc-500">
                        {item.commandSummary}
                      </div>
                    )}
                    {!outcome && item.neededEnvKeys.length > 0 && (
                      <div className="truncate text-[11px] text-badge-warning">
                        {mcpCopy.neededKeysLine.replace('{keys}', item.neededEnvKeys.join(', '))}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {busy === item.itemId ? (
                    <span className="text-[11px] text-zinc-500">{syncCopy.adding}</span>
                  ) : outcome?.status === 'added-enabled' ? (
                    <span className="text-[11px] text-badge-success">{syncCopy.addedEnabled}</span>
                  ) : outcome?.status === 'added-needs-key' ? (
                    <span className="text-[11px] text-badge-warning">
                      {syncCopy.addedNeedsKey.replace(
                        '{keys}',
                        (outcome.neededEnvKeys ?? item.neededEnvKeys).join(', '),
                      )}
                    </span>
                  ) : outcome?.status === 'dismissed' ? (
                    <span className="text-[11px] text-zinc-500">{syncCopy.dismissed}</span>
                  ) : outcome?.status === 'conflict' ? (
                    <span className="text-[11px] text-zinc-500">{syncCopy.conflictKeptNeo}</span>
                  ) : outcome?.status === 'failed' ? (
                    <span className="text-[11px] text-badge-danger">{syncCopy.actionFailed}</span>
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => setPendingConfirm(item)}
                      >
                        {syncCopy.addAndEnable}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void dismissItem(item)}
                      >
                        {syncCopy.notNow}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {failed && (
        <div className="mt-2 text-xs text-badge-danger" data-testid="external-mcp-sync-error">
          {syncCopy.failed}
        </div>
      )}

      <ConfirmDialog
        isOpen={pendingConfirm !== null}
        title={mcpCopy.enableDialogTitle}
        message={
          <div data-testid="external-mcp-sync-confirm-content">
            <div className="text-xs text-zinc-300">
              {pendingConfirm?.kind === 'remote' ? mcpCopy.enableDialogRemoteLead : mcpCopy.enableDialogLead}
            </div>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-950/70 p-2 font-mono text-xs text-zinc-200">
              {pendingConfirm?.commandSummary ?? ''}
            </pre>
            {pendingConfirm && pendingConfirm.neededEnvKeys.length > 0 && (
              <div className="mt-2 text-[11px] text-badge-warning">
                {mcpCopy.neededKeysLine.replace('{keys}', pendingConfirm.neededEnvKeys.join(', '))}
              </div>
            )}
            <div className="mt-2 text-[11px] text-zinc-500">{mcpCopy.enableDialogHint}</div>
          </div>
        }
        confirmText={syncCopy.confirmButton}
        cancelText={mcpCopy.enableDialogCancel}
        onConfirm={() => {
          const item = pendingConfirm;
          setPendingConfirm(null);
          if (item) void confirmItem(item);
        }}
        onCancel={() => setPendingConfirm(null)}
      />
    </div>
  );
};
