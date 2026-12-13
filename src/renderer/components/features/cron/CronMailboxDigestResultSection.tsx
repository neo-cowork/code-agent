import React from 'react';
import { isMailboxDigestRunResult } from '@shared/mailboxDigest';
import { useI18n } from '../../../hooks/useI18n';
import { cronMailboxDigest } from '../../../i18n/cronMailboxDigest';

interface Props {
  result: unknown;
}

export const CronMailboxDigestResultSection: React.FC<Props> = ({ result }) => {
  const { language } = useI18n();
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const candidate = (result as { mailboxDigest?: unknown }).mailboxDigest;
  if (!isMailboxDigestRunResult(candidate)) return null;

  const copy = cronMailboxDigest[language];
  const colon = language === 'zh' ? '：' : ': ';

  return (
    <div
      className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3"
      data-testid="cron-mailbox-digest-result"
    >
      <h6 className="text-xs font-medium text-zinc-300" data-testid="cron-mailbox-digest-result-heading">
        {copy.resultHeading}
      </h6>
      {candidate.entries.length === 0 ? (
        <p
          className={`mt-2 text-sm ${candidate.status === 'read_failed' ? 'text-badge-warning' : 'text-zinc-400'}`}
          data-testid={candidate.status === 'read_failed'
            ? 'cron-mailbox-digest-result-error'
            : 'cron-mailbox-digest-result-empty'}
        >
          {candidate.status === 'read_failed' ? copy.resultReadFailed : copy.resultNoNewItems}
        </p>
      ) : (
        <div className="mt-2 space-y-2.5">
          {candidate.entries.map((entry) => (
            <article
              key={entry.itemKey}
              className="rounded-md border border-zinc-800/80 bg-zinc-950/60 px-3 py-2"
              data-testid="cron-mailbox-digest-result-item"
            >
              <div className="text-sm font-medium text-zinc-100" data-testid="cron-mailbox-digest-item-subject">
                {entry.subject}
              </div>
              <p className="mt-1 text-sm text-zinc-300" data-testid="cron-mailbox-digest-item-summary">
                {entry.summary}
              </p>
              <div className="mt-1 text-xs text-zinc-500" data-testid="cron-mailbox-digest-item-source">
                {copy.resultSourceLabel}{colon}{entry.source}
              </div>
            </article>
          ))}
          {candidate.status === 'partial_read_failed' && (
            <p className="text-xs text-badge-warning" data-testid="cron-mailbox-digest-result-partial-error">
              {copy.resultPartialReadFailed}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
