import { JEV_JUDGE_WINDOW_DAYS, formatCalls, formatCostUsd } from '../../../../../../admin-console/lib/jevJudgeUsage';
import type { AdminUsersData } from '@shared/ipc/schemas/adminSettings';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate } from '../../../../i18n/interpolate';
import { SettingsSection } from '../SettingsLayout';
import { AdminRetry, AdminTable } from './AdminSettingsView';

export function CloudEvaluatorUsage({ usage, refresh }: { usage: AdminUsersData['usage']; refresh: () => void }) {
  const { t } = useI18n();
  const copy = t.settings.admin.usage;
  const window = { days: JEV_JUDGE_WINDOW_DAYS };

  return (
    <SettingsSection title={copy.title}>
      {usage.status === 'unavailable' ? (
        <AdminRetry message={copy.unavailable} retry={refresh} />
      ) : usage.rows.length === 0 ? (
        <p className="text-sm text-zinc-400">{interpolate(copy.empty, window)}</p>
      ) : (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3">
              <dt className="text-xs text-zinc-400">{copy.todayCalls}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-zinc-100">{formatCalls(usage.today.calls)}</dd>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3">
              <dt className="text-xs text-zinc-400">{copy.todayCost}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-zinc-100">{formatCostUsd(usage.today.costUsd)}</dd>
            </div>
          </dl>
          <p className="text-xs text-zinc-400">{interpolate(copy.daily, window)}</p>
          <AdminTable className="max-h-52" title={interpolate(copy.daily, window)}
            headers={[copy.day, copy.calls, copy.cost, copy.activeUsers]}>
            {usage.rows.map((row) => (
              <tr key={row.day}>
                <td>{row.day.slice(0, 10)}</td>
                <td>{formatCalls(row.total_calls)}</td>
                <td>{formatCostUsd(row.total_est_cost_usd)}</td>
                <td>{formatCalls(row.active_users)}</td>
              </tr>
            ))}
          </AdminTable>
        </div>
      )}
    </SettingsSection>
  );
}
