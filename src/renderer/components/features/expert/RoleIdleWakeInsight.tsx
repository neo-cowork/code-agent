import React from 'react';
import type { RoleIdleWakeSummary } from '@shared/contract/roleAssets';
import { formatCronExpressionLabel } from '@shared/cronHumanize';
import { useI18n } from '../../../hooks/useI18n';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { useRoleName } from '../../../stores/roleLabelsStore';
import { goToExpertThread } from '../../../utils/inviteExpert';
import { Button } from '../../primitives/Button';

function formatCurrentCadence(cadence: string, language: 'zh' | 'en'): string {
  const fields = cadence.trim().split(/\s+/);
  const fiveField = fields.length === 6 && fields[0] === '0' ? fields.slice(1).join(' ') : cadence;
  return formatCronExpressionLabel(fiveField, undefined, language);
}

export function RoleIdleWakeInsight({ roleId, summary }: { roleId: string; summary?: RoleIdleWakeSummary }) {
  const { t, language } = useI18n();
  const roleName = useRoleName(language);
  if (!summary || summary.count <= 0) return null;

  const copy = t.expert.roleDetail.idleWake;
  const source = summary.topSource;
  const sourceLabel = typeof source === 'object' ? roleName(source.roleId) : copy.sources[source ?? 'unknown'];
  const message = interpolatePlural(copy.summary, summary.count, { source: sourceLabel });
  const lang = language === 'en' ? 'en' : 'zh';
  const currentSetting = summary.currentLevel
    ? summary.currentCadence
      ? interpolate(copy.currentSettingWithCadence, {
          level: copy.levels[summary.currentLevel],
          cadence: formatCurrentCadence(summary.currentCadence, lang),
        })
      : interpolate(copy.currentSetting, { level: copy.levels[summary.currentLevel] })
    : undefined;
  const review = source === 'schedule' && summary.currentCadence && summary.currentLevel !== 'silent'
    ? `${copy.scheduledReview}\n${copy.prompt}`
    : copy.prompt;
  const header = currentSetting ? `${message}\n${currentSetting}` : message;
  return (
    <div className="flex flex-wrap items-center gap-x-2 px-3 text-xs text-zinc-400" data-testid="role-idle-wake-insight">
      <p>{message}</p>
      <Button type="button" variant="ghost" size="sm" onClick={() => void goToExpertThread(roleId, {
        title: roleName(roleId),
        seed: `${header}\n\n${review}`,
      })}>
        {copy.action}
      </Button>
    </div>
  );
}
