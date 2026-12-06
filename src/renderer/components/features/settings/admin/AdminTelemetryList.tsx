import { useCallback, useState, type ReactNode } from 'react';
import { ADMIN_TELEMETRY_PAGE_SIZE } from '@shared/ipc/schemas/adminTelemetry';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate } from '../../../../i18n/interpolate';
import { Button } from '../../../primitives';
import { AdminSessionDetail } from './AdminSessionDetail';
import { AdminLoadState, useAdminSettingsData } from './AdminSettingsView';

type PageData = { total: number };
type PageProps<Data extends PageData> = {
  load: (page: number) => Promise<Data>;
  children: (data: Data, open: (id: string) => void) => ReactNode;
};

export function AdminTelemetryList<Data extends PageData>({
  load, children, title, aboveList,
}: PageProps<Data> & { title: string; aboveList?: (open: (id: string) => void) => ReactNode }) {
  const [page, setPage] = useState(1);
  const [sessionId, setSessionId] = useState<string | null>(null);
  if (sessionId !== null) {
    return <AdminSessionDetail id={sessionId} listTitle={title} onBack={() => setSessionId(null)} />;
  }
  return (
    <div className="space-y-4">
      {aboveList?.(setSessionId)}
      <AdminTelemetryPage key={page} page={page} setPage={setPage} open={setSessionId} load={load}>
        {children}
      </AdminTelemetryPage>
    </div>
  );
}

function AdminTelemetryPage<Data extends PageData>({
  load, children, page, setPage, open,
}: PageProps<Data> & { page: number; setPage: (page: number) => void; open: (id: string) => void }) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const loadPage = useCallback(() => load(page), [load, page]);
  const { state, refresh } = useAdminSettingsData(loadPage);

  return (
    <AdminLoadState state={state} refresh={refresh}>
      {(data) => {
        const pages = Math.max(1, Math.ceil(data.total / ADMIN_TELEMETRY_PAGE_SIZE));
        return (
          <div className="space-y-4">
            {(data.total > 0 || page > 1) && (
              <div role="group" aria-label={copy.pagination} className="flex flex-wrap items-center gap-3">
                <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  {copy.previous}
                </Button>
                <span role="status" className="text-sm tabular-nums text-zinc-300">
                  {interpolate(copy.page, { page, total: pages })}
                </span>
                <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                  {copy.next}
                </Button>
              </div>
            )}
            {children(data, open)}
          </div>
        );
      }}
    </AdminLoadState>
  );
}
