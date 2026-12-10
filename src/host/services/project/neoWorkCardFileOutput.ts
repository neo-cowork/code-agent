import { lstatSync } from 'node:fs';
import type { NeoTagRunContext, NeoWorkCard, NeoWorkCardFileRequest, NeoWorkCardRevision } from '../../../shared/contract/tag';
import { isWorkCardFilePath, requestedWorkCardFile, type WorkCardFileReason } from '../../../shared/neoTag/fileOutput';
import { resolveCanonicalRunPath } from '../../runtime/runContext';
import { resolveWorkspacePath } from '../../runtime/workspaceScope';
import { resolveNeoTagFileTarget } from '../../tools/neoTagFileTarget';
import { neoTagFileWriteReceipt } from '../../tools/neoTagToolGuard';
import { getAuthService } from '../auth/authService';
import { getDatabase } from '../core';
import { getProjectService } from './projectService';

type FileOutput = NonNullable<NeoTagRunContext['fileOutput']>;

function currentOwner() {
  return getAuthService().getCurrentUser()?.id ?? null;
}

export function neoWorkCardFileOwner(): string {
  return currentOwner() ?? 'local-user';
}

function authorizedTarget(projectId: string, conversationIds: string[], relativePath: string) {
  try {
    const scope = getProjectService().getWorkspaceScope(projectId);
    if (!scope) return undefined;
    for (const conversationId of conversationIds) {
      const session = getDatabase().getSession(conversationId, { userId: currentOwner() });
      if (session?.projectId !== projectId || !session.workingDirectory
        || resolveCanonicalRunPath(session.workingDirectory) !== scope.primaryRoot) return undefined;
    }
    const absolutePath = resolveNeoTagFileTarget(scope.primaryRoot, relativePath);
    if (!absolutePath || !resolveWorkspacePath(scope, absolutePath, 'read_write')) return undefined;
    return { projectRoot: scope.primaryRoot, absolutePath };
  } catch {
    return undefined;
  }
}

export function prepareNeoWorkCardFileOutput(
  request: NeoWorkCardFileRequest,
  card: Pick<NeoWorkCard, 'projectId' | 'sourceConversationId' | 'requesterUserId'>,
): FileOutput | undefined {
  if (!isWorkCardFilePath(request?.path) || typeof request.allowWrite !== 'boolean'
    || card.requesterUserId !== neoWorkCardFileOwner()) return undefined;
  if (!request.allowWrite) return { path: request.path };
  const target = authorizedTarget(card.projectId, [card.sourceConversationId], request.path);
  return target ? { path: request.path, grant: { ...target, requesterUserId: card.requesterUserId } } : undefined;
}

export function revalidateNeoWorkCardFileOutput(
  card: NeoWorkCard,
  revision: NeoWorkCardRevision,
  conversationId: string,
): FileOutput | undefined {
  const path = requestedWorkCardFile(revision);
  if (!path) return undefined;
  const grant = revision.writeScope.fileGrant;
  if (grant?.requesterUserId !== card.requesterUserId || card.requesterUserId !== neoWorkCardFileOwner()
    || revision.workCardId !== card.id || revision.writeScope.projectId !== card.projectId
    || revision.createdByUserId !== card.requesterUserId
    || revision.writeScope.allowedPaths.length !== 1 || revision.writeScope.allowedPaths[0] !== path
    || revision.writeScope.mode !== 'current_project'
    || !revision.writeScope.canCreateFiles || !revision.writeScope.canModifyFiles) return { path };
  const current = authorizedTarget(card.projectId, [...new Set([card.sourceConversationId, conversationId])], path);
  return current?.absolutePath === grant.absolutePath && current.projectRoot === grant.projectRoot
    ? { path, grant }
    : { path };
}

export function undeliveredWorkCardFileReason(
  context: NeoTagRunContext,
  revision: NeoWorkCardRevision,
  changedFiles: string[],
): WorkCardFileReason | undefined {
  const output = context.fileOutput;
  if (!output) return undefined;
  if (!output.grant) return revision.writeScope.fileGrant
    ? 'WORK_CARD_FILE_SCOPE_UNAVAILABLE'
    : 'WORK_CARD_FILE_NOT_AUTHORIZED';
  const receipt = neoTagFileWriteReceipt(context);
  const target = resolveNeoTagFileTarget(output.grant.projectRoot, output.path);
  if (receipt?.wrote && changedFiles.includes(output.path) && target === output.grant.absolutePath) {
    try {
      if ((lstatSync(target, { throwIfNoEntry: false })?.size ?? 0) > 0) return undefined;
    } catch {
      return 'WORK_CARD_FILE_NOT_WRITTEN';
    }
  }
  return receipt?.reason ?? 'WORK_CARD_FILE_NOT_WRITTEN';
}
