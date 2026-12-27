import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { splitSkillRevision } from '../../../shared/contract/roleSkillHistory';
import { atomicWriteMemoryText } from '../../memory/atomicMemoryFile';
import { journalScopedMemoryChange } from '../../memory/scopedMemoryJournal';
import { getDatabase } from '../core/databaseService';
import { getRoleMemoriesDir, getRoleMemoryIndexPath } from './roleAssetPaths';
import { guardText, scopedIndexEntry } from './roleAssetService';
import { readRegularFile, readRoleSkillDiff } from './roleSkillHistory';

/** Called under the same entry lock as manual edits and candidate approval. */
export async function restoreRoleSkill(roleId: string, filename: string, entryId: string): Promise<boolean> {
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

  const db = getDatabase();
  const latest = () => db.listMemoryJournal({ entryId, limit: 1 })[0];
  const lastId = latest()?.id;
  let publishedIndex = false;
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
    if (updated !== index) {
      await atomicWriteMemoryText(indexPath, updated);
      publishedIndex = true;
    }
    // The repository can log and swallow insert failures. Verify provenance without
    // adding a fallback header to the user's byte-exact restored file.
    journalScopedMemoryChange(entryId, diff.current, diff.previous, { actor: 'user_manual' });
    const saved = latest();
    if (saved?.actor !== 'user_manual' || saved.id === lastId) {
      throw new Error('Role skill restore journal unavailable.');
    }
  } catch (error) {
    await atomicWriteMemoryText(filePath, diff.current);
    if (publishedIndex) {
      if (index === null) await fs.unlink(indexPath);
      else await atomicWriteMemoryText(indexPath, index);
    }
    throw error;
  }
  return true;
}
