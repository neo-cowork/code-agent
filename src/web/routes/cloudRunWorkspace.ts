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

interface PrepareCloudRunWorkspaceInput {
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
  updateSessionWorkingDirectory?: (workingDirectory: string) => Promise<void>;
  logger: WebRouteLogger;
}

function hasExplicitBoundary(session: PrepareCloudRunWorkspaceInput['persistedSession']): boolean {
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

export async function prepareCloudRunWorkspace(input: PrepareCloudRunWorkspaceInput): Promise<{
  workspacePath: string;
  seededNote?: string;
} | undefined> {
  const { cloudRunId, sessionId, ledger, persistedSession, logger } = input;
  const record = ledger.getRun(cloudRunId);
  if (record?.sessionId !== sessionId || record.trigger === 'channel' || record.trigger === 'cron'
      || input.sessionPreflightReadFailed || input.runWorkspaceScope || hasExplicitBoundary(persistedSession)) return;
  if (persistedSession && !input.updateSessionWorkingDirectory) return;

  const registered = ledger.listSessionWorkspaces(record.accountId, sessionId).filter((run) => run.runId !== cloudRunId);
  const registeredPaths = new Set(registered.map((run) => run.workspacePath));
  const reserved = new Set(input.reservedPaths.map((dir) => path.resolve(dir)));
  const stored = persistedSession?.workingDirectory?.trim();
  const source = stored && !isLegacyDefaultWorkDirectory(stored) ? path.resolve(stored) : undefined;
  const requested = input.requestedWorkingDirectory ? path.resolve(input.requestedWorkingDirectory) : undefined;
  const isOwnPlan = source !== undefined && path.dirname(source) === path.resolve(getDefaultWorkDirectory())
    && isPlannedSessionWorkDirectory(source) && !reserved.has(source);
  if (source && (reserved.has(source) || (!registeredPaths.has(source) && !isOwnPlan))) return;
  const isPriorPlan = requested !== undefined && !reserved.has(requested)
    && registered.some((run) => run.seedEntries !== null && run.predecessorPath === requested);
  if (requested && !registeredPaths.has(requested) && !(isOwnPlan && requested === source) && !isPriorPlan) return;

  // Failed preparation still reserves its name but is never a source of late files.
  for (const dir of registeredPaths) reserved.add(dir);
  if (source) reserved.add(source);
  let workspacePath: string | undefined;
  try {
    const planned = input.plannedWorkingDirectory;
    workspacePath = planned && !reserved.has(planned) && !await statIfPresent(planned)
      ? planned
      : await planSessionWorkDirectory({
        sessionTitle: persistedSession?.title,
        userMessage: input.prompt,
        deferModelTitle: true,
        attachments: input.attachments,
        reservedPaths: [...reserved],
      });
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
          if (nextStart !== undefined && (await statIfPresent(earlier.workspacePath))?.isDirectory()) {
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
    if (persistedSession) await input.updateSessionWorkingDirectory?.(workspacePath);
    return {
      workspacePath,
      seededNote: entries.size > 0
        ? 'Files from the previous run were copied into the current working directory; work on these copies, not on earlier paths.'
        : undefined,
    };
  } catch (error) {
    logger.error('[CloudRunWorkspace] Failed to prepare managed cloud run workspace; leaving directory untouched', {
      cloudRunId, sessionId, workspacePath, reason: 'workspace_prepare_failed', error,
    });
    throw error;
  }
}
