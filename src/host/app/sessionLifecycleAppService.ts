import { isTerminalTaskStatus } from '../../shared/contract/backgroundTask';
import { getBackgroundTaskLedger } from '../task/backgroundTaskLedger';
import { releaseLspOwnerBestEffort } from '../services/infra/lspSessionOwnerRelease';
import { projectDurableRunToSessionPayload, type DurableRunReadService } from './durableRunReadService';
import { listActionablePendingInputSessionIds } from './sessionActionablePendingInput';
import type { Session } from '../../shared/contract';
import type { CreateSessionConfig } from '../../shared/contract/appService';
import {
  EXPERT_THREAD_METADATA_KEY,
  isWorkingTaskStatus,
  type ExpertRosterActivity,
  type ExpertRosterActivityRequest,
  type ExpertRosterChat,
  type PersistedExpertThread,
} from '../../shared/contract/expertThread';
import { normalizeAgentEngineSession } from '../../shared/contract/agentEngine';
import type { TaskManager } from '../task';
import type { ConfigService } from '../services';
import { getSessionManager, type SessionWithMessages } from '../services';
import { listCurrentOwnerRosterCandidates, readLatestVisibleUserMessages } from '../services/infra/sessionExpertHomes';
import { describeCurrentTask } from '../services/roleAssets/visibleWorkText';
import { loadStreamSnapshotForSession } from './streamSnapshotLoader';
import { rehydrateModelOverrideFromSession } from '../session/modelOverridePersistence';
import { resolveSessionDefaultModelConfig } from '../services/core/sessionDefaults';
import { isExternalAgentEngine } from '../services/agentEngine';
import { getUserBrowserLinkService } from '../services/surfaceExecution/UserBrowserLinkService';
import { getManagedBrowserProviderAdapter } from '../services/surfaceExecution/ManagedBrowserProviderAdapter';
import { createLogger } from '../services/infra/logger';
import { withSettingsPermissionDefault } from '../permissions/modes';
import type { SessionCreateOptions } from '../services/infra/sessionManager';
import { getWorkspaceWorktreeService, WorktreeServiceError } from '../services/worktree/workspaceWorktreeService';

const logger = createLogger('SessionLifecycleAppService');

type SessionLifecycleDependencies = {
  getTaskManager: () => TaskManager;
  hasActiveRun?: (sessionId: string) => boolean;
  durableRunReadService?: Pick<DurableRunReadService, 'hasActiveSessionRoot'> & Partial<Pick<DurableRunReadService, 'readSessionReplay'>>;
  getConfigService: () => ConfigService | null;
  getCurrentSessionId: () => string | null;
  setCurrentSessionId: (id: string) => void;
  getWorkingDirectory: () => string | undefined;
};

export class SessionLifecycleAppService {
  constructor(private readonly deps: SessionLifecycleDependencies) {}

  private async endPreviousUserBrowserRun(nextSessionId: string): Promise<void> {
    const previousSessionId = this.deps.getCurrentSessionId();
    if (previousSessionId && previousSessionId !== nextSessionId) {
      await getUserBrowserLinkService().end(previousSessionId, 'session-switch').catch((error) => {
        logger.warn('Failed to end user browser run while switching sessions', {
          previousSessionId,
          nextSessionId,
          message: error instanceof Error ? error.message : String(error),
        });
      });
      // The login archive stays with the conversation. Switching chats ends the
      // user-browser run only. The next isolated launch seeds a fresh jar from
      // that archive. Deleting the session still clears it.
    }
    getManagedBrowserProviderAdapter().activateConversationResumeState(nextSessionId);
  }

  async expertHomeLinks(id: string) {
    const tasks = this.deps.getTaskManager();
    const links = getSessionManager().expertHomeLinks(id, sessionId => {
      const { status } = tasks.getSessionState(sessionId);
      return (status !== 'idle' && status !== 'error') || tasks.hasActivePrimaryRun(sessionId)
        || !!this.deps.hasActiveRun?.(sessionId)
        || getBackgroundTaskLedger().listTasks({ sessionId }).some(task => !isTerminalTaskStatus(task.status));
    });
    for (const side of links.sides) {
      side.busy ||= !!await this.deps.durableRunReadService?.hasActiveSessionRoot(side.sessionId);
    }
    return links;
  }

  async expertRosterActivity(request: ExpertRosterActivityRequest = {}): Promise<ExpertRosterActivity> {
    const tasks = this.deps.getTaskManager();
    const candidates = listCurrentOwnerRosterCandidates();
    if (candidates.length === 0) return {};

    const pendingInputSessionIds = listActionablePendingInputSessionIds();
    const activeBgBySession = new Set<string>();
    const waitingBgBySession = new Set<string>();
    for (const task of getBackgroundTaskLedger().listTasks()) {
      if (!task.sessionId) continue;
      if (!isTerminalTaskStatus(task.status)) activeBgBySession.add(task.sessionId);
      if (task.status === 'waiting_input') waitingBgBySession.add(task.sessionId);
    }

    const drafts = new Set(request.draftSessionIds);
    // Role ids are user-chosen; a Map keeps ids such as "constructor" from hitting Object.prototype.
    const byRole = new Map<string, ExpertRosterChat[]>();
    const active: ExpertRosterChat[] = [];
    for (const candidate of candidates) {
      const { sessionId, roleId, kind, title, workspace, workspaceKey, bound, updatedAt, status, origin } = candidate;
      const { status: taskStatus } = tasks.getSessionState(sessionId);
      let working = isWorkingTaskStatus(taskStatus);
      let parked = false;
      let waiting = pendingInputSessionIds.has(sessionId) || waitingBgBySession.has(sessionId);

      if (this.deps.durableRunReadService?.readSessionReplay) {
        const run = await this.deps.durableRunReadService.readSessionReplay(sessionId, () => ({
          status: status === 'running' || status === 'paused' ? status : 'idle',
          updatedAt,
        }));
        const projected = projectDurableRunToSessionPayload(run, origin);
        waiting ||= projected.durableWaitingInput === true;
        working ||= projected.status === 'running';
        parked = (run.status === 'waiting' || run.status === 'paused') && projected.status !== 'running';
      }
      working ||= !!await this.deps.durableRunReadService?.hasActiveSessionRoot(sessionId, { excludeParked: true });
      // The registry can keep the slot of a run that is parked until the user continues it.
      working ||= !parked && (tasks.hasActivePrimaryRun(sessionId) || !!this.deps.hasActiveRun?.(sessionId));
      const busy = (working && taskStatus !== 'paused') || activeBgBySession.has(sessionId);

      if (!busy && !waiting && (kind === 'wake' || (kind === 'other' && !drafts.has(sessionId)))) continue;

      const chat: ExpertRosterChat = {
        sessionId,
        title,
        workspace,
        updatedAt,
        kind,
        busy,
        waiting,
        ...(kind === 'home' && workspaceKey !== undefined ? { workspaceKey } : {}),
        ...(bound ? { bound: true } : {}),
      };
      if (busy || waiting) active.push(chat);
      const chats = byRole.get(roleId);
      if (chats) chats.push(chat);
      else byRole.set(roleId, [chat]);
    }

    const requests = readLatestVisibleUserMessages(active.map((chat) => chat.sessionId));
    for (const chat of active) {
      const currentTask = describeCurrentTask(requests.get(chat.sessionId) ?? '');
      if (currentTask) chat.currentTask = currentTask;
    }

    return Object.fromEntries(byRole);
  }

  async createSession(config?: CreateSessionConfig, permissionModeSource?: 'settings-default'): Promise<Session> {
    if (!this.deps.getConfigService()) throw new Error('Services not initialized');

    const sessionManager = getSessionManager();
    const hasExplicitWorkingDirectory = Object.prototype.hasOwnProperty.call(config ?? {}, 'workingDirectory');
    const requestedWorkingDirectory = typeof config?.workingDirectory === 'string'
      ? config.workingDirectory.trim()
      : undefined;
    const workingDirectory = hasExplicitWorkingDirectory
      ? requestedWorkingDirectory
      : this.deps.getWorkingDirectory();

    const requestedEngine = normalizeAgentEngineSession(config?.engine);
    if (config?.engine && isExternalAgentEngine(requestedEngine.kind)) {
      throw new Error('External Agent Engine selection must be done after creating a manual chat session.');
    }

    const projectId = config?.projectId?.trim() || undefined;
    let effectiveWorkingDirectory = workingDirectory;
    const effectiveExecutionMode = config?.executionMode === 'worktree' ? 'worktree' as const : 'local' as const;
    let createdWorktreeId: string | null = null;

    if (effectiveExecutionMode === 'worktree') {
      const worktreeService = getWorkspaceWorktreeService();
      const repos = await worktreeService.detectProjectGitRepos(projectId, workingDirectory);
      const primaryGitRepo = repos.find((repo) => repo.isGitRepo && repo.hasCommits && repo.repoRoot);
      if (!primaryGitRepo?.repoRoot) {
        throw new WorktreeServiceError(
          'WORKTREE_NOT_GIT_REPO',
          'Cannot start an isolated copy session without an initialized git repository.',
        );
      }
      const wt = await worktreeService.createWorktree({
        projectId,
        repoRoot: primaryGitRepo.repoRoot,
        kind: 'session',
        name: config?.title,
      });
      createdWorktreeId = wt.id;
      effectiveWorkingDirectory = wt.worktreePath;
    }

    const createOptions: SessionCreateOptions = {
      title: config?.title || 'New Session',
      modelConfig: resolveSessionDefaultModelConfig(),
      workingDirectory: effectiveWorkingDirectory,
      projectId,
      engine: config?.engine ? requestedEngine : undefined,
      metadata: config?.metadata,
      memoryMode: config?.memoryMode,
      executionMode: effectiveExecutionMode,
    };
    let session: Session;
    try {
      session = await sessionManager.createSession(
        permissionModeSource === 'settings-default' ? withSettingsPermissionDefault(createOptions) : createOptions,
      );
    } catch (error) {
      if (createdWorktreeId) {
        await getWorkspaceWorktreeService().discardWorktree(createdWorktreeId).catch((rollbackErr) => {
          logger.warn('Failed to rollback session worktree after session creation error', {
            worktreeId: createdWorktreeId,
            error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
          });
        });
      }
      throw error;
    }

    if (createdWorktreeId) {
      try {
        getWorkspaceWorktreeService().bindWorktreeSession(createdWorktreeId, session.id);
      } catch (error) {
        logger.warn('Failed to bind session id to worktree record', {
          worktreeId: createdWorktreeId,
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const expertRoleId = config?.expertRoleId?.trim();
    if (expertRoleId) {
      const marker: PersistedExpertThread = { roleId: expertRoleId, setAt: Date.now() };
      try {
        const persisted = await sessionManager.patchSessionMetadata(session.id, {
          [EXPERT_THREAD_METADATA_KEY]: { ...marker },
        });
        if (persisted) {
          session.metadata = {
            ...(session.metadata ?? {}),
            [EXPERT_THREAD_METADATA_KEY]: { ...marker },
          };
        } else {
          logger.warn('Expert thread marker was not persisted because the session does not exist', {
            sessionId: session.id,
            roleId: expertRoleId,
          });
        }
      } catch (error) {
        logger.warn('Failed to persist expert thread marker (non-blocking)', {
          sessionId: session.id,
          roleId: expertRoleId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (config?.activate === false) {
      return session;
    }

    await this.endPreviousUserBrowserRun(session.id);
    sessionManager.setCurrentSession(session.id);
    this.deps.setCurrentSessionId(session.id);

    const taskManager = this.deps.getTaskManager();
    taskManager.cleanup(session.id);
    taskManager.setCurrentSessionId(session.id);
    const orchestrator = taskManager.getOrCreateCurrentOrchestrator(session.id);
    if (orchestrator && effectiveWorkingDirectory?.trim()) {
      orchestrator.setWorkingDirectory(effectiveWorkingDirectory);
    }

    return session;
  }

  async loadSession(sessionId: string): Promise<SessionWithMessages> {
    const session = await getSessionManager().restoreSession(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);

    await this.endPreviousUserBrowserRun(sessionId);
    this.deps.setCurrentSessionId(sessionId);

    const taskManager = this.deps.getTaskManager();
    taskManager.setCurrentSessionId(sessionId);
    if (session.messages && session.messages.length > 0
      && !taskManager.setSessionContextIfIdle(sessionId, session.messages, { treatQueuedAsIdle: true })) {
      // 打开一个正在跑的 cron/automation 会话：不能把活跑的历史数组换掉，
      // 否则 run 收尾从 orchestrator.getMessages() 读到旧快照，digest 丢成空 artifacts。
      // queued 也照旧灌（treatQueuedAsIdle）：排队任务还没开跑，没有活历史可毁。
      logger.info('Session context hydration skipped: live run', { sessionId });
    }

    const orchestrator = taskManager.getOrCreateCurrentOrchestrator(sessionId);
    if (orchestrator && session.workingDirectory?.trim()) {
      orchestrator.setWorkingDirectory(session.workingDirectory);
    }

    rehydrateModelOverrideFromSession(session);
    const streamSnapshot = loadStreamSnapshotForSession(session);
    return streamSnapshot?.sessionId === session.id
      ? { ...session, streamSnapshot }
      : session;
  }

  async closeSession(sessionId: string): Promise<void> {
    // Owner-scoped lookup without restoring the chat or changing the active session.
    if (!getSessionManager().sessionExists(sessionId)) {
      throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' });
    }
    // Waiting roots survive restarts. Check live state last, immediately before invalidation.
    const activeRoot = await this.deps.durableRunReadService?.hasActiveSessionRoot(sessionId);
    const tasks = this.deps.getTaskManager();
    const { status } = tasks.getSessionState(sessionId);
    if (activeRoot || this.deps.hasActiveRun?.(sessionId) || tasks.hasActivePrimaryRun(sessionId)
      || (status !== 'idle' && status !== 'error')
      || getBackgroundTaskLedger().listTasks({ sessionId }).some(task => !isTerminalTaskStatus(task.status))) {
      throw Object.assign(new Error('SESSION_BUSY'), { code: 'SESSION_BUSY' });
    }
    await releaseLspOwnerBestEffort(sessionId, 'session-close');
  }

  async deleteSession(sessionId: string): Promise<void> {
    const sessionManager = getSessionManager();
    const currentSessionId = this.deps.getCurrentSessionId();
    await sessionManager.deleteSession(sessionId);

    if (sessionId === currentSessionId) {
      const newSession = await sessionManager.createSession({
        title: 'New Session',
        modelConfig: resolveSessionDefaultModelConfig(),
      });
      sessionManager.setCurrentSession(newSession.id);
      this.deps.setCurrentSessionId(newSession.id);
    }
  }
}
