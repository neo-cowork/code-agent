import { useId, useState } from 'react';
import { getModelDisplayLabel } from '@shared/constants';
import type { AdminSessionsData } from '@shared/ipc/schemas/adminTelemetry';
import { useI18n } from '../../../../hooks/useI18n';
import { formatDateTime } from '../../../../utils/formatDateTime';
import { Button, Input } from '../../../primitives';
import { AdminAccountCell, AdminTable } from './AdminSettingsView';
import { AdminSessionLink, AdminSessionStatus, formatAdminTelemetryCost } from './AdminTelemetryCells';
import { AdminTelemetryList } from './AdminTelemetryList';
import { loadAdminSessions } from './adminSettingsRequests';

export function AdminSessions() {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const title = t.settings.tabs.adminSessions;
  return (
    <AdminTelemetryList title={title} load={loadAdminSessions} aboveList={(open) => <OpenSessionForm open={open} />}>
      {({ rows }, open) => rows.length > 0
        ? <AdminSessionTable title={title} rows={rows} open={open} />
        : <p className="text-sm text-zinc-400">{copy.sessionsEmpty}</p>}
    </AdminTelemetryList>
  );
}

function OpenSessionForm({ open }: { open: (id: string) => void }) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const inputId = useId();
  const [id, setId] = useState('');
  const sessionId = id.trim();

  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (sessionId) open(sessionId);
    }}>
      <label htmlFor={inputId} className="block text-sm text-zinc-300">{copy.sessionLookupLabel}</label>
      <div className="flex max-w-md items-center gap-2">
        <Input id={inputId} value={id} onChange={(event) => setId(event.target.value)} autoComplete="off" spellCheck={false} />
        <Button type="submit" variant="secondary" disabled={!sessionId}>{copy.openSession}</Button>
      </div>
    </form>
  );
}

export function AdminSessionTable({ title, rows, open, errorsOnly = false }: {
  title: string;
  rows: AdminSessionsData['rows'];
  open: (id: string) => void;
  errorsOnly?: boolean;
}) {
  const { t, language } = useI18n();
  const copy = t.settings.admin.telemetry;
  const headers = [copy.uploaded, t.settings.admin.accountNumber, copy.status, copy.errors];
  if (!errorsOnly) headers.push(copy.model, copy.tokens, copy.cost);

  return (
    <AdminTable title={title} headers={[...headers, <span className="sr-only">{copy.view}</span>]}>
      {rows.map((row) => {
        const openSession = () => open(row.id);
        return (
          <tr key={row.id} onClick={openSession} className="cursor-pointer hover:bg-zinc-900">
            <td className="whitespace-nowrap">{formatDateTime(row.uploaded_at, language)}</td>
            {row.user_id ? <AdminAccountCell accountId={row.user_id} /> : <td>—</td>}
            <td><AdminSessionStatus status={row.status} /></td>
            <td>{row.total_errors ?? '—'}</td>
            {!errorsOnly && (
              <>
                <td>{row.model_name ? getModelDisplayLabel(row.model_name) : '—'}</td>
                <td>{row.total_tokens?.toLocaleString(language) ?? '—'}</td>
                <td>{formatAdminTelemetryCost(row.estimated_cost)}</td>
              </>
            )}
            <td><AdminSessionLink open={openSession} /></td>
          </tr>
        );
      })}
    </AdminTable>
  );
}
