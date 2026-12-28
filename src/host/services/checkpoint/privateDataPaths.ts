import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getLegacyDefaultWorkDirectory, getUserConfigDir } from '../../config/configPaths';
import { DATABASE_FILE_NAME, getCandidateDataDirs } from '../../sandbox/sensitivePaths';

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * The application's own files (database, audit, logs, role materials) are never the user's edits, even when a
 * data directory lies inside the project. Every reader of "what changed in this repository" shares this filter.
 *
 * Another running copy may keep its data in the same project under any name, so a folder below the root that holds
 * the application's database counts as well. The root itself counts only when it is a known data directory.
 *
 * A repository that itself lies inside the data directory (a managed worktree, the old default work folder) holds
 * the user's files, so nothing above its root is looked at.
 */
export async function createPrivateDataFilter(repoRoot: string): Promise<(absolutePath: string) => boolean> {
  const real = (target: string) => fs.realpath(target).catch(() => path.resolve(target));
  const root = await real(repoRoot);
  const known = new Set(await Promise.all([getUserConfigDir(), ...getCandidateDataDirs()].map(real)));
  const seen = new Map<string, boolean>();
  const isDataDir = (directory: string): boolean => {
    let result = seen.get(directory);
    if (result === undefined) {
      result = known.has(directory) || (directory !== root && existsSync(path.join(directory, DATABASE_FILE_NAME)));
      seen.set(directory, result);
    }
    return result;
  };
  return (absolutePath) => {
    // Git reports paths below the resolved root; callers may still hold the unresolved spelling of it.
    const target = isInside(root, absolutePath) ? absolutePath : path.join(root, path.relative(repoRoot, absolutePath));
    for (let directory = target; isInside(root, directory); directory = path.dirname(directory)) {
      if (isDataDir(directory) && !isInside(getLegacyDefaultWorkDirectory(directory), target)) return true;
      if (directory === root) break;
    }
    return false;
  };
}
