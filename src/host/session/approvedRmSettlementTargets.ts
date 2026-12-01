import { lstatSync } from 'node:fs';
import { BACKGROUND_TASK_MAX_LEFTOVER_PATHS } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('ApprovedRmSettlementTargets');

/** Files and directories share the same cap value but separate budgets: directory operands of a failed rm can never displace file operands that were the record's original contract. */
interface RunTargets {
  files: Set<string>;
  directories: Set<string>;
}

const targetsBySession = new Map<string, Map<string | undefined, RunTargets>>();

export function recordApprovedRmSettlementTargets(
  sessionId: string | undefined,
  runId: string | undefined,
  paths: readonly string[],
  source: 'approval' | 'unfinished_rm' = 'approval',
  options?: { includeDirectories?: boolean },
): void {
  if (!sessionId || paths.length === 0) return;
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
  // Nothing new (no target left, already tracked, or at the cap): an already tracked run keeps its record.
  if (targets.files.size + targets.directories.size === trackedBefore) return;
  runs.set(runId, targets);
  targetsBySession.set(sessionId, runs);
  logger.info('Approved rm settlement targets recorded', {
    sessionId, runId, targetCount: targets.files.size + targets.directories.size, source,
  });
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
): string[] {
  const runs = targetsBySession.get(sessionId);
  const targets = runs?.get(runId);
  if (!targets) return [];
  runs?.delete(runId);
  if (!runs?.size) targetsBySession.delete(sessionId);
  const leftovers = check ? [...targets.files, ...targets.directories].filter((path) => {
    try {
      lstatSync(path);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
  }) : [];
  logger.info('Approved rm settlement targets consumed', { sessionId, runId, entry, checked: check, leftoverCount: leftovers.length });
  return leftovers;
}
