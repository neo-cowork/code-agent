import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { getAgentsMdDir } from '../../config/configPaths';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { getRoleDir } from './roleAssetPaths';

const FIRST_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function isFirstWeekCheckinEligible(
  roleId: string,
  now: Date,
  withinQuietHours: boolean,
  wakesToday: number,
): Promise<boolean> {
  if (withinQuietHours || wakesToday >= ROLE_PROACTIVITY.MAX_WAKES_PER_DAY) return false;

  // The asset directory survives role edits. A persistent user agent can also
  // exist before its asset directory is initialized, so use the earlier birth time.
  const paths = [getRoleDir(roleId), join(getAgentsMdDir().user, roleId + '.md')];
  const stats = await Promise.all(paths.map(file => lstat(file).catch(() => undefined)));
  const createdAt = Math.min(...stats.flatMap(stat =>
    stat && !stat.isSymbolicLink() && stat.birthtimeMs > 0 ? [stat.birthtimeMs] : [],
  ));
  const age = now.getTime() - createdAt;
  // Day 1 starts at creation; Day 8 starts exactly 7 × 24 hours later.
  return age >= 0 && age < FIRST_WEEK_MS;
}
