import React, { useEffect, useState } from 'react';
import { CLI_CONNECTOR_DESCRIPTORS } from '@shared/constants/cliConnectorDescriptors';
import type { EnvAssistNotice, EnvAssistActRequest, EnvAssistActResult } from '@shared/contract/envAssist';
import { IPC_DOMAINS } from '@shared/ipc';
import { Button } from '../../primitives/Button';
import { useI18n } from '../../../hooks/useI18n';
import { interpolate } from '../../../i18n/interpolate';
import { invokeDomain } from '../../../services/ipcService';
import { useEnvAssistStore } from '../../../stores/envAssistStore';
import { OfflineEnvAssistCard } from './OfflineEnvAssistCard';
import { useEnvCardResumesAutomatically } from '../../../hooks/useEnvParkedTarget';

const SAFE_CONNECTOR_ID = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;

function resolveLoginTargetName(
  targetId: string | undefined,
  targets: Record<string, string>,
  language: string,
): string {
  if (!targetId) return '';
  if (Object.hasOwn(targets, targetId)) return targets[targetId];
  const cli = CLI_CONNECTOR_DESCRIPTORS.find((item) => item.id === targetId);
  if (cli) return (language === 'en' ? cli.displayNameEn : undefined) ?? cli.displayName;
  return SAFE_CONNECTOR_ID.test(targetId) ? targetId : '';
}

function lookupKey(catalogue: Record<string, string>, fullKey: string | undefined, prefix: string): string {
  if (!fullKey?.startsWith(prefix)) return '';
  const entry = fullKey.slice(prefix.length);
  return Object.hasOwn(catalogue, entry) ? catalogue[entry] : '';
}

function formatPercent(notice: EnvAssistNotice): string {
  const raw = typeof notice.sentenceParams?.percent === 'number'
    ? notice.sentenceParams.percent
    : notice.progress?.percent;
  const clamped = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 0;
  return String(clamped);
}

export function EnvAssistCard({ notice: snapshot }: { notice: EnvAssistNotice }): React.ReactElement {
  const live = useEnvAssistStore((state) => state.notices[snapshot.id]);
  const notice = live && live.updatedAt >= snapshot.updatedAt ? live : snapshot;
  return notice.class === 'offline'
    ? <OfflineEnvAssistCard notice={notice} />
    : <PermissionEnvAssistCard notice={notice} />;
}

function PermissionEnvAssistCard({ notice }: { notice: EnvAssistNotice }): React.ReactElement {
  const { t, language } = useI18n();
  const isLogin = notice.class === 'login_expired';
  const isRuntime = notice.class === 'runtime_missing';
  const [available, setAvailable] = useState(isLogin);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (isLogin) { setAvailable(true); return; }
    let active = true;
    void invokeDomain<{ available: boolean }>(IPC_DOMAINS.ENV_ASSIST, 'getAvailability')
      .then((result) => { if (active) setAvailable(result.available); })
      .catch(() => { if (active) setAvailable(false); });
    return () => { active = false; };
  }, [isLogin]);
  // A grant made in System Settings (not via the button) is picked up on mount and whenever the user comes back to Neo.
  // A runtime card still "preparing" passively re-syncs on mount/focus so a reload or tab return cannot leave it stale.
  // The host persists + broadcasts the updated notice; this card only re-reads through the store.
  const canShowButton = (isLogin || isRuntime || available) && (notice.phase === 'needs_user' || (isLogin && notice.phase === 'unconfirmed')) && Boolean(notice.action);
  // A runtime card that says the download servers were unreachable also asks again when the computer comes back online:
  // the host probes them (read-only) and retries the install once one answers — what that card promises.
  const offlineRuntime = isRuntime && notice.phase === 'needs_user'
    && notice.sentenceKey === `env.sentence.${notice.target?.id ?? ''}Offline`;
  const shouldRecheck = isRuntime
    ? notice.phase === 'fixing' || offlineRuntime
    : ((isLogin || available) && (notice.phase === 'needs_user' || (isLogin && notice.phase === 'unconfirmed')) && Boolean(notice.action));
  useEffect(() => {
    if (!shouldRecheck) return;
    // The host also returns the updated copy, so a broadcast missed while another page was open can't leave the card stale.
    const recheck = () => {
      void invokeDomain<EnvAssistActResult>(IPC_DOMAINS.ENV_ASSIST, 'recheck', { noticeId: notice.id })
        .then((result) => { if (result?.notice) useEnvAssistStore.getState().report(result.notice); })
        .catch(() => undefined);
    };
    recheck();
    window.addEventListener('focus', recheck);
    if (offlineRuntime) window.addEventListener('online', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      window.removeEventListener('online', recheck);
    };
  }, [shouldRecheck, offlineRuntime, notice.id]);
  // Resolve only our own copy catalogue. Arbitrary host strings/params never become visible copy.
  const rawSentence = notice.phase === 'resolved' && notice.sentenceKey === 'env.reused.mail' ? t.env.reused
    : notice.phase === 'resolved' ? lookupKey(t.env.done, notice.doneKey, 'env.done.')
    : lookupKey(t.env.sentence, notice.sentenceKey, 'env.sentence.');
  const loginName = isLogin ? resolveLoginTargetName(notice.target?.id, t.env.target, language) : '';
  const sentence = isLogin
    ? !loginName
      ? ''
      : notice.phase === 'resolved'
        ? (notice.doneKey === 'env.done.loginExpired' ? interpolate(t.env.login.done, { name: loginName }) : '')
        : notice.phase === 'declined'
          ? (notice.sentenceKey === 'env.sentence.loginSkipped' ? interpolate(t.env.login.skipped, { name: loginName }) : '')
          : busy
            ? interpolate(t.env.login.verifying, { name: loginName })
            : notice.phase === 'unconfirmed'
              ? (notice.sentenceKey === 'env.sentence.loginUnconfirmed' ? interpolate(t.env.login.unconfirmed, { name: loginName }) : '')
              : notice.sentenceKey === 'env.sentence.loginExpired' ? interpolate(t.env.login.expired, { name: loginName })
              : notice.sentenceKey === 'env.sentence.loginExpiredRetry' ? interpolate(t.env.login.expiredRetry, { name: loginName }) : ''
    : rawSentence.includes('{percent}') ? rawSentence.replace('{percent}', formatPercent(notice)) : rawSentence;
  const parked = useEnvCardResumesAutomatically(notice) && !isLogin && Boolean(sentence);
  const autoResumeSuffix = !parked
    ? ''
    : isRuntime
      ? (notice.phase === 'fixing' ? t.env.autoResumeRuntime : '')
      : (notice.phase !== 'resolved' ? t.env.autoResume : '');
  const helperScreenRestartHint = notice.target?.id === 'helperScreen' && notice.phase !== 'resolved'
    ? t.env.helperScreenRestartHint
    : '';
  const label = isLogin
    ? notice.phase === 'unconfirmed' && notice.action?.labelKey === 'env.retry.loginExpired'
      ? t.env.login.tryAgain
      : notice.action?.labelKey === 'env.allow.loginExpired' ? t.env.login.signInAgain : ''
    : lookupKey(t.env.allow, notice.action?.labelKey, 'env.allow.') || lookupKey(t.env.retry, notice.action?.labelKey, 'env.retry.');
  const showSkip = isLogin && notice.phase === 'unconfirmed' && Boolean(loginName);
  const act = async () => {
    if (!notice.action || busy) return;
    setBusy(true);
    try {
      const request: EnvAssistActRequest = { noticeId: notice.id, actionKind: notice.action.kind, payload: notice.action.payload };
      const result = await invokeDomain<EnvAssistActResult>(IPC_DOMAINS.ENV_ASSIST, 'act', request);
      if (result.notice) useEnvAssistStore.getState().report(result.notice);
      if (!isLogin && !isRuntime && result.status !== 'opened') setAvailable(false);
    } catch { if (!isLogin && !isRuntime) setAvailable(false); }
    finally { setBusy(false); }
  };
  const skip = async () => {
    if (!showSkip || busy || !notice.target?.id) return;
    setBusy(true);
    try {
      const request: EnvAssistActRequest = {
        noticeId: notice.id,
        actionKind: 'skip_step',
        payload: { serverName: notice.target.id },
      };
      const result = await invokeDomain<EnvAssistActResult>(IPC_DOMAINS.ENV_ASSIST, 'act', request);
      if (result.notice) useEnvAssistStore.getState().report(result.notice);
    } catch { /* keep unconfirmed card visible */ }
    finally { setBusy(false); }
  };
  return (
    <div data-testid="env-assist-card" data-notice-id={notice.id} className="my-2 rounded-lg border border-border-strong bg-void p-3 text-sm text-text-primary">
      <p>{autoResumeSuffix ? `${sentence}${autoResumeSuffix}` : sentence}</p>
      {helperScreenRestartHint && <p className="mt-1 text-xs text-text-secondary">{helperScreenRestartHint}</p>}
      {notice.progress && <progress className="mt-2 w-full" max={100} value={notice.progress.percent} />}
      {canShowButton && label && (
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act()}>{label}</Button>
          {showSkip && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void skip()}>{t.env.login.skip}</Button>
          )}
        </div>
      )}
    </div>
  );
}
