import { useEffect, useState } from 'react';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import {
  isMailboxFollowUpDate,
  type MailboxFollowUpReceipt,
  type MailboxFollowUpView,
} from '@shared/contract/mailboxFollowUp';
import { formatMailboxFollowUpDue, mailboxFollowUpDueTitle } from '@shared/i18n/mailboxFollowUp';
import type { Message } from '@shared/contract';
import { useI18n } from '../../../hooks/useI18n';
import { mailboxFollowUpCopy } from '../../../i18n/mailboxFollowUp';
import ipcService from '../../../services/ipcService';
import { Button, Input, Textarea } from '../../primitives';

const followUpUpdates = new EventTarget();
type FollowUpUpdate = CustomEvent<{ id: string; sessionId: string; item: MailboxFollowUpView }>;

export function MailboxFollowUpCard({ receipt, sessionId }: {
  receipt: MailboxFollowUpReceipt;
  sessionId: string;
}) {
  const { language } = useI18n();
  const locale = language === 'en' ? 'en' : 'zh';
  const copy = mailboxFollowUpCopy[locale];
  const [item, setItem] = useState<MailboxFollowUpView | null>();
  const [draft, setDraft] = useState<string | null>(null);
  const [nudgeEdit, setNudgeEdit] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed'>();
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { id, kind } = receipt;

  useEffect(() => {
    if (kind === 'reply') return;
    let current = true;
    let closed = false;
    let reminded = false;
    let updated = false;
    void ipcService.invokeDomain<MailboxFollowUpView | null>(IPC_DOMAINS.CONNECTOR, 'mailboxFollowUpGet', { id, sessionId })
      .then((result) => {
        if (current && !updated) setItem(result && {
          ...result,
          status: closed ? 'closed' : result.status,
          reminded: reminded || result.reminded,
        });
      }, () => {
        if (current && !updated) setItem(null);
      });
    const receiveUpdate = (event: Event) => {
      const { detail } = event as FollowUpUpdate;
      if (detail.id !== id || detail.sessionId !== sessionId || (closed && detail.item.status === 'open')) return;
      updated = true;
      closed = detail.item.status === 'closed';
      reminded ||= detail.item.reminded;
      setItem({ ...detail.item, reminded });
      setDraft(null);
      setNudgeEdit(null);
      setSaveFailed(false);
      setSendFailed(false);
    };
    followUpUpdates.addEventListener('update', receiveUpdate);
    const unsubscribe = ipcService.on(
      IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE,
      (payload: { sessionId?: string; message?: Message }) => {
        const marker = payload.message?.metadata?.mailboxFollowUp;
        if (payload.sessionId !== sessionId || marker?.id !== id) return;
        if (marker.kind === 'reply') {
          closed = true;
          setItem((previous) => previous && { ...previous, status: 'closed' });
        } else if (marker.kind === 'due') {
          reminded = true;
          setItem((previous) => previous && { ...previous, reminded: true });
        } else {
          return;
        }
        setDraft(null);
        setNudgeEdit(null);
        setSaveFailed(false);
        setSendFailed(false);
      },
    );
    return () => {
      current = false;
      followUpUpdates.removeEventListener('update', receiveUpdate);
      unsubscribe?.();
    };
  }, [attempt, id, kind, sessionId]);

  async function update(action: 'mailboxFollowUpChangeDate' | 'mailboxFollowUpStop' | 'mailboxFollowUpReceived', dueDate?: string) {
    setBusy(true);
    setSaveFailed(false);
    try {
      const result = await ipcService.invokeDomain<MailboxFollowUpView | null>(IPC_DOMAINS.CONNECTOR, action, { id, sessionId, dueDate });
      if (!result || (action === 'mailboxFollowUpReceived' && result.status === 'open')) {
        setSaveFailed(true);
        return;
      }
      followUpUpdates.dispatchEvent(new CustomEvent('update', { detail: { id, sessionId, item: result } }));
    } catch {
      setSaveFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function sendNudge(content?: string) {
    setBusy(true);
    setSendFailed(false);
    try {
      const result = await ipcService.invokeDomain<MailboxFollowUpView | null>(
        IPC_DOMAINS.CONNECTOR,
        'mailboxFollowUpSend',
        { id, sessionId, ...(content !== undefined ? { content } : {}) },
      );
      if (!result?.nudgeSent) {
        setSendFailed(true);
        return;
      }
      followUpUpdates.dispatchEvent(new CustomEvent('update', { detail: { id, sessionId, item: result } }));
      setNudgeEdit(null);
    } catch {
      setSendFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function copyNudge(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('copyFailed');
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
  if (kind === 'due') {
    const nudgeDraft = item.nudgeDraft;
    return (
      <section aria-label={mailboxFollowUpDueTitle[locale]} data-testid="mailbox-follow-up-due"
        className="space-y-2 rounded-lg border border-border p-3 text-sm">
        {item.status === 'closed' && <p>{copy.markedReceived}</p>}
        {item.status === 'deleted' && <p>{copy.stopped}</p>}
        {item.status === 'open' && (
          <>
            <p>{item.dueDate && formatMailboxFollowUpDue(locale, { ...item, dueDate: item.dueDate })}</p>
            {item.expertCannotSend && <p data-testid="mailbox-follow-up-expert-cannot-send">{copy.expertCannotSend}</p>}
            {item.nudgeSent && <p data-testid="mailbox-follow-up-sent">{copy.sent}</p>}
            {nudgeEdit !== null ? (
              <Textarea aria-label={copy.edit} data-testid="mailbox-follow-up-edit-body" value={nudgeEdit}
                disabled={busy} onChange={(event) => setNudgeEdit(event.target.value)} />
            ) : nudgeDraft ? (
              <div data-testid="mailbox-follow-up-draft" dir="auto"
                className="whitespace-pre-wrap rounded-md bg-muted p-3 [overflow-wrap:anywhere]">{nudgeDraft}</div>
            ) : <p>{copy.noNudgeDraft}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {item.canSend && nudgeEdit === null && (
                <Button size="sm" variant="primary" disabled={busy} data-testid="mailbox-follow-up-send"
                  onClick={() => void sendNudge()}>{copy.send}</Button>
              )}
              {item.canSend && nudgeEdit !== null && (
                <Button size="sm" variant="primary" disabled={busy || nudgeEdit.trim() === ''}
                  data-testid="mailbox-follow-up-send" onClick={() => void sendNudge(nudgeEdit)}>{copy.send}</Button>
              )}
              {item.canSend && nudgeEdit === null && (
                <Button size="sm" variant="secondary" disabled={busy} data-testid="mailbox-follow-up-edit"
                  onClick={() => setNudgeEdit(nudgeDraft ?? '')}>{copy.edit}</Button>
              )}
              {item.canSend && nudgeEdit !== null && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setNudgeEdit(null)}>{copy.cancel}</Button>
              )}
              {(nudgeEdit ?? nudgeDraft) && (
                <Button size="sm" variant="secondary" onClick={() => void copyNudge(nudgeEdit ?? nudgeDraft ?? '')}>{copy.copy}</Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => void update('mailboxFollowUpReceived')}>{copy.received}</Button>
            </div>
            {copyStatus && <p role="status">{copy[copyStatus]}</p>}
            {saveFailed && <p role="status">{copy.saveFailed}</p>}
            {sendFailed && <p role="status">{copy.sendFailed}</p>}
          </>
        )}
      </section>
    );
  }
  const summary = item.status === 'closed' ? copy.closed
    : item.status === 'deleted' ? copy.stopped
      : item.reminded ? copy.reminded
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
          {!item.reminded && (draft === null ? (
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
          ))}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update('mailboxFollowUpStop')}>{copy.stop}</Button>
        </div>
      )}
      {saveFailed && <p role="status">{copy.saveFailed}</p>}
    </section>
  );
}
