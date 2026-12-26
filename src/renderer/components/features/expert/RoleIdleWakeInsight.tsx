import React from 'react';
import type { RoleIdleWakeSummary } from '@shared/contract/roleAssets';
import { useI18n } from '../../../hooks/useI18n';
import { interpolatePlural } from '../../../i18n/interpolate';
import { useRoleName } from '../../../stores/roleLabelsStore';
import { goToExpertThread } from '../../../utils/inviteExpert';
import { Button } from '../../primitives/Button';

export function RoleIdleWakeInsight({ roleId, summary }: { roleId: string; summary?: RoleIdleWakeSummary }) {
  const { t, language } = useI18n();
  const roleName = useRoleName(language);
  if (!summary || summary.count <= 0) return null;

  const copy = t.expert.roleDetail.idleWake;
  const source = summary.topSource;
  const sourceLabel = typeof source === 'object' ? roleName(source.roleId) : copy.sources[source ?? 'unknown'];
  const message = interpolatePlural(copy.summary, summary.count, { source: sourceLabel });
  return (
    <div className="flex flex-wrap items-center gap-x-2 px-3 text-xs text-zinc-400" data-testid="role-idle-wake-insight">
      <p>{message}</p>
      <Button type="button" variant="ghost" size="sm" onClick={() => void goToExpertThread(roleId, {
        title: roleName(roleId),
        seed: `${message}\n\n${copy.prompt}`,
      })}>
        {copy.action}
      </Button>
    </div>
  );
}
