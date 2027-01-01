import { Cron } from 'croner';
import type { RoleIdleWakeSummary, RoleProactivityConfig } from '../../../shared/contract/roleAssets';
import { cadenceForConfig, isWithinQuietHours, resolveRoleProactivityConfig } from './roleProactivity';

/**
 * True only when every calendar day has more than one scheduled wake outside quiet hours.
 * Walks a complete local day on the cron engine that fires the job, because a sample of the next
 * runs can sit inside a limited window and look like an all-day interval. One day speaks for all
 * of them only while the date fields are unrestricted. Any other schedule returns false, meaning
 * "not established" rather than "once a day". The wake count itself is never reported, since the
 * daily cap also decides how many scheduled times become wakes.
 */
function wakesRepeatDaily(cadence: string, quietHours: RoleProactivityConfig['quietHours']): boolean {
  const fields = cadence.trim().split(/\s+/);
  if ((fields.length !== 5 && fields.length !== 6) || fields.slice(-3).some((field) => field !== '*')) return false;
  let probe: Cron;
  try {
    probe = new Cron(cadence, { paused: true });
  } catch {
    // An invalid stored expression has no wakes to describe. Job registration reports the error.
    return false;
  }
  try {
    const dayEnd = new Date(2026, 0, 6);
    let awake = 0;
    let run = probe.nextRun(new Date(2026, 0, 4, 23, 59, 59));
    while (run && run < dayEnd) {
      if (!isWithinQuietHours(run, quietHours) && ++awake > 1) return true;
      run = probe.nextRun(run);
    }
    return false;
  } finally {
    probe.stop();
  }
}

/** The schedule the role actually follows, stated once here so the UI only repeats it. */
export async function readCurrentWakePlan(
  roleId: string,
): Promise<Pick<RoleIdleWakeSummary, 'currentLevel' | 'currentCadence' | 'wakesRepeatDaily'>> {
  const config = await resolveRoleProactivityConfig(roleId);
  const cadence = cadenceForConfig(config);
  if (!cadence) return { currentLevel: config.level };
  return {
    currentLevel: config.level,
    currentCadence: cadence,
    ...(wakesRepeatDaily(cadence, config.quietHours) ? { wakesRepeatDaily: true } : {}),
  };
}
