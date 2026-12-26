import { useEffect, useState } from 'react';
import type { CloudBudgetSetting } from '@shared/contract/cloudBudget';
import { IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../../../hooks/useI18n';
import { toast } from '../../../../hooks/useToast';
import ipcService from '../../../../services/ipcService';
import { Button, Input } from '../../../primitives';

export function CloudBudgetEditor() {
  const { t } = useI18n();
  const copy = t.settings.general.budget;
  const [account, setAccount] = useState<string>();
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void ipcService.invokeDomain<CloudBudgetSetting | null>(IPC_DOMAINS.SETTINGS, 'getCloudBudget')
      .then(setting => {
        if (!active || !setting) return;
        setAccount(setting.accountId);
        setValue(String(setting.limit));
      }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  if (failed) return <p role="alert">{copy.cloudError}</p>;
  if (!account) return null;
  const limit = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(limit) && limit >= 0;
  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    try {
      const result = await ipcService.invokeDomain<CloudBudgetSetting>(IPC_DOMAINS.SETTINGS, 'setCloudBudget', {
        accountId: account, limit,
      });
      if (result.accountId !== account || result.limit !== limit) throw new Error('CLOUD_LIMIT_NOT_SAVED');
      toast.success(copy.saved);
    } catch {
      toast.error(copy.cloudError);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="flex items-center gap-3 rounded-lg border border-zinc-700 p-4" data-testid="cloud-budget-editor">
      <label htmlFor="cloud-budget-limit" className="flex-1 text-sm text-zinc-200">
        {copy.cloudLabel}
        <span className="mt-1 block text-xs text-zinc-400">{copy.cloudDescription}</span>
      </label>
      <div className="w-24">
        <Input id="cloud-budget-limit" type="number" min="0" step="0.01" inputSize="sm" value={value}
          disabled={saving} error={!valid} onChange={event => setValue(event.target.value)}
          data-testid="cloud-unattended-budget-input" />
      </div>
      <span className="text-xs text-zinc-400">{copy.currency}</span>
      <Button size="sm" disabled={!valid} loading={saving} onClick={() => void save()}>{copy.save}</Button>
    </div>
  );
}
