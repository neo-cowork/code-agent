import React, { useEffect, useState } from 'react';
import type { CronJobAction } from '@shared/contract/cron';
import {
  encodeCronPreapprovalConfirmation,
  type CronPreapprovalPreview,
} from '@shared/cronPreapproval';
import { TOOL_SPECIFIER_PATTERN } from '@shared/permissionRuleSyntax';
import { useI18n } from '../../../hooks/useI18n';
import { cronClient } from '../../../services/cronClient';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { detectInternalTextLeaks } from '@shared/internalTextLeakDetect';
import { ApprovalTechnicalDetails } from '../../PermissionDialog/ApprovalTechnicalDetails';
import { Button } from '../../primitives/Button';
import { redactCronDisplayText } from './types';

type ReviewState = {
  key: string;
  preview: CronPreapprovalPreview | null;
  checked: number[];
  failed?: boolean;
};

export function useCronPreapprovalReview(action: CronJobAction, jobId?: string, revision?: string | number) {
  const prompt = action.type === 'agent' && window.domainAPI ? action.prompt : undefined;
  const roleId = action.type === 'agent' ? action.roleId : undefined;
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([prompt, roleId, jobId, revision, retry]);
  const [state, setState] = useState<ReviewState | null>(null);
  useEffect(() => {
    if (prompt === undefined) return;
    let active = true;
    void cronClient.getSchedulePreapproval(prompt, roleId, jobId)
      .then((preview) => {
        if (!active) return;
        const checked = preview?.checked
          ? [...new Set(preview.checked.filter((index) => Number.isInteger(index) && index >= 0 && index < preview.rules.length))]
          : [];
        setState({ key, preview, checked });
      })
      .catch(() => { if (active) setState({ key, preview: null, checked: [], failed: true }); });
    return () => { active = false; };
  }, [key, prompt, roleId, jobId]);

  const current = state?.key === key ? state : null;
  return {
    rules: current?.preview?.rules ?? [],
    checked: current?.checked ?? [],
    failed: current?.failed === true,
    blocked: prompt !== undefined && (!current || current.failed === true),
    confirmation: current?.preview
      ? (current.preview.rules.length
        ? encodeCronPreapprovalConfirmation(current.preview.confirmation, current.checked)
        : current.preview.confirmation)
      : undefined,
    refresh: () => setRetry((count) => count + 1),
    toggle: (index: number) => setState((value) => {
      if (value?.key !== key) return value;
      const checked = value.checked.includes(index) ? value.checked.filter((item) => item !== index) : [...value.checked, index];
      return { ...value, checked };
    }),
  };
}

export function CronPreapprovalReview({ review, disabled }: {
  review: ReturnType<typeof useCronPreapprovalReview>;
  disabled: boolean;
}) {
  const { t, language } = useI18n();
  const labels = t.cronPreapproval;
  if (review.failed) {
    return <div className="flex items-center gap-2 text-xs text-badge-warning">
      {labels.preapprovalCheckFailed}
      <Button type="button" variant="ghost" size="sm" onClick={review.refresh}>{labels.preapprovalRetry}</Button>
    </div>;
  }
  if (!review.rules.length) return null;
  const rules = review.rules.map((row) => {
    const match = TOOL_SPECIFIER_PATTERN.exec(row.rule);
    return { ...row, toolName: match?.[1] ?? row.rule, pattern: match?.[2] };
  });
  const intro = rules.some(({ toolName }) => toolName === 'Bash')
    ? labels.preapprovalIntroWithBash
    : labels.preapprovalIntro;
  return (
    <fieldset
      data-cron-preapproval
      aria-label={intro}
      disabled={disabled}
      className="space-y-2 rounded-md bg-amber-500/10 p-2.5 text-xs"
    >
      <p className="text-zinc-200">{intro}</p>
      {rules.map(({ rule, roleId, phrases, toolName, pattern }, index) => {
        const toolLabel = toolUserLabel(toolName, language);
        const technicalPhrases = new Set(phrases.filter(phrase =>
          detectInternalTextLeaks(phrase).some(hit => hit.format === 'internal_tool_name')));
        const technicalRule = [rule, ...technicalPhrases].map(redactCronDisplayText).join('\n');
        return (
          <div key={`${index}:${roleId ?? ''}:${rule}:${phrases.join('|')}`} className="space-y-1 rounded border border-amber-500/20 px-2 py-1.5">
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={review.checked.includes(index)} onChange={() => review.toggle(index)} className="mt-0.5" />
              <span className="min-w-0 break-words">
                <span className="block font-medium text-zinc-100">
                  {roleId ? labels.preapprovalRole : labels.preapprovalGlobal} · {toolLabel}{pattern && ` (${redactCronDisplayText(pattern)})`}
                </span>
                <span className="block space-x-1">
                  {phrases.map((phrase) => <mark className="whitespace-pre-wrap rounded bg-amber-200 px-1 text-amber-950" key={phrase}>{technicalPhrases.has(phrase) ? labels.preapprovalExactPhraseDetails : redactCronDisplayText(phrase)}</mark>)}
                </span>
                <span className="block text-zinc-200">{toolName === 'Bash' ? labels.preapprovalBashHint : labels.preapprovalAccept}</span>
              </span>
            </label>
            <ApprovalTechnicalDetails rule={technicalRule} />
          </div>
        );
      })}
    </fieldset>
  );
}
