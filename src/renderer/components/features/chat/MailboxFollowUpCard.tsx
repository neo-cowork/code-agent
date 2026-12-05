import { useEffect, useState } from 'react';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import {
  isMailboxFollowUpDate,
  type MailboxFollowUpReceipt,
  type MailboxFollowUpView,
} from '@shared/contract/mailboxFollowUp';
import type { Message } from '@shared/contract';
import { useI18n } from '../../../hooks/useI18n';
import { mailboxFollowUpCopy } from '../../../i18n/mailboxFollowUp';
import ipcService from '../../../services/ipcService';
import { Button, Input } from '../../primitives';

export function MailboxFollowUpCard({ receipt, sessionId }: {
  receipt: MailboxFollowUpReceipt;
  sessionId: string;
}) {
  const { language } = useI18n();
  const copy = mailboxFollowUpCopy[language === 'en' ? 'en' : 'zh'];
  const [item, setItem] = useState<MailboxFollowUpView | null>();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { id, kind } = receipt;

  useEffect(() => {
    if (kind !== 'tracking') return;
    let current = true;
    let closed = false;
    void ipcService.invokeDomain<MailboxFollowUpView | null>(IPC_DOMAINS.CONNECTOR, 'mailboxFollowUpGet', { id, sessionId })
      .then((result) => {
        if (current) setItem(result && closed ? { ...result, status: 'closed' } : result);
      }, () => {
        if (current) setItem(null);
      });
    const unsubscribe = ipcService.on(
      IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE,
      (payload: { sessionId?: string; message?: Message }) => {
        const marker = payload.message?.metadata?.mailboxFollowUp;
        if (payload.sessionId !== sessionId || marker?.id !== id || marker.kind !== 'reply') return;
        closed = true;
        setItem((previous) => previous && { ...previous, status: 'closed' });
        setDraft(null);
        setSaveFailed(false);
      },
    );
    return () => {
      current = false;
      unsubscribe?.();
    };
  }, [attempt, id, kind, sessionId]);

  async function update(action: 'mailboxFollowUpChangeDate' | 'mailboxFollowUpStop', dueDate?: string) {
    setBusy(true);
    setSaveFailed(false);
    try {
      const result = await ipcService.invokeDomain<MailboxFollowUpView | null>(IPC_DOMAINS.CONNECTOR, action, { id, sessionId, dueDate });
      if (!result) {
        setSaveFailed(true);
        return;
      }
      setItem((previous) => previous?.status === 'closed' ? previous : result);
      setDraft(null);
    } catch {
      setSaveFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (kind === 'reply') return <p data-testid="mailbox-follow-up-reply">{copy.reply}</p>;
  // Keep the virtualized entry measurable while its follow-up data loads.
  if (item === undefined) return <div className="min-h-24" aria-busy="true" />;
  if (item === null) {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2">
        <p>{copy.loadFailed}</p>
        <Button size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>{copy.retry}</Button>
      </div>
    );
  }
  const summary = item.status === 'closed' ? copy.closed
    : item.status === 'deleted' ? copy.stopped
      : item.dueDate ? copy.tracking : copy.noDate;
  return (
    <section aria-label={copy.title} data-testid="mailbox-follow-up-card"
      className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p>{summary}</p>
      <dl className="space-y-1 [overflow-wrap:anywhere]">
        {item.counterparty && <div><dt className="inline text-muted-foreground">{copy.who} </dt><dd className="inline" dir="auto">{item.counterparty}</dd></div>}
        {item.promise && <div><dt className="inline text-muted-foreground">{copy.promise} </dt><dd className="inline" dir="auto">{item.promise}</dd></div>}
        {item.dueDate && <div><dt className="inline text-muted-foreground">{copy.dueDate} </dt><dd className="inline"><time dateTime={item.dueDate}>{item.dueDate}</time></dd></div>}
      </dl>
      {item.status === 'open' && (
        <div className="flex flex-wrap items-center gap-2">
          {draft === null ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDraft(item.dueDate ?? '')}>
              {item.dueDate ? copy.changeDate : copy.setDate}
            </Button>
          ) : (
            <>
              <Input type="date" inputSize="sm" className="w-auto" aria-label={copy.dueDate}
                value={draft} disabled={busy} onChange={(event) => setDraft(event.target.value)} />
              <Button size="sm" variant="secondary" disabled={busy || !isMailboxFollowUpDate(draft)}
                onClick={() => void update('mailboxFollowUpChangeDate', draft)}>{copy.save}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>{copy.cancel}</Button>
            </>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update('mailboxFollowUpStop')}>{copy.stop}</Button>
        </div>
      )}
      {saveFailed && <p role="status">{copy.saveFailed}</p>}
    </section>
  );
}
