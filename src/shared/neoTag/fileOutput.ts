import type { NeoWorkCardRevision } from '../contract/tag';

export const WORK_CARD_FILE_REASONS = [
  'WORK_CARD_FILE_NOT_AUTHORIZED',
  'WORK_CARD_FILE_SCOPE_UNAVAILABLE',
  'WORK_CARD_FILE_WRITE_DENIED',
  'WORK_CARD_FILE_READ_REQUIRED',
  'WORK_CARD_FILE_NOT_WRITTEN',
] as const;

export type WorkCardFileReason = typeof WORK_CARD_FILE_REASONS[number];

export function workCardFileReason(value?: string | null): WorkCardFileReason | undefined {
  return WORK_CARD_FILE_REASONS.find((code) => code === value);
}

export function requestedWorkCardFile(revision?: NeoWorkCardRevision | null): string | undefined {
  return revision?.expectedOutputs.find((output) => output.kind === 'artifact' && output.projectRelativePath)
    ?.projectRelativePath;
}

export function isWorkCardFilePath(value: unknown): value is string {
  return typeof value === 'string'
    && value === value.trim()
    && !/[\\:*?\[\]{}()!+@<>|"\p{Cc}]/u.test(value)
    && !value.startsWith('~')
    && value.split('/').every((part) => part.length > 0 && part === part.trim() && part !== '.' && part !== '..');
}
