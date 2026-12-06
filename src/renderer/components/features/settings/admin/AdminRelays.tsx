import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AdminRelaysData } from '@shared/ipc/schemas/adminSettings';
import { useI18n } from '../../../../hooks/useI18n';
import { ConfirmDialog } from '../../../composites/ConfirmDialog';
import { Button, Input, Select, Textarea } from '../../../primitives';
import { SettingsSection } from '../SettingsLayout';
import { AdminLoadState, AdminUpdateStatus, useAdminSettingsData, useAdminSettingsUpdate } from './AdminSettingsView';
import { loadAdminRelays } from './adminSettingsRequests';

type Relay = AdminRelaysData['relays'][number];

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-sm text-zinc-300">
      <span>{label}</span>
      {children}
      {hint && <span className="block text-xs text-zinc-400">{hint}</span>}
    </label>
  );
}

export function AdminRelays() {
  const { t } = useI18n();
  const labels = t.settings.admin.relays;
  const { state, refresh } = useAdminSettingsData(loadAdminRelays);
  const { status, saving, update } = useAdminSettingsUpdate(refresh);
  const formRef = useRef<HTMLFormElement>(null);
  const [editing, setEditing] = useState<Relay>();
  const [deleting, setDeleting] = useState<Relay>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (field: string) => String(data.get(field) ?? '');
    const saved = await update({
      kind: 'save',
      id: value('id'),
      displayName: value('displayName'),
      baseUrl: value('baseUrl'),
      credentialName: value('credentialName'),
      requiredCapability: value('requiredCapability'),
      protocol: value('protocol') as Relay['protocol'],
      billing: value('billing') as Relay['billing'],
      models: value('models'),
    });
    if (saved) {
      setEditing(undefined);
      form.reset();
    }
  }

  const modelLines = editing?.models.map(({ id, label }) => label ? `${id} | ${label}` : id).join('\n');
  return (
    <div className="space-y-6">
      <SettingsSection title={labels.title} description={labels.description}>
        <form key={editing?.id ?? 'new'} ref={formRef} onSubmit={(event) => { void save(event); }}
          className="rounded-lg border border-zinc-800 p-4">
          <fieldset disabled={saving} className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Field label={labels.relayNumber} hint={labels.idHint}>
              <Input name="id" required defaultValue={editing?.id} readOnly={editing !== undefined} />
            </Field>
            <Field label={labels.displayName}><Input name="displayName" required defaultValue={editing?.displayName} /></Field>
            <Field label={labels.address}><Input name="baseUrl" required defaultValue={editing?.baseUrl} /></Field>
            <Field label={labels.credentialName} hint={labels.credentialHint}>
              <Input name="credentialName" required autoComplete="off" defaultValue={editing?.credentialName} />
            </Field>
            <Field label={labels.protocol}>
              <Select name="protocol" defaultValue={editing?.protocol ?? 'openai'}
                options={Object.entries(labels.protocols).map(([value, label]) => ({ value, label }))} />
            </Field>
            <Field label={labels.billing}>
              <Select name="billing" defaultValue={editing?.billing ?? 'unknown'}
                options={Object.entries(labels.billingModes).map(([value, label]) => ({ value, label }))} />
            </Field>
            <div className="sm:col-span-2">
              <Field label={labels.access} hint={labels.accessHint}>
                <Input name="requiredCapability" defaultValue={editing?.requiredCapability} />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label={labels.models} hint={labels.modelsHint}>
                <Textarea name="models" required rows={3} defaultValue={modelLines} />
              </Field>
            </div>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit" loading={saving}>{labels.save}</Button>
              {editing && <Button variant="secondary" onClick={() => setEditing(undefined)}>{labels.cancel}</Button>}
            </div>
          </fieldset>
        </form>
        <AdminUpdateStatus status={status} refresh={refresh} />
      </SettingsSection>
      <SettingsSection title={labels.savedList}>
        <AdminLoadState state={state} refresh={refresh}>
          {({ relays }) => relays.length ? (
            <ul className="space-y-2">
              {relays.map((row) => (
                <li className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-zinc-800 px-4 py-3" key={row.id}>
                  <div className="min-w-0 space-y-1">
                    <p className="break-words text-sm font-medium text-zinc-100">{row.displayName}</p>
                    <p className="break-all text-xs text-zinc-400">{row.baseUrl}</p>
                    <p className="text-xs text-zinc-400">
                      {[labels.protocols[row.protocol], labels.billingModes[row.billing], row.enabled ? labels.enabled : labels.disabled].join(' · ')}
                    </p>
                    <p className="text-xs text-zinc-400">
                      {row.requiredCapability ? labels.restrictedUsers : labels.allUsers}
                    </p>
                    <p className="text-xs text-zinc-400">{row.models.map(({ id, label }) => label || id).join(' · ')}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={saving} onClick={() => {
                      setEditing(row);
                      formRef.current?.scrollIntoView({ block: 'nearest' });
                    }}>{labels.edit}</Button>
                    <Button size="sm" variant="secondary" disabled={saving} onClick={() => {
                      void update({ kind: 'toggle', id: row.id, enabled: row.enabled });
                    }}>{row.enabled ? labels.disable : labels.enable}</Button>
                    <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDeleting(row)}>{labels.delete}</Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-zinc-400">{labels.empty}</p>}
        </AdminLoadState>
      </SettingsSection>
      <ConfirmDialog
        isOpen={deleting !== undefined}
        title={labels.deleteTitle}
        message={labels.deleteMessage}
        variant="danger"
        confirmText={labels.delete}
        cancelText={labels.cancel}
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => {
          if (!deleting) return;
          const { id } = deleting;
          setDeleting(undefined);
          void update({ kind: 'delete', id }).then((saved) => {
            if (saved && editing?.id === id) setEditing(undefined);
          });
        }}
      />
    </div>
  );
}
