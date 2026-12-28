import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getLegacyDefaultWorkDirectory, getUserConfigDir } from '../../config/configPaths';
import { getCandidateDataDirs } from '../../sandbox/sensitivePaths';

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * The application's own files (database, audit, logs, role materials) are never the user's edits, even when the
 * data directory lies inside the project. Every reader of "what changed in this repository" shares this filter.
 *
 * A repository that itself lies inside the data directory (a managed worktree, the old default work folder) holds
 * the user's files, so nothing is filtered there.
 */
export async function createPrivateDataFilter(repoRoot: string): Promise<(absolutePath: string) => boolean> {
  const real = (target: string) => fs.realpath(target).catch(() => path.resolve(target));
  const root = await real(repoRoot);
  const dataDirs = [...new Set(await Promise.all([getUserConfigDir(), ...getCandidateDataDirs()].map(real)))]
    .filter((dataDir) => isInside(root, dataDir));
  if (!dataDirs.length) return () => false;
  return (absolutePath) => {
    // Git reports paths below the resolved root; callers may still hold the unresolved spelling of it.
    const target = isInside(root, absolutePath) ? absolutePath : path.join(root, path.relative(repoRoot, absolutePath));
    return dataDirs.some((dataDir) => isInside(dataDir, target)
      && !isInside(getLegacyDefaultWorkDirectory(dataDir), target));
  };
}
