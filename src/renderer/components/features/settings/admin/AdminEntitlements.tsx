import { useState, type FormEvent } from 'react';
import { useI18n } from '../../../../hooks/useI18n';
import { formatDateTime } from '../../../../utils/formatDateTime';
import { Button, Input } from '../../../primitives';
import { SettingsSection } from '../SettingsLayout';
import { AdminAccountCell, AdminLoadState, AdminTable, AdminUpdateStatus, useAdminSettingsData, useAdminSettingsUpdate } from './AdminSettingsView';
import { loadAdminEntitlements } from './adminSettingsRequests';

export function AdminEntitlements({ selectedUserId }: { selectedUserId?: string }) {
  const { t, language } = useI18n();
  const copy = t.settings.admin;
  const labels = copy.entitlements;
  const { state, refresh } = useAdminSettingsData(loadAdminEntitlements);
  const { status, saving, update } = useAdminSettingsUpdate(refresh);
  const [userId, setUserId] = useState(selectedUserId ?? '');
  const plans: Partial<Record<string, string>> = labels.plans;

  function grant(event: FormEvent) {
    event.preventDefault();
    void update({ kind: 'access', userId, enabled: true });
  }

  return (
    <div className="space-y-6">
      <SettingsSection title={labels.title} description={labels.description}>
        <form className="flex max-w-lg items-end gap-3" onSubmit={grant}>
          <label className="min-w-0 flex-1 space-y-1 text-sm text-zinc-300">
            <span>{copy.accountNumber}</span>
            <Input name="userId" required value={userId} disabled={saving} onChange={(event) => setUserId(event.target.value)} />
          </label>
          <Button type="submit" disabled={saving || !userId.trim()}>{labels.grant}</Button>
        </form>
        <AdminUpdateStatus status={status} refresh={refresh} />
      </SettingsSection>
      <SettingsSection title={labels.list}>
        <AdminLoadState state={state} refresh={refresh}>
          {({ entitlements }) => entitlements.length ? (
            <AdminTable title={labels.list} headers={[
              copy.accountNumber, labels.status, labels.plan, labels.access, labels.updatedAt, copy.users.manageAccess,
            ]}>
              {entitlements.map((row) => {
                // sharedRelay is the effective access computed by the host (active or trial records only).
                const inheritedAccess = row.sharedRelay && row.wildcard;
                let access = labels.disabled;
                if (row.sharedRelay) access = row.wildcard ? labels.allAccess : labels.enabled;
                else if (row.status === 'expired' || row.status === 'revoked') {
                  access = row.wildcard ? labels.inactiveFullAccess : labels.inactive;
                }
                return (
                  <tr key={row.userId}>
                    <AdminAccountCell accountId={row.userId} />
                    <td>{labels.statuses[row.status]}</td>
                    <td>{Object.hasOwn(plans, row.plan) ? plans[row.plan] : row.plan}</td>
                    <td className="max-w-xs">{access}</td>
                    <td>{formatDateTime(row.updatedAt, language)}</td>
                    <td>
                      {!inheritedAccess && (
                        <Button variant="secondary" size="sm" disabled={saving}
                          onClick={() => { void update({ kind: 'access', userId: row.userId, enabled: !row.sharedRelay }); }}>
                          {row.sharedRelay ? labels.revoke : labels.grant}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </AdminTable>
          ) : <p className="text-sm text-zinc-400">{labels.empty}</p>}
        </AdminLoadState>
      </SettingsSection>
    </div>
  );
}
