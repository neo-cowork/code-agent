import * as fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import * as path from 'node:path';

import { getDefaultWorkDirectory, isLegacyDefaultWorkDirectory } from '../../host/config/configPaths';
import {
  isPlannedSessionWorkDirectory,
  materializeSessionWorkDirectory,
  planSessionWorkDirectory,
} from '../../host/config/sessionWorkDirectory';
import type { CloudRunLedger } from '../../host/services/cloudRun/cloudRunLedger';
import type { MessageAttachment } from '../../shared/contract/message';
import { UNSORTED_PROJECT_ID, type WorkspaceScope } from '../../shared/contract/project';
import type { Session } from '../../shared/contract/session';
import type { WebRouteLogger } from './routeTypes';

interface PlanCloudRunWorkspaceInput {
  cloudRunId: string;
  sessionId: string;
  ledger: CloudRunLedger;
  requestedWorkingDirectory: string | undefined;
  persistedSession: Pick<Session, 'title' | 'projectId' | 'executionMode' | 'workingDirectory' | 'metadata'> | null;
  sessionPreflightReadFailed: boolean;
  runWorkspaceScope: WorkspaceScope | undefined;
  plannedWorkingDirectory?: string;
  prompt: string;
  attachments?: readonly Pick<MessageAttachment, 'name' | 'category'>[];
  reservedPaths: readonly string[];
  /** The folder on the stored session row right now, not a cached copy. */
  readStoredWorkingDirectory: () => string | undefined;
  updateSession?: (
    updates: Pick<Session, 'workingDirectory' | 'updatedAt'>,
    options: { preserveProject: boolean; commit: (write: () => void) => void },
  ) => Promise<void>;
  logger: WebRouteLogger;
}

interface CloudRunWorkspacePlan {
  workspacePath: string;
  /** Call only after this run is registered as the session's active run. */
  materialize(): Promise<{ seededNote?: string }>;
}

export class CloudRunWorkspaceError extends Error {
  readonly code = 'RUN_WORKSPACE_UNAVAILABLE';

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'CloudRunWorkspaceError';
  }
}

function hasExplicitBoundary(session: PlanCloudRunWorkspaceInput['persistedSession']): boolean {
  const metadata = session?.metadata;
  const projectId = session?.projectId?.trim();
  return Boolean((projectId && projectId !== UNSORTED_PROJECT_ID) || session?.executionMode === 'worktree'
    || metadata?.forkWorkspaceScopeV1 !== undefined
    || (metadata?.forkLineage as { workspaceMode?: unknown } | undefined)?.workspaceMode === 'isolated_at_anchor');
}

async function statIfPresent(target: string) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

interface LateCopy {
  cutoff: number;
  seenInLaterSeeds: ReadonlySet<string>;
}

async function seedDirectory(
  source: string,
  destination: string,
  entries: Set<string>,
  late?: LateCopy,
  relativeDir = '',
): Promise<void> {
  for (const entry of await fs.readdir(path.join(source, relativeDir), { withFileTypes: true })) {
    const relative = path.join(relativeDir, entry.name);
    const from = path.join(source, relative);
    const to = path.join(destination, relative);
    if (entry.isDirectory()) {
      // Never traverse a destination symlink imported from the newer run.
      const existing = late && await statIfPresent(to);
      if (existing && !existing.isDirectory()) continue;
      if (!late) {
        await fs.mkdir(to);
        entries.add(relative);
      }
      await seedDirectory(source, destination, entries, late, relative);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      if (late) {
        if (late.seenInLaterSeeds.has(relative) || await statIfPresent(to)) continue;
        const stat = await statIfPresent(from);
        if (!stat || stat.mtimeMs <= late.cutoff) continue;
        await fs.mkdir(path.dirname(to), { recursive: true });
      }
      if (entry.isSymbolicLink()) {
        await fs.symlink(await fs.readlink(from), to);
      } else {
        await fs.copyFile(from, to, fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL);
      }
      entries.add(relative);
    }
  }
}

/**
 * Decides whether this cloud run gets a folder of its own and picks a free name.
 * It writes nothing: another run may still own the session and keep writing to its
 * folder, so copying and repointing the session wait for `materialize()`.
 */
export async function planCloudRunWorkspace(input: PlanCloudRunWorkspaceInput): Promise<CloudRunWorkspacePlan | undefined> {
  const { cloudRunId, sessionId, ledger, persistedSession, logger } = input;
  const record = ledger.getRun(cloudRunId);
  if (record?.sessionId !== sessionId || record.trigger === 'channel' || record.trigger === 'cron'
      || input.sessionPreflightReadFailed || input.runWorkspaceScope || hasExplicitBoundary(persistedSession)) return;
  if (persistedSession && !input.updateSession) return;

  const registered = ledger.listSessionWorkspaces(record.accountId, sessionId).filter((run) => run.runId !== cloudRunId);
  const registeredPaths = new Set(registered.map((run) => run.workspacePath));
  const reserved = new Set(input.reservedPaths.map((dir) => path.resolve(dir)));
  const stored = persistedSession?.workingDirectory?.trim() ?? '';
  const source = stored && !isLegacyDefaultWorkDirectory(stored) ? path.resolve(stored) : undefined;
  const requested = input.requestedWorkingDirectory ? path.resolve(input.requestedWorkingDirectory) : undefined;
  const isOwnPlan = source !== undefined && path.dirname(source) === path.resolve(getDefaultWorkDirectory())
    && isPlannedSessionWorkDirectory(source) && !reserved.has(source);
  if (source && (reserved.has(source) || (!registeredPaths.has(source) && !isOwnPlan))) return;
  const isPriorPlan = requested !== undefined && !reserved.has(requested)
    && registered.some((run) => run.seedEntries !== null && run.predecessorPath === requested);
  if (requested && !registeredPaths.has(requested) && !(isOwnPlan && requested === source) && !isPriorPlan) return;

  // A registered name stays taken for every session, even after its folder is gone:
  // one path must never stand for two runs.
  for (const dir of ledger.listWorkspacePaths()) reserved.add(dir);
  if (source) reserved.add(source);
  const failWith = (workspacePath?: string) => (error: unknown): never => {
    logger.error('[CloudRunWorkspace] Failed to prepare managed cloud run workspace; leaving directory untouched', {
      cloudRunId, sessionId, workspacePath, reason: 'workspace_prepare_failed', error,
    });
    throw new CloudRunWorkspaceError(error);
  };

  const pickFreePath = async (): Promise<string> => {
    const planned = input.plannedWorkingDirectory;
    if (planned && !reserved.has(planned) && !await statIfPresent(planned)) return planned;
    return planSessionWorkDirectory({
      sessionTitle: persistedSession?.title,
      userMessage: input.prompt,
      deferModelTitle: true,
      attachments: input.attachments,
      reservedPaths: [...reserved],
      exhaustedSuffix: cloudRunId.slice(0, 8),
    });
  };

  const seedFromSession = async (workspacePath: string): Promise<{ seededNote?: string }> => {
    // Keep a provenance alias for a pre-cloud session plan without registering
    // that original directory as a run workspace eligible for future cleanup.
    const predecessor = isOwnPlan && !registeredPaths.has(source) ? source : undefined;
    ledger.setWorkspacePath(cloudRunId, workspacePath, predecessor);
    await materializeSessionWorkDirectory(path.dirname(workspacePath));
    // Unlike the normal idempotent materializer, this must never reuse an existing leaf.
    await fs.mkdir(workspacePath);

    const entries = new Set<string>();
    if (source) {
      const stat = await statIfPresent(source);
      if (!stat) {
        logger.info('[CloudRunWorkspace] Previous directory missing; starting empty', { cloudRunId, sessionId, reason: 'previous_workspace_missing' });
      } else {
        if (!stat.isDirectory()) throw new Error('Previous cloud workspace is not a directory');
        await seedDirectory(source, workspacePath, entries);

        const sourceIndex = registered.findIndex((run) => run.workspacePath === source);
        const seen = new Set<string>();
        let nextStart: number | undefined;
        for (let i = sourceIndex; i >= 0; i--) {
          const earlier = registered[i];
          if (!earlier.seedEntries) continue;
          const folder = nextStart === undefined ? null : await statIfPresent(earlier.workspacePath);
          // Created after the next run started: the original folder is gone and
          // something else, possibly another session, now uses its name.
          if (nextStart !== undefined && folder?.isDirectory() && folder.birthtimeMs <= nextStart) {
            await seedDirectory(earlier.workspacePath, workspacePath, entries, { cutoff: nextStart, seenInLaterSeeds: seen });
          }
          // A missing path that a later run received is a deletion, even if a
          // background worker updated the older copy after the newer run started.
          for (const entry of earlier.seedEntries) seen.add(entry);
          nextStart = earlier.startedAt;
        }
      }
    }
    ledger.recordWorkspaceSeed(cloudRunId, entries);
    // The row was read before this run owned the session, and the user can pick
    // another folder at any time. Their choice wins; this run then fails.
    if (persistedSession) {
      await input.updateSession?.({ workingDirectory: workspacePath, updatedAt: Date.now() }, {
        preserveProject: true,
        commit: (write) => {
          if ((input.readStoredWorkingDirectory()?.trim() ?? '') !== stored) {
            throw new Error('Session folder changed while the cloud run was starting');
          }
          write();
        },
      });
    }
    return {
      seededNote: entries.size > 0
        ? 'Files from the previous run were copied into the current working directory; work on these copies, not on earlier paths.'
        : undefined,
    };
  };

  const workspacePath = await pickFreePath().catch(failWith());
  return { workspacePath, materialize: () => seedFromSession(workspacePath).catch(failWith(workspacePath)) };
}
