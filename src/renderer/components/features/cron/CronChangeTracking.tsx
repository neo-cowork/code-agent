import React from 'react';
import { CRON_AGENT_SNAPSHOT } from '@shared/constants/memory';
import { Toggle } from '../../primitives/Toggle';
import { useI18n } from '../../../hooks/useI18n';

type Context = Record<string, unknown>;

export function withChangeTracking(context: Context | undefined, enabled: boolean): Context {
  const next = { ...context };
  if (enabled) next[CRON_AGENT_SNAPSHOT.ENABLED_KEY] = true;
  else delete next[CRON_AGENT_SNAPSHOT.ENABLED_KEY];
  return next;
}

export function CronChangeTracking({ context, disabled, onChange }: {
  context?: Context;
  disabled?: boolean;
  onChange: (context: Context) => void;
}) {
  const { t } = useI18n();
  const copy = t.cronCenter.manualEditor.trackChanges;
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <div>
        <div>{copy.label}</div>
        <p className="mt-1 text-zinc-400">{copy.hint}</p>
      </div>
      <Toggle
        aria-label={copy.label}
        checked={context?.[CRON_AGENT_SNAPSHOT.ENABLED_KEY] === true}
        disabled={disabled}
        onChange={(enabled) => onChange(withChangeTracking(context, enabled))}
      />
    </div>
  );
}
