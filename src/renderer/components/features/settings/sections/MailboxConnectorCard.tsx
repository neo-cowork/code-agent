import React, { useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import { mailboxDomain, presetMailboxServers, resolveMailboxServers } from '@shared/constants';
import ipcService from '../../../../services/ipcService';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolatePlural } from '../../../../i18n/interpolate';
import { Button, Input } from '../../../primitives';
import { MailboxForwardSection } from './MailboxForwardSection';

interface MailboxCardState {
  configured: boolean;
  connected: boolean;
  needsReconnect: boolean;
  address: string | null;
  inboxCount: number | null;
}

type FailureCode = 'auth_failed' | 'imap_disabled' | 'network' | 'invalid_args' | 'load_failed';

const EMPTY_REMOTE: MailboxCardState = {
  configured: false,
  connected: false,
  needsReconnect: false,
  address: null,
  inboxCount: null,
};

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-xs text-zinc-400">
      <span className="mb-1 block">{props.label}</span>
      {props.children}
    </label>
  );
}

function failureSentence(
  copy: {
    auth_failed: string;
    imap_disabled: string;
    network: string;
    invalid_args: string;
    loadFailed: string;
  },
  code: FailureCode,
): string {
  if (code === 'auth_failed') return copy.auth_failed;
  if (code === 'imap_disabled') return copy.imap_disabled;
  if (code === 'invalid_args') return copy.invalid_args;
  if (code === 'load_failed') return copy.loadFailed;
  return copy.network;
}

export function MailboxConnectorCard() {
  const { t } = useI18n();
  const copy = t.settings.mailboxConnector;
  const [remote, setRemote] = useState<MailboxCardState>(EMPTY_REMOTE);
  const [address, setAddress] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [imapHost, setImapHost] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [hostsTouched, setHostsTouched] = useState(false);
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null);
  const [failure, setFailure] = useState<FailureCode | null>(null);

  useEffect(() => {
    let cancelled = false;
    void ipcService.invokeDomain<MailboxCardState>(IPC_DOMAINS.CONNECTOR, 'mailboxGet').then((state) => {
      if (cancelled || !state) return;
      setRemote(state);
      if (state.address) setAddress(state.address);
    }).catch(() => {
      if (!cancelled) setFailure('load_failed');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const domain = mailboxDomain(address);
  const knownPreset = domain ? presetMailboxServers(domain) !== null : false;
  const showServers = Boolean(domain) && !knownPreset;
  const resolved = resolveMailboxServers(address, hostsTouched ? { imapHost, smtpHost } : undefined);
  const imapValue = hostsTouched ? imapHost : (resolved?.imapHost ?? '');
  const smtpValue = hostsTouched ? smtpHost : (resolved?.smtpHost ?? '');
  const connected = remote.connected && !remote.needsReconnect && !failure;
  const statusText = failure
    ? failureSentence(copy, failure)
    : remote.needsReconnect
      ? copy.needsReconnect
      : connected
        ? interpolatePlural(copy.connected, remote.inboxCount ?? 0)
        : '';

  async function connect() {
    setBusy('connect');
    setFailure(null);
    try {
      const result = await ipcService.invokeDomain<
        { ok: true; messageCount: number; address: string } | { ok: false; code: FailureCode }
      >(IPC_DOMAINS.CONNECTOR, 'mailboxConnect', {
        address,
        authCode,
        ...(showServers && resolved ? { imapHost: imapValue, smtpHost: smtpValue, imapPort: resolved.imapPort, smtpPort: resolved.smtpPort } : {}),
      });
      setAuthCode('');
      if (!result?.ok) {
        setFailure(result?.code === 'auth_failed' || result?.code === 'imap_disabled' || result?.code === 'invalid_args' ? result.code : 'network');
        return;
      }
      setRemote({
        configured: true,
        connected: true,
        needsReconnect: false,
        address: result.address,
        inboxCount: result.messageCount,
      });
      setAddress(result.address);
    } catch {
      setAuthCode('');
      setFailure('network');
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    setBusy('disconnect');
    setFailure(null);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'mailboxDisconnect');
      setRemote(EMPTY_REMOTE);
      setAuthCode('');
    } catch {
      setFailure('network');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="min-h-36 rounded-xl border border-zinc-700 bg-zinc-900/60 p-4"
      data-testid="mailbox-connector-card"
    >
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-800">
          <Mail className="h-4 w-4 text-zinc-300" />
        </span>
        <span className="truncate text-sm font-medium text-zinc-100">{copy.title}</span>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">{copy.lead}</p>
      <p className="mt-2 text-xs leading-relaxed text-zinc-500">{copy.hint}</p>
      {statusText && (
        <p className="mt-3 text-xs leading-relaxed text-zinc-200" data-testid="mailbox-status">{statusText}</p>
      )}
      <div className="mt-3 space-y-2">
        <Field label={copy.address}>
          <Input
            type="email"
            inputSize="sm"
            id="mailbox-address"
            placeholder={copy.address}
            aria-label={copy.address}
            data-testid="mailbox-address"
            value={address}
            disabled={busy !== null}
            onChange={(event) => {
              setAddress(event.target.value);
              setHostsTouched(false);
              setFailure(null);
            }}
          />
        </Field>
        {showServers && (
          <>
            <Field label={copy.imapHost}>
              <Input
                type="text"
                inputSize="sm"
                id="mailbox-imap-host"
                placeholder={copy.imapHost}
                aria-label={copy.imapHost}
                data-testid="mailbox-imap-host"
                value={imapValue}
                disabled={busy !== null}
                onChange={(event) => {
                  setHostsTouched(true);
                  setImapHost(event.target.value);
                  if (!smtpHost) setSmtpHost(smtpValue);
                }}
              />
            </Field>
            <Field label={copy.smtpHost}>
              <Input
                type="text"
                inputSize="sm"
                id="mailbox-smtp-host"
                placeholder={copy.smtpHost}
                aria-label={copy.smtpHost}
                data-testid="mailbox-smtp-host"
                value={smtpValue}
                disabled={busy !== null}
                onChange={(event) => {
                  setHostsTouched(true);
                  setSmtpHost(event.target.value);
                  if (!imapHost) setImapHost(imapValue);
                }}
              />
            </Field>
          </>
        )}
        {!connected && (
          <Field label={copy.authCode}>
            <Input
              type="password"
              inputSize="sm"
              id="mailbox-auth-code"
              placeholder={copy.authCode}
              aria-label={copy.authCode}
              data-testid="mailbox-auth-code"
              value={authCode}
              disabled={busy !== null}
              onChange={(event) => {
                setAuthCode(event.target.value);
                setFailure(null);
              }}
            />
          </Field>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {!connected && (
          <Button
            size="sm"
            type="button"
            data-testid="mailbox-connect"
            loading={busy === 'connect'}
            disabled={busy !== null}
            onClick={() => void connect()}
          >
            {busy === 'connect' ? copy.connecting : copy.connect}
          </Button>
        )}
        {remote.configured && (
          <Button
            size="sm"
            variant="secondary"
            type="button"
            data-testid="mailbox-disconnect"
            loading={busy === 'disconnect'}
            disabled={busy !== null}
            onClick={() => void disconnect()}
          >
            {busy === 'disconnect' ? copy.disconnecting : copy.disconnect}
          </Button>
        )}
      </div>
      {remote.configured && <MailboxForwardSection connected={connected} />}
    </div>
  );
}
