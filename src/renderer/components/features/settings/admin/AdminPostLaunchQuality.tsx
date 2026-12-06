import { ADMIN_QUALITY_DIMENSIONS, ADMIN_QUALITY_WINDOW_DAYS } from '@shared/ipc/schemas/adminTelemetry';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate } from '../../../../i18n/interpolate';
import { AdminLoadState, AdminTable, useAdminSettingsData } from './AdminSettingsView';
import { loadAdminPostLaunchQuality } from './adminSettingsRequests';

const LOW_PASS_RATE = 0.8;

export function AdminPostLaunchQuality() {
  const { t, language } = useI18n();
  const telemetry = t.settings.admin.telemetry;
  const copy = telemetry.weeklyQuality;
  const { state, refresh } = useAdminSettingsData(loadAdminPostLaunchQuality);
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' });
  const percent = new Intl.NumberFormat(language, { style: 'percent' });

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">{interpolate(copy.description, {
        days: ADMIN_QUALITY_WINDOW_DAYS,
        threshold: percent.format(LOW_PASS_RATE),
      })}</p>
      <AdminLoadState state={state} refresh={refresh}>
        {({ buckets, partial }) => (
          <>
            {partial && <p role="status" className="text-sm text-badge-warning">{copy.partial}</p>}
            {buckets.length === 0 ? (
              <p className="text-sm text-zinc-400">{copy.empty}</p>
            ) : (
              <AdminTable title={t.settings.tabs.adminQuality} headers={[
                copy.week,
                ...ADMIN_QUALITY_DIMENSIONS.map((dimension) => telemetry.dimensions[`dim_${dimension}`]),
              ]}>
                {buckets.map((bucket) => (
                  <tr key={bucket.key}>
                    <th scope="row" className="px-3 py-2 text-left align-top font-normal">
                      <span className="block whitespace-nowrap">{date.format(new Date(bucket.weekStart))}</span>
                      <span className="block text-xs text-zinc-300">{copy[bucket.sampledBy]}</span>
                      <span className="block break-all text-xs text-zinc-400">{interpolate(copy.versions, {
                        app: bucket.appVersion ?? '—',
                        prompt: bucket.promptVersion ?? '—',
                      })}</span>
                      <span className="block break-all text-xs text-zinc-400">{bucket.judgeVersion} · {bucket.rubricVersion}</span>
                    </th>
                    {ADMIN_QUALITY_DIMENSIONS.map((dimension) => {
                      const { passed, judged, rate } = bucket.dims[dimension];
                      const low = rate !== null && rate < LOW_PASS_RATE;
                      return (
                        <td key={dimension} className="whitespace-nowrap align-top tabular-nums">
                          {rate === null ? '—' : (
                            <>
                              <span className={low ? 'font-semibold text-badge-danger' : undefined}>{percent.format(rate)}</span>
                              {low && <span className="sr-only"> {copy.lowRate}</span>}
                              <span className="block text-xs text-zinc-400">{passed.toLocaleString(language)}/{judged.toLocaleString(language)}</span>
                            </>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </AdminTable>
            )}
          </>
        )}
      </AdminLoadState>
    </div>
  );
}
