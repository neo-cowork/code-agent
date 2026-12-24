import { SESSION_PROJECT_UNAVAILABLE } from '../../shared/contract/project';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';

export async function ensureCronReceiptThread(input: {
  roleId?: string;
  workspaceSessionId?: string;
  title: string;
  workingDirectory?: string;
}): Promise<string> {
  const sessionManager = getSessionManager();
  if (input.roleId) {
    const result = await sessionManager.resolveExpertHome({
      roleId: input.roleId, title: input.title, workspaceSessionId: input.workspaceSessionId,
    }, true);
    if (result.kind === 'home') return result.sessionId;
    if (result.kind === 'archivedProject') throw new Error(SESSION_PROJECT_UNAVAILABLE);
    createLogger('CronReceipt').warn('Ambiguous expert home, appending without binding');
    return result.candidates[0].sessionId;
  }
  const [{ SessionLifecycleAppService }, { getTaskManager }, { getConfigService }] = await Promise.all([
    import('../app/sessionLifecycleAppService'),
    import('../task'),
    import('../services/core/configService'),
  ]);
  const lifecycle = new SessionLifecycleAppService({
    getTaskManager,
    getConfigService,
    getCurrentSessionId: () => sessionManager.getCurrentSessionId(),
    setCurrentSessionId: (sessionId) => sessionManager.setCurrentSession(sessionId),
    getWorkingDirectory: () => input.workingDirectory,
  });
  const session = await lifecycle.createSession({
    title: input.title,
    workingDirectory: input.workingDirectory,
    expertRoleId: input.roleId,
    activate: false,
  }, 'settings-default');
  return session.id;
}
