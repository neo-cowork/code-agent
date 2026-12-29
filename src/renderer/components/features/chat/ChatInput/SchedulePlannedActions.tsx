import React from 'react';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { getHostConnectorCopy } from '@shared/i18n/hostConnectorCopy';
import { useI18n } from '../../../../hooks/useI18n';
import { cronConnectorPrecheck } from '../../../../i18n/cronConnectorPrecheck';
import type { CreateCronJobInput } from '../../../../services/cronClient';
import { scheduleActionPlan } from './scheduleActionPlan';

export function SchedulePlannedActions({ action, instruction }: Pick<CreateCronJobInput, 'action'> & { instruction?: string }) {
  const { language } = useI18n();
  const ids = scheduleActionPlan(action, instruction);
  if (!ids.length) return null;
  const copy = cronConnectorPrecheck[language];
  const approvals = getHostConnectorCopy(language).approvals;
  const groups = { mail: copy.email, calendar: copy.calendar, file: copy.files };
  const labels = {
    'mail.read': copy.readMessages,
    'mail.reply': copy.draftReplies,
    'calendar.read': copy.readCalendar,
    'mail.draft': approvals.mail_draft,
    'mail.send': approvals.mail_send,
    'file.note': copy.saveNote,
    'file.write': toolUserLabel('Write', language),
  };
  return (
    <section aria-label={copy.planTitle} className="shrink-0 space-y-1 rounded-md bg-indigo-500/5 px-2.5 py-2 text-xs">
      <h4 className="font-medium text-badge-accent">{copy.planTitle}</h4>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {Object.entries(groups).map(([group, label]) => {
          const actions = ids.filter((id) => id.startsWith(group + '.'));
          return actions.length > 0 && (
            <React.Fragment key={group}>
              <dt>{label}</dt>
              <dd className="flex flex-wrap gap-x-3">
                {actions.map((id) => <span key={id} data-schedule-action={id}>{labels[id]}</span>)}
              </dd>
            </React.Fragment>
          );
        })}
      </dl>
      <p className="text-[11px] leading-relaxed text-zinc-400">{copy.planHint}</p>
    </section>
  );
}
