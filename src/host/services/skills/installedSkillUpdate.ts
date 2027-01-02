import { createHash } from 'node:crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { SKILL_DRAFT_NAME_CONFLICT, type SkillDraftConfirmResult } from '../../../shared/skillDraftConflict';
import { createLogger } from '../infra/logger';

const logger = createLogger('InstalledSkillUpdate');
const updating = new Set<string>();
const recovering = new Map<string, Promise<boolean>>();

async function statIfPresent(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (!isFileError(error, 'ENOENT')) throw error;
    return null;
  }
}

async function recoverBackup(dir: string, target: string) {
  const replacement = path.join(dir, 'replacement.tmp');
  const original = path.join(dir, 'original.md');
  let step = 'inspect replacement';
  try {
    if (!(await statIfPresent(replacement))?.isFile()) return true;
    step = 'inspect original';
    const saved = await statIfPresent(original);
    if (saved && !saved.isFile()) throw new Error('Invalid original file');
    step = 'inspect installed skill';
    const current = await statIfPresent(target);
    if (!current) {
      if (!saved) throw new Error('Missing original and installed skill');
      step = 'restore original';
      await publishExclusive(original, target);
    }
    if (saved && (!current || current.isFile())) {
      step = 'compare original';
      if ((await fs.readFile(original)).equals(await fs.readFile(target))) {
        step = 'remove duplicate original';
        await fs.rm(original);
      }
    }
    step = 'remove interrupted replacement';
    await fs.rm(replacement);
    step = 'remove empty backup';
    if (!(await fs.readdir(dir)).length) await fs.rmdir(dir);
    return true;
  } catch (error) {
    logger.warn('Skill update recovery failed', { dir, step, error });
    return false;
  }
}

async function scanBackups(folder: string) {
  if (!(await statIfPresent(folder))?.isDirectory()) return true;
  let complete = true;
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('backup-')) {
      if (!await recoverBackup(path.join(folder, entry.name), path.join(folder, 'SKILL.md'))) complete = false;
    }
  }
  return complete;
}

export async function recoverInstalledSkill(folder: string) {
  const key = path.resolve(folder);
  if (updating.has(key)) return false;
  const pending = recovering.get(key);
  if (pending) return pending;
  const recovery = scanBackups(key).catch((error: unknown) => {
    logger.warn('Cannot scan skill backups', { folder, error });
    return false;
  }).finally(() => recovering.delete(key));
  recovering.set(key, recovery);
  return recovery;
}

export async function recoverUserSkills(root: string) {
  try {
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory()) await recoverInstalledSkill(path.join(root, entry.name));
    }
  } catch (error) {
    if (!isFileError(error, 'ENOENT')) logger.warn('Cannot scan user skills for recovery', { root, error });
  }
}

export async function updateInstalledSkill(skillPath: string, content: string, expected: InstalledRevision) {
  const key = path.resolve(path.dirname(skillPath));
  await recovering.get(key);
  if (updating.has(key)) return { success: false, error: SKILL_DRAFT_NAME_CONFLICT };
  updating.add(key);
  try {
    return await replaceInstalledSkill(skillPath, content, expected);
  } finally {
    updating.delete(key);
  }
}

export function isFileError(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}

export interface InstalledRevision {
  revision: string;
  backupRequired: boolean;
}

export function sha256(raw: string | Buffer) {
  return createHash('sha256').update(raw).digest('hex');
}

async function publishExclusive(source: string, target: string): Promise<void> {
  try {
    await fs.link(source, target);
  } catch (error) {
    if (!isFileError(error, 'ENOTSUP') && !isFileError(error, 'EPERM')) throw error;
    if (!(await fs.lstat(source)).isFile()) throw error;
    await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  }
}

// Claim the actual file before checking it. Neither publish nor rollback may
// overwrite a save that appeared at the original path during the operation.
async function replaceInstalledSkill(skillPath: string, content: string, expected: InstalledRevision): Promise<SkillDraftConfirmResult> {
  const conflict = { success: false, error: SKILL_DRAFT_NAME_CONFLICT };
  const dir = await fs.mkdtemp(path.join(path.dirname(skillPath), 'backup-'));
  const original = path.join(dir, 'original.md');
  const replacement = path.join(dir, 'replacement.tmp');
  let held = false;
  let published = false;
  try {
    await fs.writeFile(replacement, content, { flag: 'wx' });
    await fs.rename(skillPath, original);
    held = true;
    if (!(await fs.lstat(original)).isFile() || sha256(await fs.readFile(original)) !== expected.revision) {
      return conflict;
    }
    await publishExclusive(replacement, skillPath);
    published = true;
    return expected.backupRequired ? { success: true, skillPath, backupPath: original } : { success: true, skillPath };
  } catch (error) {
    if (isFileError(error, 'EEXIST') || isFileError(error, 'ENOENT')) return conflict;
    throw error;
  } finally {
    if (held && !published) {
      // A second save wins the path. Keep the displaced version in the backup
      // directory in that case, and on any other failure to restore it.
      try {
        await publishExclusive(original, skillPath);
        held = false;
      } catch (error) {
        if (!isFileError(error, 'EEXIST')) logger.error('Could not restore skill, backup retained', { error });
      }
    }
    await fs.rm(replacement, { force: true });
    if (!held || (published && !expected.backupRequired)) {
      await fs.rm(original, { force: true });
      await fs.rmdir(dir);
    }
  }
}
