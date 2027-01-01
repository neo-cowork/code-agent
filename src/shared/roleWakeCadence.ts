interface WakeSettings {
  level: string;
  cadence?: string | null;
}

/** A silent role has no scheduled job even if its stored schedule is retained. */
export function retainedWakeCadence(before: WakeSettings, after: WakeSettings): string | undefined {
  const modeChanged = (before.level === 'realtime' && after.level === 'daily')
    || (before.level === 'daily' && after.level === 'realtime');
  return modeChanged && before.cadence && before.cadence === after.cadence ? before.cadence : undefined;
}
