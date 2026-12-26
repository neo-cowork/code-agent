import React, { useEffect, useState } from 'react';
import type { RoleReportSettings } from '@shared/contract/roleAssets';
import { IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../../hooks/useI18n';
import ipcService from '../../../services/ipcService';
import { Button, Select, Toggle } from '../../primitives';

export function RoleReportControl({ roleId }: { roleId: string }) {
  const { t } = useI18n();
  const copy = t.settings.roles.detail;
  const [settings, setSettings] = useState<RoleReportSettings>();
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function request(target?: string | null) {
    setBusy(true);
    try {
      const data = await ipcService.invokeDomain<RoleReportSettings>(IPC_DOMAINS.ROLES,
        target === undefined ? 'getReportDelivery' : 'setReportDelivery', { roleId, target });
      if (!Array.isArray(data?.destinations)
        || !data.destinations.every(d => typeof d?.value === 'string' && typeof d.label === 'string')
        || (data.selected !== null && typeof data.selected !== 'string')) {
        setFailed(true);
        return;
      }
      setChoice(data.selected ?? '');
      setSettings(data);
      setFailed(false);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  useEffect(() => { void request(); }, [roleId]);
  const enabled = !!settings?.selected;
  const available = settings?.destinations.some(d => d.value === choice);
  return (
    <div className="mt-4 space-y-2 text-sm">
      <div className="flex items-center gap-2">
        <Toggle aria-label={copy.privateChatReports} checked={enabled}
          disabled={busy || (!enabled && !available)}
          onChange={on => void request(on ? choice : null)} />
        <span>{copy.privateChatReports}</span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void request()}>{copy.refreshChats}</Button>
      </div>
      {failed && <p role="alert" className="text-badge-warning">{copy.reportError}</p>}
      {enabled && !available ? <p>{copy.reportOffline}</p> : settings?.destinations.length ? (
        <Select aria-label={copy.privateChat} placeholder={copy.privateChat} options={settings.destinations}
          disabled={busy || enabled} value={choice} onChange={event => setChoice(event.target.value)} />
      ) : settings && <p className="text-zinc-400">{copy.noPrivateChat}</p>}
      <p className="text-xs text-zinc-400">{copy.reportConsent}</p>
    </div>
  );
}
