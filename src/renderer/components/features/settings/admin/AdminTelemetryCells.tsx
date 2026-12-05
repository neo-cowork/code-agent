import type { AdminFeedbackData } from '@shared/ipc/schemas/adminTelemetry';
import { useI18n } from '../../../../hooks/useI18n';
import { Button } from '../../../primitives';

export function AdminSessionLink({ open }: { open: () => void }) {
  const { t } = useI18n();
  return (
    <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={(event) => {
      event.stopPropagation();
      open();
    }}>
      {t.settings.admin.telemetry.view}
    </Button>
  );
}

export function AdminSessionStatus({ status }: { status: string | null }) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const label = status && Object.hasOwn(copy.statuses, status)
    ? copy.statuses[status as keyof typeof copy.statuses] : copy.unknown;
  return <span>{label}</span>;
}

export function AdminFeedbackText({ item }: { item: AdminFeedbackData['rows'][number] }) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  return (
    <div className="space-y-1 break-words [overflow-wrap:anywhere]">
      {item.comment && <p>{item.comment}</p>}
      {item.excerpt && (
        <p className="text-zinc-400"><span className="mr-2 font-medium">{copy.response}</span>{item.excerpt}</p>
      )}
      {!item.comment && !item.excerpt && '—'}
    </div>
  );
}

export function formatAdminTelemetryCost(value: number | null): string {
  return value !== null && Number.isFinite(value) ? `$${value.toFixed(4)}` : '—';
}
