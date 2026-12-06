import { getSessionManager } from '../services/infra/sessionManager';

export async function ensureCronReceiptThread(input: {
  roleId?: string;
  title: string;
  workingDirectory?: string;
}): Promise<string> {
  const sessionManager = getSessionManager();
  if (input.roleId) {
    const existing = await sessionManager.findLatestExpertThreadSession(input.roleId);
    if (existing) return existing.id;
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
  if (!input.roleId) return session.id;

  // createSession 的 marker 持久化保持兼容性的 non-blocking 语义；cron 回灌必须确认
  // SQL 真能找回这条 thread，否则消息没有稳定归宿，应交给上层 fail-loud。
  const persisted = await sessionManager.findLatestExpertThreadSession(input.roleId);
  if (!persisted) {
    throw new Error(`expert thread was created but its role marker is not queryable (roleId=${input.roleId})`);
  }
  return persisted.id;
}
