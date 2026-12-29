import { getDefaultWorkDirectory } from '../config/configPaths';
import { mergeArtifactUserState, readArtifactUserState, resolveUserStateArtifact } from '../services/artifactUserState';

export async function handleArtifactUserState(payload: unknown, workspace: string | undefined) {
  if (!payload || typeof payload !== 'object' || !('filePath' in payload) ||
    typeof payload.filePath !== 'string') throw new Error('INVALID_ARTIFACT_USER_STATE');
  let sessionWorkspace: string | undefined;
  if ('sessionId' in payload && typeof payload.sessionId === 'string' && payload.sessionId) {
    const { getSessionManager } = await import('../services/infra/sessionManager');
    sessionWorkspace = (await getSessionManager().getSession(payload.sessionId, 1))?.workingDirectory ?? undefined;
  }
  const target = resolveUserStateArtifact(payload.filePath, [workspace, sessionWorkspace, getDefaultWorkDirectory()]);
  if ('edits' in payload) {
    mergeArtifactUserState(target, payload.edits);
    return undefined;
  }
  return readArtifactUserState(target) ?? {};
}
