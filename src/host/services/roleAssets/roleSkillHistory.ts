import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  isRoleSkillMemoryFilename,
  type RoleSkillHistoryDiff,
} from '../../../shared/contract/roleSkillHistory';
import { ROLE_ASSETS } from '../../../shared/constants';
import { atomicWriteMemoryText } from '../../memory/atomicMemoryFile';
import {
  getRoleDir,
  getRoleMemoriesDir,
  isSafeRoleId,
} from './roleAssetPaths';

export function isSafeSkillHistoryRoleId(roleId: unknown): roleId is string {
  // POSIX treats colons and trailing dots as literal parts of an expert's name.
  return typeof roleId === 'string' && isSafeRoleId(roleId)
    && !/\p{Cc}/u.test(roleId)
    && (process.platform !== 'win32' || !/:|[. ]$/.test(roleId));
}

async function statIfPresent(filePath: string) {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function readRegularFile(filePath: string): Promise<string | null> {
  const stat = await statIfPresent(filePath);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Invalid role skill history file.');
  return fs.readFile(filePath, 'utf8');
}

export async function resolveSkillPaths(roleId: string, filename: string) {
  if (!isSafeSkillHistoryRoleId(roleId) || !isRoleSkillMemoryFilename(filename)) {
    throw new Error('Invalid role skill history target.');
  }
  const memoryDirectory = getRoleMemoriesDir(roleId);
  const historyDirectory = path.join(memoryDirectory, ROLE_ASSETS.SKILL_HISTORY_SUBDIR);
  // The configured roles root can itself be relocated. No component selected
  // by the caller below that root may redirect into a different role.
  for (const directory of [getRoleDir(roleId), memoryDirectory, historyDirectory]) {
    const stat = await statIfPresent(directory);
    if (stat && !stat.isDirectory()) throw new Error('Invalid role skill history directory.');
  }
  return {
    current: path.join(memoryDirectory, filename),
    previous: path.join(historyDirectory, filename),
  };
}

function sameRevision(left: string, right: string): boolean {
  const withoutDate = (raw: string) =>
    raw.replace(/^(---\nname: [^\n]*\ndescription: [^\n]*\nscope: role\ncreated: )\d{4}-\d{2}-\d{2}(?=\n---\n)/, '$1');
  return withoutDate(left) === withoutDate(right);
}

/** The caller holds the scoped memory lock for this entry. */
export async function writeRoleSkillWithHistory(
  paths: Awaited<ReturnType<typeof resolveSkillPaths>>,
  text: string,
): Promise<void> {
  const current = await readRegularFile(paths.current);
  // Regenerating the date alone must not displace the last meaningful edit.
  if (current !== null && sameRevision(current, text)) return;
  const previous = await readRegularFile(paths.previous);
  if (current === null) {
    // Recreating a deleted skill starts a new history.
    if (previous !== null) await fs.unlink(paths.previous);
    await atomicWriteMemoryText(paths.current, text);
    return;
  }
  await atomicWriteMemoryText(paths.previous, current);
  try {
    await atomicWriteMemoryText(paths.current, text);
  } catch (error) {
    if (previous === null) await fs.unlink(paths.previous);
    else await atomicWriteMemoryText(paths.previous, previous);
    throw error;
  }
}

export async function readRoleSkillDiff(roleId: string, filename: string): Promise<RoleSkillHistoryDiff | null> {
  const paths = await resolveSkillPaths(roleId, filename);
  const previous = await readRegularFile(paths.previous);
  if (previous === null) return null;
  const current = await readRegularFile(paths.current);
  if (current === null || sameRevision(current, previous)) return null;
  return { previous, current };
}
