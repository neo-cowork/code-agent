import { LEARNING_PIPELINE } from '@shared/constants/memory';
import type { TurnQualityMemoryItem } from '@shared/contract/turnQuality';

const filename = LEARNING_PIPELINE.JOURNAL_FILENAME;

export function isJournalFile(path?: string | null): boolean {
  return path === filename || path?.replaceAll('\\', '/').endsWith('/memory/' + filename) === true;
}

export function isJournalItem(item: TurnQualityMemoryItem): boolean {
  if (item.source?.filePath) return isJournalFile(item.source.filePath);
  return item.entryId === `light:${filename}`
    || item.evidence?.some((record) => isJournalFile(record.filePath)) === true;
}
