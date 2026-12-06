import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { MailboxForwardCard, MailboxForwardSaveResult } from '@shared/contract/mailboxForward';
import ipcService from '../../../../services/ipcService';
import { useI18n } from '../../../../hooks/useI18n';
import { useMailboxForwardExpertOptions } from '../../../../hooks/useMailboxForwardExpertOptions';
import { Button, IconButton, Input, Select, Toggle } from '../../../primitives';

const ADDRESS_PATTERN = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** "Hand mail sent to this address to an expert" on the direct mailbox card. Saves on every change. */
export function MailboxForwardSection(props: { connected: boolean }) {
  const { t } = useI18n();
  const copy = t.settings.mailboxConnector.forward;
  const roleOptions = useMailboxForwardExpertOptions(props.connected);
  const [state, setState] = useState<MailboxForwardCard | null>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<'invalidSender' | 'saveFailed' | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void ipcService.invokeDomain<MailboxForwardCard>(IPC_DOMAINS.CONNECTOR, 'mailboxForwardGet')
      .then((loaded) => {
        if (!cancelled && Array.isArray(loaded?.allowedSenders)) setState(loaded);
      })
      .catch(() => {
        if (!cancelled) setProblem('saveFailed');
      });
    return () => {
      cancelled = true;
    };
  }, [props.connected]);

  if (!state) return null;
  const current = state;

  async function save(next: MailboxForwardCard) {
    setBusy(true);
    setProblem(null);
    try {
      const result = await ipcService.invokeDomain<MailboxForwardSaveResult>(IPC_DOMAINS.CONNECTOR, 'mailboxForwardSave', {
        enabled: next.enabled,
        allowedSenders: next.allowedSenders,
        defaultRoleId: next.defaultRoleId ?? '',
        replyWithResult: next.replyWithResult,
      });
      if (result?.ok) setState(result.state);
      else setProblem('saveFailed');
    } catch {
      setProblem('saveFailed');
    } finally {
      setBusy(false);
    }
  }

  function addSender() {
    const address = draft.trim().toLowerCase();
    if (!ADDRESS_PATTERN.test(address)) {
      setProblem('invalidSender');
      return;
    }
    setDraft('');
    if (current.allowedSenders.includes(address)) return;
    void save({ ...current, allowedSenders: [...current.allowedSenders, address] });
  }

  const selectedExpert = current.defaultRoleId ?? '';
  const expert = roleOptions.find((option) => option.value === selectedExpert)?.label ?? copy.expertNameUnavailable;
  const replyOptions = roleOptions.filter(({ value }) => !value || current.sendCapableRoleIds.includes(value));
  const warnAboutReply = current.enabled && current.replyWithResult && Boolean(selectedExpert)
    && !current.sendCapableRoleIds.includes(selectedExpert);

  return (
    <div className="mt-4 border-t border-zinc-800 pt-3" data-testid="mailbox-forward">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-zinc-200">{copy.title}</span>
        <Toggle
          checked={current.enabled}
          disabled={busy || (!props.connected && !current.enabled)}
          aria-label={copy.title}
          onChange={(enabled) => void save({ ...current, enabled })}
        />
      </div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">{copy.lead}</p>
      {!props.connected && <p className="mt-2 text-xs text-zinc-500">{copy.needsMailbox}</p>}
      {current.enabled && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-zinc-400">{copy.howTo}</p>
          <p className="text-xs text-zinc-400">{copy.toOrCc}</p>
          <div>
            <span className="mb-1 block text-xs text-zinc-400">{copy.allowedSenders}</span>
            <ul className="space-y-1" data-testid="mailbox-forward-senders">
              {current.allowedSenders.map((address) => (
                <li key={address} className="flex items-center justify-between gap-2 text-xs text-zinc-200">
                  <span className="truncate">{address}</span>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    icon={<X className="h-3 w-3" />}
                    aria-label={copy.removeSender.replace('{address}', address)}
                    disabled={busy}
                    onClick={() => void save({
                      ...current,
                      allowedSenders: current.allowedSenders.filter((item) => item !== address),
                    })}
                  />
                </li>
              ))}
            </ul>
            <div className="mt-2 flex gap-2">
              <Input
                type="email"
                inputSize="sm"
                aria-label={copy.addSenderLabel}
                placeholder={copy.addSenderLabel}
                data-testid="mailbox-forward-sender-input"
                value={draft}
                disabled={busy}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setProblem(null);
                }}
              />
              <Button size="sm" variant="secondary" type="button" disabled={busy || !draft.trim()} onClick={addSender}>
                {copy.addSender}
              </Button>
            </div>
          </div>
          <label className="block text-xs text-zinc-400">
            <span className="mb-1 block">{copy.defaultExpert}</span>
            <Select
              selectSize="sm"
              data-testid="mailbox-forward-default-expert"
              value={selectedExpert}
              disabled={busy}
              options={roleOptions}
              onChange={(event) => void save({ ...current, defaultRoleId: event.target.value || null })}
            />
          </label>
          <div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-zinc-300">{copy.replyWithResult}</span>
              <Toggle
                checked={current.replyWithResult}
                disabled={busy}
                aria-label={copy.replyWithResult}
                onChange={(replyWithResult) => void save({ ...current, replyWithResult })}
              />
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">{copy.replyWithResultHint}</p>
            {warnAboutReply && (
              <div className="mt-2 space-y-2">
                <p role="status" className="text-xs text-badge-warning">{copy.replyExpertWarning.replace('{expert}', () => expert)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={copy.switchReplyExpert}
                    selectSize="sm"
                    fullWidth={false}
                    value=""
                    disabled={busy}
                    options={[{ value: '', label: copy.switchReplyExpert, disabled: true },
                      ...replyOptions.map((option) => ({ ...option, value: `role:${option.value}` }))]}
                    onChange={(event) => void save({ ...current, defaultRoleId: event.target.value.slice('role:'.length) || null })}
                  />
                  <Button size="sm" variant="secondary" type="button" disabled={busy}
                    onClick={() => void save({ ...current, replyWithResult: false })}>
                    {copy.turnOffReplies}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {problem && <p className="mt-2 text-xs text-zinc-200" data-testid="mailbox-forward-problem">{copy[problem]}</p>}
    </div>
  );
}
