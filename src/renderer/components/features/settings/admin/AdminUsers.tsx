import { useState } from 'react';
import { formatCalls, formatCostUsd } from '../../../../../../admin-console/lib/jevJudgeUsage';
import type { AdminUsersData } from '@shared/ipc/schemas/adminSettings';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate } from '../../../../i18n/interpolate';
import { Button, Input } from '../../../primitives';
import { SettingsSection } from '../SettingsLayout';
import { AdminLoadState, AdminRetry, AdminTable, useAdminSettingsData } from './AdminSettingsView';
import { CloudEvaluatorUsage } from './CloudEvaluatorUsage';
import { loadAdminUsers } from './adminSettingsRequests';

function shortUserId(userId: string) {
  return `${userId.slice(0, 8)}…${userId.slice(-4)}`;
}

function QualityCell({ value, turnsLabel }: { value: AdminUsersData['users'][number]['signal']; turnsLabel: string }) {
  if (!value) return <td>—</td>;
  return (
    <td>
      {value.rate === null ? '—' : `${(value.rate * 100).toFixed(0)}%`}
      <span className="block text-xs text-zinc-400">{interpolate(turnsLabel, { count: value.turns })}</span>
    </td>
  );
}

export function AdminUsers({ onManageAccess }: { onManageAccess: (userId: string) => void }) {
  const { t, language } = useI18n();
  const copy = t.settings.admin;
  const { state, refresh } = useAdminSettingsData(loadAdminUsers);
  const [filter, setFilter] = useState('');

  return (
    <div className="space-y-6">
      <AdminLoadState state={state} refresh={refresh}>
        {({ users, qualityStatus, usage }) => {
          const query = filter.trim().toLowerCase();
          const matching = users.filter(({ userId }) => userId.toLowerCase().includes(query));
          return (
            <>
              <CloudEvaluatorUsage usage={usage} refresh={refresh} />
              <SettingsSection
                title={copy.users.title}
                actions={<Button variant="secondary" size="sm" onClick={refresh}>{copy.refresh}</Button>}
              >
                {qualityStatus === 'unavailable' && <AdminRetry message={copy.users.qualityError} retry={refresh} />}
                {qualityStatus === 'partial' && <p role="status" className="text-sm text-zinc-400">{copy.users.qualityPartial}</p>}
                {users.length > 0 && (
                  <Input type="search" inputSize="sm" className="max-w-72" aria-label={copy.users.filter}
                    placeholder={copy.users.filter} value={filter} onChange={(event) => setFilter(event.target.value)} />
                )}
                {matching.length ? (
                  <AdminTable title={copy.users.title} headers={[
                    copy.userId, copy.users.sessions, copy.users.errors, copy.users.tokens, copy.users.cost, copy.users.tools,
                    <>{copy.users.signalRate}<span className="block text-zinc-400">{copy.users.qualityWindow}</span></>,
                    <>{copy.users.sampleRate}<span className="block text-zinc-400">{copy.users.qualityWindow}</span></>,
                    copy.users.lastSeen, copy.users.manageAccess,
                  ]}>
                    {matching.map((row) => (
                      <tr key={row.userId}>
                        <td title={row.userId} className="whitespace-nowrap">{shortUserId(row.userId)}</td>
                        <td>{formatCalls(row.sessions)}</td>
                        <td>{formatCalls(row.errors)}</td>
                        <td>{formatCalls(row.tokens)}</td>
                        <td>{formatCostUsd(row.cost)}</td>
                        <td>{formatCalls(row.toolCalls)}</td>
                        <QualityCell value={row.signal} turnsLabel={copy.users.turns} />
                        <QualityCell value={row.sample} turnsLabel={copy.users.turns} />
                        <td>{new Date(row.lastSeen).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' })}</td>
                        <td><Button variant="secondary" size="sm" className="whitespace-nowrap"
                          onClick={() => onManageAccess(row.userId)}>{copy.users.manageAccess}</Button></td>
                      </tr>
                    ))}
                  </AdminTable>
                ) : (
                  <p className="text-sm text-zinc-400">{users.length ? copy.users.noMatches : copy.users.empty}</p>
                )}
              </SettingsSection>
            </>
          );
        }}
      </AdminLoadState>
    </div>
  );
}
