import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  isRoleSkillMemoryFilename,
  splitSkillRevision,
  type RoleSkillHistoryDiff,
} from '../../../shared/contract/roleSkillHistory';
import { ROLE_ASSETS } from '../../../shared/constants';
import { guardText, scopedIndexEntry } from './roleAssetService';
import { atomicWriteMemoryText } from '../../memory/atomicMemoryFile';
import {
  getRoleDir,
  getRoleMemoryIndexPath,
  getRoleMemoriesDir,
  getRolesRootDir,
  isSafeRoleId,
} from './roleAssetPaths';

export function isSafeSkillHistoryRoleId(roleId: unknown): roleId is string {
  return typeof roleId === 'string' && isSafeRoleId(roleId)
    && !/[:\p{Cc}]|[. ]$/u.test(roleId);
}

async function statIfPresent(filePath: string) {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function readRegularFile(filePath: string): Promise<string | null> {
  const stat = await statIfPresent(filePath);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Invalid role skill history file.');
  return fs.readFile(filePath, 'utf8');
}

async function resolveSkillPaths(roleId: string, filename: string) {
  if (!isSafeSkillHistoryRoleId(roleId) || !isRoleSkillMemoryFilename(filename)) {
    throw new Error('Invalid role skill history target.');
  }
  const memoryDirectory = getRoleMemoriesDir(roleId);
  const historyDirectory = path.join(memoryDirectory, ROLE_ASSETS.SKILL_HISTORY_SUBDIR);
  for (const directory of [getRolesRootDir(), getRoleDir(roleId), memoryDirectory, historyDirectory]) {
    const stat = await statIfPresent(directory);
    if (stat && !stat.isDirectory()) throw new Error('Invalid role skill history directory.');
  }
  return {
    current: path.join(memoryDirectory, filename),
    previous: path.join(historyDirectory, filename),
  };
}

/** The caller holds the scoped memory lock for this entry. */
export async function writeRoleSkillWithHistory(roleId: string, filename: string, text: string): Promise<void> {
  const paths = await resolveSkillPaths(roleId, filename);
  const current = await readRegularFile(paths.current);
  if (current === text) return;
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
  if (current === null || current === previous) return null;
  return { previous, current };
}

export async function restoreRoleSkill(roleId: string, filename: string): Promise<boolean> {
  const diff = await readRoleSkillDiff(roleId, filename);
  if (!diff) return false;
  const filePath = path.join(getRoleMemoriesDir(roleId), filename);
  // Preserve the position of other skills within the model's index line budget.
  const indexPath = getRoleMemoryIndexPath(roleId);
  const index = await readRegularFile(indexPath);
  const lines = index === null ? [] : index.split('\n');
  const description = guardText(splitSkillRevision(diff.previous).description, 2_000);
  const entry = scopedIndexEntry(filename, description);
  const position = lines.findIndex(line => line.startsWith(`- [${filename}]`));
  if (position < 0) lines.push(entry);
  else lines[position] = entry;

  await atomicWriteMemoryText(filePath, diff.previous, {
    validate: (readback) => {
      if (readback !== diff.previous) throw new Error('Role skill restore readback mismatch.');
    },
  });
  try {
    if (await readRegularFile(filePath) !== diff.previous) {
      throw new Error('Role skill restore readback mismatch.');
    }
    const updated = lines.join('\n');
    if (updated !== index) await atomicWriteMemoryText(indexPath, updated);
  } catch (error) {
    // Keep the snapshot retryable if publishing the recall entry fails.
    await atomicWriteMemoryText(filePath, diff.current);
    throw error;
  }
  return true;
}
