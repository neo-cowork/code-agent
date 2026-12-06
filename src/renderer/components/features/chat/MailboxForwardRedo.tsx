import { useEffect, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import type {
  MailboxForwardCard,
  MailboxForwardRedoError,
  MailboxForwardRedoReceipt,
  MailboxForwardRedoResult,
} from '@shared/contract/mailboxForward';
import { useI18n } from '../../../hooks/useI18n';
import { useMailboxForwardExpertOptions } from '../../../hooks/useMailboxForwardExpertOptions';
import ipcService from '../../../services/ipcService';
import { Button, Select } from '../../primitives';

const errorKeys = {
  mail_missing: 'redoMailMissing',
  sender_not_allowed: 'redoSenderNotAllowed',
  expert_cannot_send: 'redoExpertCannotSend',
  already_redone: 'redoAlreadyRedone',
  redo_unavailable: 'redoUnavailable',
} as const satisfies Record<MailboxForwardRedoError, string>;

function readReceipt(sessionId: string, messageId: string) {
  return ipcService.invokeDomain<MailboxForwardRedoReceipt | null>(
    IPC_DOMAINS.CONNECTOR, 'mailboxForwardRedoGet', { sessionId, messageId },
  );
}

export function MailboxForwardRedo({ sessionId, messageId }: { sessionId: string; messageId: string }) {
  const { t } = useI18n();
  const copy = t.settings.mailboxConnector.forward;
  const [open, setOpen] = useState(false);
  const roleOptions = useMailboxForwardExpertOptions(open);
  const [sendCapableRoleIds, setSendCapableRoleIds] = useState<string[]>([]);
  const [roleId, setRoleId] = useState('');
  const [receipt, setReceipt] = useState<MailboxForwardRedoReceipt | null>();
  const [problem, setProblem] = useState<MailboxForwardRedoError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void readReceipt(sessionId, messageId).then(
      (saved) => { if (active) setReceipt(saved ?? null); },
      () => { if (active) { setReceipt(null); setProblem('redo_unavailable'); } },
    );
    return () => { active = false; };
  }, [sessionId, messageId]);

  async function openPicker() {
    setBusy(true);
    setProblem(null);
    try {
      const card = await ipcService.invokeDomain<MailboxForwardCard>(IPC_DOMAINS.CONNECTOR, 'mailboxForwardGet');
      setSendCapableRoleIds(card.sendCapableRoleIds);
      setOpen(true);
    } catch {
      setProblem('redo_unavailable');
    } finally {
      setBusy(false);
    }
  }

  async function redo() {
    setBusy(true);
    setProblem(null);
    try {
      const outcome = await ipcService.invokeDomain<MailboxForwardRedoResult>(IPC_DOMAINS.CONNECTOR, 'mailboxForwardRedo', {
        sessionId, messageId, roleId: roleId || null,
      });
      if (outcome.ok) setReceipt(outcome.receipt);
      else if (outcome.code === 'already_redone') {
        setReceipt(await readReceipt(sessionId, messageId));
        setProblem(outcome.code);
      } else setProblem(outcome.code);
    } catch {
      setProblem('redo_unavailable');
    } finally {
      setBusy(false);
    }
  }

  if (receipt === undefined) return null;
  if (receipt) {
    const expert = roleOptions.find(({ value }) => value === (receipt.roleId ?? ''))?.label ?? copy.expertNameUnavailable;
    return <p role="status">{copy.redoSuccess.replace('{expert}', () => expert)}</p>;
  }

  return (
    <>
      {open ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label={copy.switchReplyExpert} selectSize="sm" fullWidth={false}
            value={roleId} disabled={busy}
            options={roleOptions.filter(({ value }) => !value || sendCapableRoleIds.includes(value))}
            onChange={(event) => setRoleId(event.target.value)} />
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void redo()}>{copy.redoStart}</Button>
        </div>
      ) : (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void openPicker()}>{copy.redo}</Button>
      )}
      {problem && <p role="status">{copy[errorKeys[problem]]}</p>}
    </>
  );
}
