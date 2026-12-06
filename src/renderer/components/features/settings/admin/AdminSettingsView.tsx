import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AdminSettingsUpdate } from '@shared/ipc/schemas/adminSettings';
import { useI18n } from '../../../../hooks/useI18n';
import { Button } from '../../../primitives';
import { saveAdminSettings } from './adminSettingsRequests';

type LoadState<T> = { status: 'loading' | 'failed' } | { status: 'ready'; data: T };

export function useAdminSettingsData<T>(load: () => Promise<T>) {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => {
    setState({ status: 'loading' });
    setRevision((previous) => previous + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void load().then(
      (data) => { if (active) setState({ status: 'ready', data }); },
      () => { if (active) setState({ status: 'failed' }); },
    );
    return () => { active = false; };
  }, [load, revision]);

  return { state, refresh };
}

export function useAdminSettingsUpdate(refresh: () => void) {
  const pending = useRef(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  const update = async (input: AdminSettingsUpdate) => {
    if (pending.current) return false;
    pending.current = true;
    setStatus('saving');
    try {
      await saveAdminSettings(input);
      setStatus('saved');
      refresh();
      return true;
    } catch {
      setStatus('failed');
      return false;
    } finally {
      pending.current = false;
    }
  };

  return { status, update, saving: status === 'saving' };
}

export function AdminLoadState<T>({
  state,
  refresh,
  children,
}: {
  state: LoadState<T>;
  refresh: () => void;
  children: (data: T) => ReactNode;
}) {
  const { t } = useI18n();
  if (state.status === 'ready') return children(state.data);
  if (state.status === 'failed') return <AdminRetry message={t.settings.admin.loadError} retry={refresh} />;
  return <p role="status" className="text-sm text-zinc-400">{t.settings.admin.loading}</p>;
}

export function AdminRetry({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-zinc-700 px-4 py-3">
      <p role="alert" className="text-sm text-zinc-200">{message}</p>
      <Button variant="secondary" size="sm" onClick={retry}>{t.settings.admin.retry}</Button>
    </div>
  );
}

export function AdminUpdateStatus({
  status,
  refresh,
}: {
  status: ReturnType<typeof useAdminSettingsUpdate>['status'];
  refresh: () => void;
}) {
  const { t } = useI18n();
  if (status === 'saved') return <p role="status" className="text-sm text-zinc-300">{t.settings.admin.saved}</p>;
  if (status !== 'failed') return null;
  return (
    <div className="flex items-center gap-3">
      <p role="alert" className="text-sm text-badge-danger">{t.settings.admin.writeError}</p>
      <Button variant="secondary" size="sm" onClick={refresh}>{t.settings.admin.refresh}</Button>
    </div>
  );
}

export function AdminTable({ title, headers, children, className = '' }: {
  title: string;
  headers: ReactNode[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`overflow-auto rounded-lg border border-zinc-800 ${className}`}>
      <table aria-label={title} className="w-full text-sm tabular-nums [&_td]:px-3 [&_td]:py-2 [&_tr]:border-b [&_tr]:border-zinc-800 [&_tbody_tr:last-child]:border-0">
        <thead className="bg-zinc-900 text-xs text-zinc-300">
          <tr>
            {headers.map((label, index) => (
              <th key={index} scope="col" className="px-3 py-2 text-left font-medium">{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function AdminAccountCell({ accountId }: { accountId: string }) {
  return <td className="whitespace-nowrap">{formatAdminAccountReference(accountId)}</td>;
}

export function formatAdminAccountReference(accountId: string): string {
  return `${accountId.slice(0, 8)}…${accountId.slice(-4)}`;
}
