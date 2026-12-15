import { createHash } from 'node:crypto';
import { createLogger } from '../services/infra/logger';
import {
  archiveMemoryFile,
  readMemoryFile,
  rebuildLightMemoryIndex,
  sanitizeLightMemoryFilename,
  writeLightMemoryFile,
  type LightMemoryFile,
} from './lightMemoryIpc';
import { classifyAgainstManualEntries, listActiveManualEntries } from './manualMemoryClassifier';
import type { MemoryEntry, MemoryEntryUpdateRequest } from '../../shared/contract/memory';

const logger = createLogger('ManualMemoryGuard');

export function normalizeForCompare(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

type GuardOutcome = 'proceed' | 'skipped-equivalent' | 'diverted-to-candidate' | 'skipped-known';

/** Writers the same-name guard lets refresh a file they wrote themselves. */
const AUTOMATIC_WRITERS = ['session-judge', 'role-writeback'] as const;

type GuardInput = Pick<LightMemoryFile, 'filename' | 'name' | 'description' | 'type' | 'content'>
  & { source: typeof AUTOMATIC_WRITERS[number] };

export function isAutomaticWriterSource(source: string | undefined): boolean {
  return (AUTOMATIC_WRITERS as readonly string[]).includes(source ?? '');
}

const USER_EDITABLE_FIELDS = ['title', 'summary', 'content', 'kind', 'scope', 'projectPath'] as const;

/**
 * Source to write back when a memory entry is updated. A user edit of an automatic writer's text (Settings
 * edit, undo restore, memory_amend correction) makes the file the user's: the writer's source is dropped, so
 * its next same-name write diverts to a candidate instead of replacing the edit. Status-only updates (archive,
 * forget, approve, reject, restore) keep the source, so the writer can still refresh its own fact (PR#4787 I1).
 */
export function sourceAfterEntryUpdate(
  source: string | undefined,
  current: MemoryEntry,
  request: MemoryEntryUpdateRequest,
): string | undefined {
  if (!isAutomaticWriterSource(source)) return source;
  const text = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const edited = USER_EDITABLE_FIELDS.some((field) => request[field] !== undefined && text(request[field]) !== text(current[field]));
  return edited ? undefined : source;
}

export async function reconcileManualMemoryWrite(input: GuardInput): Promise<GuardOutcome> {
  const current = await readMemoryFile(input.filename, { strict: true });
  // An automatic writer may only overwrite a file it wrote itself. Manual entries, user-confirmed
  // rules (granted Write / MemoryWrite, no source) and other writers' files are kept byte-identical.
  if (current && current.source !== input.source) {
    const target = { filename: current.filename, source: input.source };
    if (normalizeForCompare(input.content) === normalizeForCompare(current.content)) {
      logger.info('skipped-equivalent', target);
      return 'skipped-equivalent';
    }
    // Only a manual entry is archived when its candidate is approved, so only it gets a supersedes link;
    // other files keep no link that would promise a replacement. Manual entries use lowercase filenames.
    const supersedes = current.source === 'manual' ? current.filename.toLowerCase() : undefined;
    return divertToCandidate(input, supersedes, current.filename);
  }

  const manualEntries = await listActiveManualEntries();
  if (manualEntries.length === 0) return 'proceed';
  const relation = await classifyAgainstManualEntries(manualEntries, input);
  if (relation.label === 'independent') return 'proceed';
  if (relation.label === 'equivalent') {
    // The manual entry already holds this fact. A same-named auto file with different text is
    // stale though: let the normal auto-vs-auto overwrite refresh it instead of leaving it in conflict.
    if (current && normalizeForCompare(current.content) !== normalizeForCompare(input.content)) return 'proceed';
    logger.info('skipped-equivalent', { filename: relation.filename, source: input.source, semantic: true });
    return 'skipped-equivalent';
  }
  return divertToCandidate(
    input,
    relation.filename ? relation.filename.toLowerCase() : undefined,
    relation.filename ?? undefined,
    relation.reason ?? 'semantic-conflict',
  );
}

async function divertToCandidate(
  input: GuardInput,
  supersedes: string | undefined,
  targetFilename: string | undefined,
  reason?: string,
): Promise<GuardOutcome> {
  const hash = createHash('sha256').update(normalizeForCompare(input.content)).digest('hex').slice(0, 8);
  const pending = sanitizeLightMemoryFilename(targetFilename ?? input.filename, `-pending-${hash}`);
  const target = { filename: targetFilename ?? null, source: input.source };
  try {
    await writeLightMemoryFile({
      ...input,
      filename: pending,
      status: 'candidate',
      // Automatic writers here target the global store; a `type: project` fact must still be approvable (no project binding).
      scope: 'global',
      ...(supersedes ? { supersedes } : {}),
    }, { createOnly: true });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.code !== 'EEXIST' || failure.syscall !== 'link') throw error;
    logger.info('skipped-known', { ...target, pending });
    return 'skipped-known';
  }

  logger.info('diverted-to-candidate', { ...target, pending, ...(reason ? { reason } : {}) });
  await rebuildLightMemoryIndex();
  const { getDatabase } = await import('../services/core/databaseService');
  const db = getDatabase();
  if (db.isReady) {
    const { rebuildMemoryMirrorFromLightFiles } = await import('../memory/memoryEntryRuntime');
    await rebuildMemoryMirrorFromLightFiles(db);
  }
  return 'diverted-to-candidate';
}

export async function archiveSupersededManualMemory(file: LightMemoryFile): Promise<LightMemoryFile | null> {
  const filename = file.supersedes;
  if (!filename || filename === file.filename) return null;

  const target = await readMemoryFile(filename, { strict: true });
  if (target?.source !== 'manual' || target.type === 'directive' || (target.status ?? 'active') !== 'active') {
    logger.info('Superseded manual memory is missing or no longer eligible for archival', {
      filename,
      replacement: file.filename,
    });
    return null;
  }
  return archiveMemoryFile(filename, file.filename);
}
