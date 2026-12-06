import type { AdminErrorsData } from '@shared/ipc/schemas/adminTelemetry';
import { useI18n } from '../../../../hooks/useI18n';
import { AdminTable } from './AdminSettingsView';
import { AdminSessionTable } from './AdminSessions';
import { AdminTelemetryList } from './AdminTelemetryList';
import { loadAdminErrors } from './adminSettingsRequests';

export function AdminErrors() {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const title = t.settings.tabs.adminErrors;
  return (
    <AdminTelemetryList title={title} load={loadAdminErrors}>
      {({ rows, rollup }, open) => (
        <>
          <ErrorRollup rollup={rollup} />
          {rows.length > 0
            ? <AdminSessionTable title={title} rows={rows} open={open} errorsOnly />
            : <p className="text-sm text-zinc-400">{copy.errorsEmpty}</p>}
        </>
      )}
    </AdminTelemetryList>
  );
}

function ErrorRollup({ rollup }: { rollup: AdminErrorsData['rollup'] }) {
  const { t, language } = useI18n();
  const copy = t.settings.admin.telemetry;
  const sessions = rollup.days.reduce((total, day) => total + day.sessions, 0);
  const errorSessions = rollup.days.reduce((total, day) => total + day.errorSessions, 0);
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
  const rate = (errors: number, total: number) => total > 0 ? percent.format(errors / total) : '—';
  return (
    <section aria-label={copy.errorSummary} className="space-y-3">
      <h3 className="text-sm font-semibold text-zinc-200">{copy.errorSummary}</h3>
      {rollup.partial && <p role="status" className="text-sm text-zinc-400">{copy.rollupPartial}</p>}
      <dl className="grid grid-cols-3 gap-3">
        {[
          [copy.allSessions, sessions.toLocaleString(language)],
          [copy.failedSessions, errorSessions.toLocaleString(language)],
          [copy.errorRate, rate(errorSessions, sessions)],
        ].map(([label, value]) => (
          <div key={label} className="space-y-1 rounded-lg border border-zinc-800 px-3 py-2">
            <dt className="text-xs text-zinc-400">{label}</dt>
            <dd className="text-lg tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <details className="text-sm text-zinc-300">
        <summary className="cursor-pointer py-2">{copy.dailyTrend}</summary>
        <AdminTable title={copy.dailyTrend} headers={[copy.day, copy.allSessions, copy.failedSessions, copy.errors, copy.errorRate]}>
          {[...rollup.days].reverse().map((point) => (
            <tr key={point.day}>
              <td>{point.day}</td>
              <td>{point.sessions.toLocaleString(language)}</td>
              <td>{point.errorSessions.toLocaleString(language)}</td>
              <td>{point.errors.toLocaleString(language)}</td>
              <td>{rate(point.errorSessions, point.sessions)}</td>
            </tr>
          ))}
        </AdminTable>
      </details>
    </section>
  );
}
