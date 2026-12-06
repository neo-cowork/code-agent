import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import { NATIVE_CONNECTOR_TOOL_NAMES } from '@shared/contract/workbenchTools';
import type {
  ConnectorPresetAction,
  ConnectorPresetLevel,
  ListConnectorPresetsRequest,
  SetConnectorPresetRequest,
} from '@shared/contract/connectorPresets';
import { useI18n } from '../../../../hooks/useI18n';
import ipcService from '../../../../services/ipcService';
import { getConnectorActionLabel } from '../../../../utils/toolHumanLabel';
import { Button } from '../../../primitives';

const GROUPS = ['view', 'change'] as const;
const LEVELS = ['allow', 'ask', 'block'] as const;

export function NativeConnectorPresets({ connectorId, connected }: { connectorId: string; connected: boolean }) {
  const { language, t } = useI18n();
  const copy = t.settings.connectorPresets;
  const [open, setOpen] = useState(false);
  const [actions, setActions] = useState<ConnectorPresetAction[] | null>(null);
  const [loadingError, setLoadingError] = useState(false);
  const [requestNumber, setRequestNumber] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const request: ListConnectorPresetsRequest = { connectorId };
    void ipcService.invokeDomain<ConnectorPresetAction[]>(IPC_DOMAINS.CONNECTOR, 'listPresets', request)
      .then((rows) => {
        if (active) setActions(rows);
      })
      .catch(() => {
        if (active) setLoadingError(true);
      });
    return () => { active = false; };
  }, [connectorId, open, requestNumber]);

  if (!Object.hasOwn(NATIVE_CONNECTOR_TOOL_NAMES, connectorId)) return null;

  function toggleOpen() {
    if (saving) return;
    setLoadingError(false);
    setSaveError(false);
    setActions(null);
    setOpen(!open);
  }

  async function save(tool: string, level: ConnectorPresetLevel) {
    setSaving(true);
    setSaveError(false);
    try {
      const request: SetConnectorPresetRequest = { connectorId, tool, level };
      setActions(await ipcService.invokeDomain<ConnectorPresetAction[]>(IPC_DOMAINS.CONNECTOR, 'setPreset', request));
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-3 border-t border-zinc-700 pt-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="-ml-2"
        disabled={saving}
        onClick={toggleOpen}
        aria-expanded={open}
        rightIcon={<ChevronDown aria-hidden="true" className={open ? 'rotate-180' : ''} />}
      >
        {copy.title}
      </Button>
      {open && (
        <div className="mt-2 space-y-3">
          {!connected && <p className="text-xs text-zinc-400">{copy.disconnected}</p>}
          {loadingError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-xs text-badge-danger">{copy.loadFailed}</p>
              <Button type="button" size="sm" variant="secondary" onClick={() => {
                setLoadingError(false);
                setRequestNumber((n) => n + 1);
              }}>{copy.retry}</Button>
            </div>
          ) : actions === null ? (
            <p role="status" className="text-xs text-zinc-400">{copy.loading}</p>
          ) : (
            <>
              {GROUPS.map((group) => (
                <div key={group} className="space-y-2">
                  <h5 className="text-xs font-medium text-zinc-400">{copy.groups[group]}</h5>
                  {actions.filter((action) => action.group === group).map((action) => {
                    const label = getConnectorActionLabel(action.tool, language, copy.reads, t.receiptPresentation.humanToolLabels);
                    return (
                      <div key={action.tool} role="group" aria-label={label} className="space-y-1">
                        <div className="text-sm text-zinc-200">{label}</div>
                        <div className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-zinc-700 p-0.5">
                          {LEVELS.filter((level) => level !== 'allow' || action.allowOffered).map((level) => {
                            const selected = action.level === level;
                            return (
                              <Button
                                key={level}
                                size="sm"
                                type="button"
                                variant={selected ? 'secondary' : 'ghost'}
                                aria-pressed={selected}
                                disabled={saving}
                                onClick={() => { if (!selected) void save(action.tool, level); }}
                              >
                                {copy.levels[level]}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
              {actions.some((action) => !action.allowOffered) && (
                <p className="text-xs text-zinc-400">{copy.restricted}</p>
              )}
            </>
          )}
          {saveError && <p role="alert" className="text-xs text-badge-danger">{copy.saveFailed}</p>}
        </div>
      )}
    </div>
  );
}
