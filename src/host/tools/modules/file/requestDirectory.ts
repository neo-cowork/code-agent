// ============================================================================
// request_directory — agent 中途申请把工作区外的一个目录加为 Project Source
// ============================================================================
//
// 复用 B2 停车挂起机制（pending_approvals，kind='directory_access'）：
// canUseTool() 桥接到 AgentOrchestrator.requestPermission()，该方法对
// type==='directory_access' 一律走停车挂起（不论 attended/unattended，
// 见 agentOrchestrator.ts 的 requestPermission 分支），用户在收件箱/会话卡
// 批准或拒绝。批准后本工具自己完成授权落地（folder trust + Project Source），
// 与 ProjectSettingsDialog 手动加目录走的是同一条 ProjectService.updateProject
// 路径——orchestrator 侧的停车挂起机制保持对 kind 无感知，不耦合项目服务。
//
// 生效范围：WorkspaceScope 在每个 run 开始时从 ProjectService 重新读取一次并
// 冻结（见 runContext.ts），当前 run 中途拿到的授权不会回填本轮已冻结的
// scope——从下一条消息开始的新 run 才会看到新增的 Project Source。
// ============================================================================

import path from 'node:path';
import { stat } from 'node:fs/promises';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { resolveWorkspacePath, canonicalizeWorkspacePath } from '../../../runtime/workspaceScope';
import { isLegacyBackgroundAuthorityScope } from '../../../runtime/workspaceAuthority';
import { getProjectService } from '../../../services/project/projectService';
import { getPermissionModeManager } from '../../../permissions/modes';
import { isTaskOutputPathAuthorized } from '../../../permissions/taskOutputDirectory';
import { setFolderTrust } from '../../../security/folderTrustService';
import { isEmergencyStopActive } from '../../../security/emergencyStop';
import { getLocale } from '../../../platform/appPaths';
import { emergencyStopMessage } from '../../../../shared/i18n/emergencyStop';
import { resolveInputPath } from '../../utils/resolveInputPath';
import type { ProjectSourceInput, ProjectSourceAccess } from '../../../../shared/contract/project';
import { requestDirectorySchema as schema } from './requestDirectory.schema';

/**
 * NO_PROJECT 的模型指引。拒的只是「把目录加进对话」这一件事：没有项目文件夹的对话没有地方可加，
 * 所以不问用户。目录里的文件照样能用文件工具直接读，写入照常走写入确认（无文件夹会话真跑实测，
 * Web 版也是这条路）——指引只陈述这两条事实并要求写进汇报，不替任务决定做不做得下去：用户点名的
 * 方法算不算任务要求由派单那方定（DELEGATED_METHOD_REQUIREMENT），工具不知道；但后台任务的汇报
 * 是主会话唯一看得到的东西，这条可行的继续方式得随汇报带过去。
 * 其余「怎么继续」一概不让模型自己编：工具看不到用户用的是哪种客户端（桌面版能给新对话选文件夹，
 * Web 版不能），系统提示词也不告诉模型。真跑里模型自己补的「到工作区设置里加目录，加好再试」
 * 「换个对话再跑」在 Web 版都办不到。这条指引只到得了调用它的那个模型；收工汇报由主会话另写一轮，
 * 那一跳由 foregroundWake 的 nextStepRule 管。
 * approved=true：用户已在卡片上点了允许，但复核时项目已不在，授权没能落地。
 */
function noProjectRefusal(path: string, approved: boolean): ToolResult<string> {
  const said = 'Tell the user in plain words, in their own language, that this folder could not be added '
    + 'to the conversation';
  const route = 'Say that the files in that folder can still be read and written directly, with writing going '
    + 'through the usual write confirmation. Do not say that the user declined anything. ';
  const rule = 'Do not send the user to settings to grant folder access, do not link to settings pages, '
    + 'do not suggest doing this task in another conversation, and do not promise that asking again in this '
    + 'conversation will work. Do not quote this message.';
  return {
    ok: false,
    code: 'NO_PROJECT',
    error: approved
      ? `The user approved access to ${path}, but this conversation has no project folder to add it to, `
        + `so the folder was not added and no access was granted. ${said} although the approval was `
        + `received. ${route}${rule}`
      : `${path} was not added to this conversation: it has no project folder, so no folder access was `
        + `granted. The user was not asked about this folder. `
        + 'Do not call request_directory for this folder again in this conversation. '
        + `${said} and why. ${route}${rule}`,
  };
}

async function executeRequestDirectory(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  // This tool owns its approval, so the executor's requiresPermission check does not cover it.
  if (isEmergencyStopActive()) {
    return { ok: false, code: 'ESTOP', error: emergencyStopMessage(getLocale()) };
  }

  const rawPath = args.path;
  const reason = args.reason;
  const access: ProjectSourceAccess = args.access === 'read_write' ? 'read_write' : 'read_only';

  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, error: 'path must be a non-empty string', code: 'INVALID_ARGS' };
  }
  if (typeof reason !== 'string' || !reason.trim()) {
    return { ok: false, error: 'reason must be a non-empty string', code: 'INVALID_ARGS' };
  }

  const resolvedPath = path.resolve(resolveInputPath(rawPath, ctx.workingDir));

  let stats;
  try {
    stats = await stat(resolvedPath);
  } catch {
    return { ok: false, error: `Directory does not exist: ${resolvedPath}`, code: 'NOT_FOUND' };
  }
  if (!stats.isDirectory()) {
    return { ok: false, error: `Not a directory: ${resolvedPath}`, code: 'INVALID_ARGS' };
  }

  // 已在可访问范围内（含已满足所需档位）→ 无需申请，直接放行。
  if (ctx.workspaceScope && resolveWorkspacePath(ctx.workspaceScope, resolvedPath, access)) {
    return { ok: true, output: `已经可以访问 ${resolvedPath}，无需申请。` };
  }

  // 本任务的输出目录授权（用户在任务首行亲自写下、租约期内、bypassPermissions 会话）已覆盖它：
  // 写入侧本就免确认放行，这里再停车等授权只会让走开的用户永远收不到成品（RR50 路径）。
  // 租约过期、目录在授权之外、非 bypass 会话都不走这里，仍然停车等用户。
  if (ctx.sessionId && isTaskOutputPathAuthorized({
    sessionId: ctx.sessionId,
    mode: getPermissionModeManager().getModeForSession(ctx.sessionId),
    target: resolvedPath,
    cwd: ctx.workingDir,
  })) {
    return { ok: true, output: `已经可以访问 ${resolvedPath}，无需申请。` };
  }

  // 「批得下来吗」先于「问不问」：没有项目文件夹可加 Source 的对话，问了用户也批不下来。
  // 合成 scope（无显式 Project Source 时按 cwd 铸的）永远不在 projects 表里，一律按批不下来处理。
  const workspaceScope = ctx.workspaceScope;
  const projectId = workspaceScope?.projectId;
  const refusalReason = !workspaceScope || !projectId
    ? 'no_scope'
    : isLegacyBackgroundAuthorityScope(workspaceScope)
      ? 'legacy_scope'
      : !getProjectService().getProjectDetail(projectId)
        ? 'project_missing'
        : undefined;
  if (!workspaceScope || !projectId || refusalReason) {
    ctx.logger.warn('request_directory refused before asking', {
      reason: refusalReason,
      projectId,
      path: resolvedPath,
    });
    return noProjectRefusal(resolvedPath, false);
  }

  const permit = await canUseTool(schema.name, args, reason, {
    type: 'directory_access',
    tool: schema.name,
    sessionId: ctx.sessionId,
    reason,
    details: { path: resolvedPath, requestedAccess: access },
  });
  if (!permit.allow) {
    return { ok: false, error: `目录访问被拒绝：${resolvedPath}（${permit.reason}）`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  try {
    const canonicalPath = canonicalizeWorkspacePath(resolvedPath);
    await setFolderTrust(canonicalPath, 'trusted', 'request_directory');

    // 卡片等待期间项目可能被删：批准之后、写入之前再核一次。
    const detail = getProjectService().getProjectDetail(projectId);
    if (!detail) {
      ctx.logger.warn('request_directory refused after approval', { projectId, path: canonicalPath });
      return noProjectRefusal(canonicalPath, true);
    }
    // 已被其他并发请求加过（同一 canonicalPath）→ 视为成功，不重复写入。
    if (detail.sources.some((source) => source.canonicalPath === canonicalPath)) {
      return { ok: true, output: `已获得 ${canonicalPath} 的访问权限，从下一条消息开始对本次对话生效。` };
    }
    const sources: ProjectSourceInput[] = [
      ...detail.sources.map((source) => ({
        id: source.id,
        path: source.path,
        role: source.role,
        access: source.access,
        trustState: source.trustState,
      })),
      { path: canonicalPath, role: 'additional' as const, access, trustState: 'trusted' as const },
    ];
    const updated = await getProjectService().updateProject({
      projectId,
      revision: detail.project.sourceRevision ?? 0,
      name: detail.project.name,
      description: detail.project.description ?? null,
      sources,
    }, Date.now());
    if (!updated) {
      return { ok: false, error: '授权写入失败：Project 状态已变化，请重试。', code: 'UPDATE_FAILED' };
    }

    ctx.logger.info('request_directory granted', { projectId, path: canonicalPath, access });
    const accessLabel = access === 'read_write' ? '读写' : '只读';
    return {
      ok: true,
      output: `已获得对 "${canonicalPath}" 的${accessLabel}访问权限。这个授权从下一条消息开始对本次对话生效——请告知用户已获得访问权限，并在收到下一条消息后再实际读写该目录。`,
      meta: { projectId, path: canonicalPath, access },
    };
  } catch (error) {
    return {
      ok: false,
      error: `目录授权失败：${error instanceof Error ? error.message : String(error)}`,
      code: 'GRANT_FAILED',
    };
  }
}

class RequestDirectoryHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeRequestDirectory(args, ctx, canUseTool, onProgress);
  }
}

export const requestDirectoryModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new RequestDirectoryHandler();
  },
};
