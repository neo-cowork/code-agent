import type { CronEventDecision } from '@shared/contract';
import { localizeDecisionText, scrubInternalIdentifiers } from '@shared/cronEventDecisionText';
import { useI18n } from '../../../hooks/useI18n';
import { cronRecordedAction } from '../../../i18n/cronRecordedAction';

export function CronRecordedActions({ rows, disposition }: {
  rows: CronEventDecision[];
  disposition: string;
}) {
  const { language } = useI18n();
  const copy = cronRecordedAction[language];
  return (
    <div data-testid="cron-recorded-actions" className="break-words text-sm">
      <div>{disposition}</div>
      {rows.map((row) => (
        <dl key={row.id} className="mt-2">
          {row.target && <><dt>{copy.target}</dt><dd>{row.target}</dd></>}
          {row.summary && (
            <><dt>{copy.content}</dt><dd>{scrubInternalIdentifiers(row.summary, language)}</dd></>
          )}
          {row.matchedRule && (
            <><dt>{copy.rule}</dt><dd>{localizeDecisionText(row.matchedRule, language)}</dd></>
          )}
        </dl>
      ))}
    </div>
  );
}
