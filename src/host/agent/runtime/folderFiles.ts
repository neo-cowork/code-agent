import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The folder holds a file that is neither hidden nor expected, directly or further down. Empty folders do not count. */
export function holdsOtherFiles(folder: string, isExpected: (name: string) => boolean): boolean {
  try {
    return readdirSync(folder, { withFileTypes: true }).some((entry) => !entry.name.startsWith('.')
      && (entry.isDirectory() ? holdsOtherFiles(join(folder, entry.name), isExpected) : !isExpected(entry.name)));
  } catch {
    return false;
  }
}
