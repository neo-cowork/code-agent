import { useI18n } from '../../../../hooks/useI18n';
import { formatDateTime } from '../../../../utils/formatDateTime';
import { AdminAccountCell, AdminTable } from './AdminSettingsView';
import { AdminSessionLink, AdminFeedbackText } from './AdminTelemetryCells';
import { AdminTelemetryList } from './AdminTelemetryList';
import { loadAdminFeedback } from './adminSettingsRequests';

export function AdminFeedback() {
  const { t, language } = useI18n();
  const copy = t.settings.admin.telemetry;
  const title = t.settings.tabs.adminFeedback;
  return (
    <AdminTelemetryList title={title} load={loadAdminFeedback}>
      {({ rows }, open) => rows.length > 0 ? (
        <AdminTable title={title} className="[&_th]:whitespace-nowrap" headers={[copy.uploaded, t.settings.admin.accountNumber, copy.comment, <span className="sr-only">{copy.view}</span>]}>
          {rows.map((row) => {
            const sessionId = row.session_id;
            const openSession = sessionId ? () => open(sessionId) : undefined;
            return (
              <tr key={row.id} onClick={openSession} className={openSession ? 'cursor-pointer hover:bg-zinc-900' : undefined}>
                <td className="whitespace-nowrap">{formatDateTime(row.uploaded_at, language)}</td>
                {row.user_id ? <AdminAccountCell accountId={row.user_id} /> : <td>—</td>}
                <td className="w-full"><AdminFeedbackText item={row} /></td>
                <td>{openSession ? <AdminSessionLink open={openSession} /> : '—'}</td>
              </tr>
            );
          })}
        </AdminTable>
      ) : <p className="text-sm text-zinc-400">{copy.feedbackEmpty}</p>}
    </AdminTelemetryList>
  );
}
