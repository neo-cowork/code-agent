import { lstatSync } from 'node:fs';
import type { DeletePrivacyFolder } from '../../shared/contract/backgroundTask';
import { BACKGROUND_TASK_MAX_LEFTOVER_PATHS } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('ApprovedRmSettlementTargets');

/** A reported delete failure whose file cannot be named; it only keeps the run from settling as completed. */
export interface UncertainDelete {
  /** Every file that could be the failed one, narrowed by what is known: one of them disappearing later settles the failure. */
  files: string[];
  /** Set when the folder was computed, so `files` is a guess: only all of them disappearing, or this same command succeeding later, settles it. */
  unlocated?: string;
}

/** Files and directories share the same cap value but separate budgets: directory operands of a failed rm can never displace file operands that were the record's original contract. */
interface RunTargets {
  files: Set<string>;
  directories: Set<string>;
  uncertain?: UncertainDelete[];
  privacyBlockedFiles?: Map<string, DeletePrivacyFolder>;
}

const targetsBySession = new Map<string, Map<string | undefined, RunTargets>>();

export function recordApprovedRmSettlementTargets(
  sessionId: string | undefined,
  runId: string | undefined,
  paths: readonly string[],
  source: 'approval' | 'unfinished_rm' | 'delete_failure' = 'approval',
  options?: { includeDirectories?: boolean; uncertain?: UncertainDelete[] },
): void {
  if (!sessionId || (!paths.length && !options?.uncertain?.length)) return;
  const runs = targetsBySession.get(sessionId) ?? new Map<string | undefined, RunTargets>();
  const targets = runs.get(runId) ?? { files: new Set<string>(), directories: new Set<string>() };
  let otherRunFileCount = 0;
  let otherRunDirectoryCount = 0;
  for (const [otherRunId, other] of runs) {
    if (otherRunId === runId) continue;
    otherRunFileCount += other.files.size;
    otherRunDirectoryCount += other.directories.size;
  }
  const trackedBefore = targets.files.size + targets.directories.size;
  for (const path of paths) {
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isFile()) {
        if (otherRunFileCount + targets.files.size < BACKGROUND_TASK_MAX_LEFTOVER_PATHS) targets.files.add(path);
      } else if (stat?.isDirectory() && options?.includeDirectories === true
        && otherRunDirectoryCount + targets.directories.size < BACKGROUND_TASK_MAX_LEFTOVER_PATHS) {
        targets.directories.add(path);
      }
    } catch {
      // Only track paths whose presence at record time is known.
    }
  }
  // A relative failure after a conditional chdir has no safe retry path. Only a
  // present-to-absent transition can show a subsequent removal, never an absent sibling.
  const groups = targets.uncertain ??= [];
  const before = groups.length;
  for (const group of options?.uncertain ?? []) {
    if (groups.length >= BACKGROUND_TASK_MAX_LEFTOVER_PATHS) break;
    const present = group.files.filter((file) => {
      try {
        return Boolean(lstatSync(file, { throwIfNoEntry: false }));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return false;
        logger.warn('Cannot confirm delete candidate state', { sessionId, runId, code });
        return true;
      }
    });
    if (present.length || group.unlocated) groups.push({ ...group, files: present });
  }
  // Nothing new (no target left, already tracked, or at the cap): an already tracked run keeps its record.
  if (targets.files.size + targets.directories.size === trackedBefore && groups.length === before) return;
  runs.set(runId, targets);
  targetsBySession.set(sessionId, runs);
  logger.info('Approved rm settlement targets recorded', {
    sessionId, runId, targetCount: targets.files.size + targets.directories.size, source,
  });
}

export function recordApprovedRmPrivacyDenial(
  sessionId: string,
  runId: string,
  denial: { path: string; folder: DeletePrivacyFolder; diagnostic: string },
): void {
  const runs = targetsBySession.get(sessionId) ?? new Map<string | undefined, RunTargets>();
  const targets: RunTargets = runs.get(runId) ?? { files: new Set<string>(), directories: new Set<string>() };
  targets.privacyBlockedFiles ??= new Map();
  if (targets.privacyBlockedFiles.size < BACKGROUND_TASK_MAX_LEFTOVER_PATHS) {
    targets.privacyBlockedFiles.set(denial.path, denial.folder);
  }
  runs.set(runId, targets);
  targetsBySession.set(sessionId, runs);
  logger.info(denial.diagnostic, { sessionId, runId, cause: 'filesAndFolders' });
}

/** The command whose delete failed in a folder nobody could name ran again and succeeded. */
export function settleUnlocatedDelete(sessionId: string, runId: string | undefined, command: string): void {
  const targets = targetsBySession.get(sessionId)?.get(runId);
  if (targets?.uncertain) targets.uncertain = targets.uncertain.filter((group) => group.unlocated !== command);
}

export function hasApprovedRmSettlementTargets(sessionId: string, runId?: string): boolean {
  return targetsBySession.get(sessionId)?.has(runId) ?? false;
}

/** Consume a single run's record. An inaccessible path cannot confirm the file is gone. */
export function takeApprovedRmLeftovers(
  sessionId: string,
  runId: string | undefined,
  entry: 'web' | 'desktop' | 'delegated',
  check: boolean,
  includeDeleted = false,
): { unresolvedDelete?: boolean; leftoverPaths: string[]; deletedPaths?: string[]; deletePrivacyFolder?: DeletePrivacyFolder } {
  const runs = targetsBySession.get(sessionId);
  const targets = runs?.get(runId);
  if (!targets) return { leftoverPaths: [] };
  runs?.delete(runId);
  if (!runs?.size) targetsBySession.delete(sessionId);
  const candidates = new Set([...targets.files, ...(targets.privacyBlockedFiles?.keys() ?? []), ...targets.directories]);
  const remains = (path: string) => {
    try {
      lstatSync(path);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
  };
  const leftovers = check ? [...candidates].filter(remains) : [];
  const unresolvedDelete = check && targets.uncertain?.some(({ files, unlocated }) =>
    (unlocated ? files.length === 0 || files.some(remains) : files.every(remains)));
  logger.info('Approved rm settlement targets consumed', { sessionId, runId, entry, checked: check, leftoverCount: leftovers.length });
  const deletePrivacyFolder = leftovers.slice(0, BACKGROUND_TASK_MAX_LEFTOVER_PATHS)
    .map((path) => targets.privacyBlockedFiles?.get(path)).find((folder) => folder !== undefined);
  const deletedPaths = includeDeleted && check && !unresolvedDelete && leftovers.length === 0 && candidates.size > 0 ? [...candidates] : undefined;
  return {
    leftoverPaths: leftovers,
    ...(unresolvedDelete ? { unresolvedDelete } : {}),
    ...(deletedPaths ? { deletedPaths } : {}),
    ...(deletePrivacyFolder ? { deletePrivacyFolder } : {}),
  };
}
