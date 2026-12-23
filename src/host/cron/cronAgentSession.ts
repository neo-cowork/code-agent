import { isAbsolute, relative, sep } from 'node:path';
import { getArtifactRefreshMetadata, GROUPING_SOURCE_SESSION_ID } from '../../shared/artifactStandingRefresh';
import type { CronJobAction, CronJobDefinition, CronMailForwardRoute } from '../../shared/contract/cron';
import { CRON_SIDEBAR_PROJECT_METADATA_KEY } from '../../shared/contract/project';
import { MAILBOX_FORWARD } from '../../shared/constants';
import { resolveSessionDefaultModelConfig } from '../services/core/sessionDefaults';
import { readCronSourceSessionId } from './cronAutomationBridge';
import { formatCronAgentSessionTitle, getCronAgentSessionType } from './cronNormalizers';
import { artifactGroupingSourceId } from './cronGroupingSource';
import { cronAgentWorkingDirectory } from './artifactStandingRefresh';
import { siteOriginFromUrl } from '../../shared/utils/browserLoginWall';
import { writeGrantRootFromMetadata } from '../../shared/cronWriteScope';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('CronAgentSession');

function isSameFolderOrDescendant(folder?: string, root?: string): boolean {
  if (!folder || !root || !isAbsolute(folder) || !isAbsolute(root)) return false;
  const fromRoot = relative(root, folder);
  return !isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`);
}

function cronLoginGatedSiteOrigin(definition: CronJobDefinition): string | undefined {
  // Only the explicit renderer consent action writes this field. The
  // loginGatedSiteOrigin candidate used for create/edit warnings is not a
  // pass-through grant and must never reach unattended browser sessions.
  const candidate = definition.metadata?.loginPassThroughOrigin;
  if (typeof candidate !== 'string' || !candidate.trim()) return undefined;
  const normalized = siteOriginFromUrl(candidate.trim());
  try {
    const parsed = new URL(normalized);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Create the dedicated agent session for a cron run. Resolution order:
 * 来源/当前会话模型 → settings 默认模型 → 全局默认；工作目录只取来源会话（产物刷新任务取产物
 * 所在目录），绝不取 UI 当前焦点会话——否则无来源任务每次运行都落到恰好开着的那个聊天的
 * 文件夹、侧栏也把新会话归到它名下（同 cronWriteGrant.sourceSessionWorkingDirectory 的口径）。
 * The session is created read-only; memory off is inherited from the source session.
 */
export async function createCronAgentSession(
  definition: CronJobDefinition,
  action: CronJobAction,
  executionId?: string,
  /** 邮件转交专家：会话标题是去掉 @名字的主题，文件夹是为这封邮件建的那个（附件在里面）。 */
  mailForward?: CronMailForwardRoute,
) {
  const { getSessionManager } = await import('../services');

  const sessionManager = getSessionManager();
  const currentSessionId = sessionManager.getCurrentSessionId();
  const sourceSessionId = readCronSourceSessionId(definition, action);
  // 来源/焦点会话只读 sessions 一行（owner 限定，不 JOIN/不加载 messages）：
  // 查不到（不存在、他人所有、库读失败）就当不可用，不回落 sessionManager.getSession。
  const readSessionRow = async (sessionId: string) => {
    try {
      const [{ getDatabase }, { getAuthService }] = await Promise.all([
        import('../services/core/databaseService'),
        import('../services/auth/authService'),
      ]);
      const userId = getAuthService().getCurrentUser()?.id ?? null;
      return getDatabase().getOwnedSessionRow(sessionId, userId);
    } catch (error) {
      logger.warn('Could not read session row for cron run session; treating it as unavailable', {
        jobId: definition.id,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };
  const rawSourceSession = sourceSessionId ? await readSessionRow(sourceSessionId) : null;
  const sourceSession = rawSourceSession && !rawSourceSession.isArchived && !rawSourceSession.isDeleted
    ? rawSourceSession
    : null;
  const rawCurrentSession = !sourceSession && currentSessionId && currentSessionId !== sourceSessionId
    ? await readSessionRow(currentSessionId)
    : null;
  const currentSession = rawCurrentSession?.isDeleted ? null : rawCurrentSession;
  const baseSession = sourceSession ?? currentSession;
  const sessionType = getCronAgentSessionType(action);
  const originKind = sessionType === 'heartbeat' ? 'heartbeat' : 'cron';
  const loginGatedSiteOrigin = cronLoginGatedSiteOrigin(definition);
  // 写授权（N-RESIDENT-SCHEDULE-KEEPALIVE-DAEMON-FU1）：任务详情面板一键授权的文件夹
  // 随 run 带进会话来源，requestPermission 的放行判定只认这个 host 侧透传值。
  const roleId = mailForward?.roleId ?? ('roleId' in action ? action.roleId : undefined);
  const writeGrantRoot = writeGrantRootFromMetadata(definition.metadata);

  const taskFolder = cronAgentWorkingDirectory(definition, undefined);
  const workingDirectory = action.type === 'demonstration' ? action.folder : mailForward
    ? mailForward.workingDirectory
    : taskFolder ?? sourceSession?.workingDirectory;
  const ordinaryAgent = action.type === 'agent' && !mailForward;
  const canGroupWithSource = ordinaryAgent && definition.runsOn === 'local' && !action.mailboxDigest?.enabled
    && !(definition.schedule.type === 'event' && definition.schedule.source === 'connector');
  const groupingSourceId = canGroupWithSource ? artifactGroupingSourceId(definition.metadata) : undefined;
  const refreshSource = groupingSourceId
    ? (groupingSourceId === sourceSessionId ? rawSourceSession : await readSessionRow(groupingSourceId))
    : null;
  const activeRefreshSource = refreshSource && !refreshSource.isArchived && !refreshSource.isDeleted ? refreshSource : null;
  const groupingSource = getArtifactRefreshMetadata(definition.metadata) ? activeRefreshSource : sourceSession;
  // Keep the legacy runtime project (Project sources also define workspace authority).
  // Snapshot the display group independently, so it never depends on the source being loaded.
  const projectId = ordinaryAgent && !taskFolder ? sourceSession?.pinnedProjectId : undefined;
  const sidebarProjectId = canGroupWithSource && isSameFolderOrDescendant(workingDirectory, groupingSource?.workingDirectory)
    ? groupingSource?.sidebarProjectId ?? groupingSource?.pinnedProjectId : undefined;
  return sessionManager.createSession({
    ...(projectId ? { projectId } : {}),
    title: mailForward?.title || formatCronAgentSessionTitle(definition, sessionType),
    modelConfig: resolveSessionDefaultModelConfig({
      provider: baseSession?.modelConfig.provider,
      model: baseSession?.modelConfig.model,
      temperature: baseSession?.modelConfig.temperature,
      maxTokens: baseSession?.modelConfig.maxTokens,
    }),
    workingDirectory,
    type: sessionType,
    origin: {
      kind: originKind,
      id: definition.id,
      name: definition.name,
      metadata: {
        scheduleType: definition.scheduleType,
        actionType: action.type,
        sourceSessionId,
        ...(sidebarProjectId && sidebarProjectId !== projectId ? { [CRON_SIDEBAR_PROJECT_METADATA_KEY]: sidebarProjectId } : {}),
        ...(refreshSource && !refreshSource.isDeleted ? { [GROUPING_SOURCE_SESSION_ID]: groupingSourceId } : {}),
        ...(loginGatedSiteOrigin ? { loginPassThroughOrigin: loginGatedSiteOrigin } : {}),
        ...(writeGrantRoot ? { writeGrantRoot } : {}),
        // 每封转交邮件是一项独立任务：侧栏据此不把它折进同一自动化的「xN 次运行」。
        ...(mailForward ? { [MAILBOX_FORWARD.JOB_METADATA_KEY]: true } : {}),
        ...(roleId ? { roleId } : {}),
      },
    },
    parentSessionId: sourceSessionId,
    sourceRunId: executionId,
    readOnly: true, memoryMode: (sourceSession?.memoryMode === 'off' || (Boolean(sourceSessionId) && !sourceSession)) ? 'off' : undefined,
  });
}
