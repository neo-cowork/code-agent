import React, { useEffect, useId, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import { MAILBOX_DIGEST } from '@shared/constants';
import {
  normalizeMailboxDigestEmail,
  normalizeMailboxDigestSubjectPrefix,
} from '@shared/mailboxDigest';
import ipcService from '../../../services/ipcService';
import { useI18n } from '../../../hooks/useI18n';
import { cronMailboxDigest, formatMailboxDigestScope } from '../../../i18n/cronMailboxDigest';
import { FormField } from '../../composites/FormField';
import { Button } from '../../primitives/Button';
import { Input } from '../../primitives/Input';
import type { CronJobDraft } from './types';

interface MailboxCardState {
  configured: boolean;
  connected: boolean;
  needsReconnect: boolean;
  address: string | null;
}

const EMPTY_STATUS: MailboxCardState = {
  configured: false,
  connected: false,
  needsReconnect: false,
  address: null,
};

interface Props {
  draft: CronJobDraft;
  runsOn: CronJobDraft['runsOn'];
  setField: <K extends keyof CronJobDraft>(key: K, value: CronJobDraft[K]) => void;
}

export function CronMailboxDigestFields({ draft, runsOn, setField }: Props) {
  const { language } = useI18n();
  const copy = cronMailboxDigest[language];
  const hintId = useId();
  const isCloud = runsOn === 'cloud';
  const [status, setStatus] = useState<MailboxCardState>(EMPTY_STATUS);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (isCloud || typeof ipcService?.invokeDomain !== 'function') return;
    let cancelled = false;
    setLoadFailed(false);
    Promise.resolve(ipcService.invokeDomain<MailboxCardState>(IPC_DOMAINS.CONNECTOR, 'mailboxGet'))
      .then((remote) => {
        if (cancelled || !remote) return;
        setStatus(remote);
        if (remote.connected && !remote.needsReconnect && remote.address && draft.mailboxDigestEnabled && !draft.mailboxDigestAccountId) {
          setField('mailboxDigestAccountId', remote.address.trim().toLowerCase());
        }
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isCloud, draft.mailboxDigestEnabled, draft.mailboxDigestAccountId, setField]);

  const enabled = Boolean(draft.mailboxDigestEnabled);
  const connected = status.connected && !status.needsReconnect && Boolean(status.address);
  const boundAccount = connected && status.address
    ? status.address.trim().toLowerCase()
    : (draft.mailboxDigestAccountId?.trim().toLowerCase() ?? '');
  const normalizedSender = normalizeMailboxDigestEmail(draft.mailboxDigestSender ?? '');
  const normalizedPrefix = normalizeMailboxDigestSubjectPrefix(draft.mailboxDigestSubjectPrefix ?? '');
  const scopePreview = enabled && boundAccount && normalizedSender && normalizedPrefix
    ? formatMailboxDigestScope(
      { accountId: boundAccount, senderAddress: normalizedSender, subjectPrefix: normalizedPrefix },
      language,
    )
    : null;

  const handleToggle = (checked: boolean) => {
    setField('mailboxDigestEnabled', checked);
    if (checked) {
      if (connected && status.address) {
        setField('mailboxDigestAccountId', status.address.trim().toLowerCase());
      }
    } else {
      setField('mailboxDigestAccountId', '');
    }
  };

  return (
    <fieldset
      className="min-w-0 space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/30 px-3 py-2.5"
      data-testid="cron-mailbox-digest-fields"
      aria-describedby={hintId}
    >
      <legend className="px-1 text-sm text-zinc-300">{copy.sectionTitle}</legend>
      <p id={hintId} className="text-xs text-zinc-500">
        {isCloud ? copy.cloudNotAvailable : copy.defaultOffHint}
      </p>
      {!isCloud && (
        <>
          <label className="flex items-center gap-2 text-sm text-zinc-200">
            <input
              type="checkbox"
              className="shrink-0 accent-primary-500"
              data-testid="cron-mailbox-digest-toggle"
              checked={enabled}
              onChange={(event) => handleToggle(event.target.checked)}
            />
            <span>{copy.toggleLabel}</span>
          </label>

          {enabled && (
            <div className="space-y-3 border-t border-zinc-800 pt-3">
              <div className="text-xs" data-testid="cron-mailbox-digest-status">
                {loadFailed ? (
                  <span className="text-badge-warning">{copy.statusLoadFailed}</span>
                ) : status.needsReconnect ? (
                  <span className="text-badge-warning">{copy.needsReconnectNotice}</span>
                ) : connected && status.address ? (
                  <span className="text-badge-success">
                    {copy.connectedStatus.replace('{address}', status.address)}
                  </span>
                ) : (
                  <span className="text-badge-warning">{copy.notConnectedNotice}</span>
                )}
              </div>

              <FormField label={copy.senderLabel} required>
                <Input
                  type="email"
                  data-testid="cron-mailbox-digest-sender"
                  value={draft.mailboxDigestSender ?? ''}
                  onChange={(event) => setField('mailboxDigestSender', event.target.value)}
                  placeholder={copy.senderPlaceholder}
                />
              </FormField>

              <FormField label={copy.prefixLabel} required>
                <Input
                  data-testid="cron-mailbox-digest-prefix"
                  value={draft.mailboxDigestSubjectPrefix ?? ''}
                  onChange={(event) => setField('mailboxDigestSubjectPrefix', event.target.value)}
                  maxLength={MAILBOX_DIGEST.MAX_SUBJECT_PREFIX_CHARS}
                  placeholder={copy.prefixPlaceholder}
                />
              </FormField>

              {scopePreview && (
                <p
                  className="shrink-0 rounded-md bg-indigo-500/5 px-2.5 py-1.5 text-xs text-zinc-300"
                  data-testid="cron-mailbox-digest-scope"
                >
                  {scopePreview}
                </p>
              )}

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="cron-mailbox-digest-cancel"
                  onClick={() => handleToggle(false)}
                >
                  {copy.turnOffAction}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
