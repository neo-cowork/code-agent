import { FINAL_DELIVERABLE_LIBRARY_TAG } from '@shared/i18n/storedLabels';
import { compileDivision, divisionHiddenRoles } from './taskDivision';
import { divisionCopy } from '@shared/i18n/taskDivision';
import { teamCheckGap, teamUndeliveredTitle } from '@shared/i18n/teamCheck';
import { selectPostTeamAssistantSummary } from './teamLeadSummary';
import { archiveReadable, emitRendererAgentEvent, emitTeamPublication, publishTeamMessage } from './teamMessagePublication';
import type { Message, SessionStatus } from '@shared/contract';
import { TEAM_BRIEF_UNSAVED, TEAM_CHECK_GRAPH_INVALID, TEAM_NOTICE_ARCHIVED, TEAM_NOTICE_UNSAVED, TEAM_SOURCE_FOLDER_REQUIRED } from '@shared/constants/teamCheck';
import { TEAM_RECIPES } from '@shared/constants/teamRecipeCatalog';
import { SERVICE_TIMEOUTS } from '@shared/constants/timeouts';
import {
  TEAM_LEAD_METADATA_KEY,
  teamRecipeMemberKey,
  validateTeamRecipe,
  type PersistedTeamLead,
  type TeamRecipe,
} from '@shared/contract/teamRecipe';
import {
  teamRecipeDeterministicFallback,
  teamRecipeDeterministicHeading,
  teamRecipeLeadEmptySummaryFallback,
  teamRecipeMemberBlock,
  teamRecipeMemberIncompleteLine,
} from '@shared/i18n/teamRecipeSettlementCopy';
import { IPC_CHANNELS } from '@shared/ipc';
import type { MultiagentExecutionResult } from '../../agent/multiagentExecutionTypes';
import { listAllAgents } from '../../agent/agentRegistry';
import { launchAgentTeam } from '../../agent/multiagentTools/spawnAgent';
import type { SubagentExecutionContext } from '../../agent/subagentExecutorTypes';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { broadcastToRenderer } from '../../platform';
import { getSessionStateManager } from '../../session/sessionStateManager';
import { getToolResolver } from '../../tools/dispatch/toolResolver';
import {
  getApplicationRunRegistry,
  getConfiguredApplicationRunRegistry,
} from '../../app/applicationRunRegistry';
import { createLogger } from '../infra/logger';
import { getSessionManager } from '../infra/sessionManager';
import { getLibraryService } from '../library/libraryService';
import { getTeamRecipeService } from './teamRecipeService';
import { generateMessageId } from '../../../shared/utils/id';

const logger = createLogger('TeamRecipeLaunch');

export interface LaunchTeamRecipeResult {
  ok: boolean;
  error?: string;
  sessionId?: string;
  runId?: string;
}

/** 铁律校验查 swarm run 的回溯条数：按 started_at 倒序，本轮 run 必在最近这批里。 */
const SWARM_RUN_LOOKUP_LIMIT = 100;
const TEAM_LEAD_TURN_EXTRA_TOOL_NAMES = ['spawn_agent'] as const;

interface CompiledRecipeAgent {
  role: string;
  task: string;
  dependsOn?: string[];
}

interface TeamRecipeLaunchInput {
  sessionId: string;
  recipeId: string;
  topic: string;
  /** 成员条 standby 阶段被 × 掉的成员键（member 的 id ?? roleId；lead 用 roleId），启动时真正少起这些人 */
  excludeMemberKeys?: string[];
}

interface ValidatedTeamRecipeLaunch extends TeamRecipeLaunchInput {
  division?: ReturnType<typeof compileDivision>;
  recipe: TeamRecipe;
  session: NonNullable<Awaited<ReturnType<ReturnType<typeof getSessionManager>['getSession']>>>;
  workspace: string;
}

export function compileRecipeToAgents(
  recipe: TeamRecipe,
  topic: string,
): CompiledRecipeAgent[] {
  return recipe.members.map((member) => ({
    role: member.roleId,
    task: member.taskTemplate.split('{topic}').join(topic),
    dependsOn: member.dependsOn?.map((depKey) => {
      const depIdx = recipe.members.findIndex(
        (candidate) => (candidate.id ?? candidate.roleId) === depKey,
      );
      return `${recipe.members[depIdx].roleId}-${depIdx}`;
    }),
  }));
}

/** 主理人主会话轮的固定脚手架；保持纯函数，供单测锁定工具调用合同。 */
export function buildLeadBrief(recipe: TeamRecipe, topic: string): string {
  if (!recipe.lead) throw new Error('buildLeadBrief 需要 lead 配方');

  const members = recipe.members.map((member) => ({
    role: member.roleId,
    task: member.taskTemplate.split('{topic}').join(topic),
  }));
  const brief = recipe.lead.briefTemplate.split('{topic}').join(topic);

  return `${brief}\n\n` +
    '执行铁律：第一步必须调用 spawn_agent；只传两个参数：parallel=true 和 agents（将下方 JSON 数组原样传入）。不要传顶层 role/task，不要逐个起成员，一次调用起全部成员。' +
    '禁止你自己代写成员的专业产出。成员回报后，由你基于成员产出综述并定稿。\n\n' +
    `agents JSON：\n${JSON.stringify(members, null, 2)}`;
}

/** 团队完成后归档聚合产物到项目资料库。部分成员失败仍归档，并显式标出缺席。 */
export function archiveTeamResult(
  result: MultiagentExecutionResult,
  meta: { projectId: string | null; title: string; sourceSessionId: string },
): void {
  const output = typeof result.output === 'string' ? result.output.trim() : '';
  if (!output) return;

  const partialFailure = !result.success;
  const absentNotice = partialFailure
    ? `\n\n> 缺席成员：${result.error?.trim() || '部分成员未完成，具体原因未记录。'}`
    : '';

  try {
    getLibraryService().archiveText({
      projectId: meta.projectId,
      title: partialFailure ? `${meta.title}（部分成员缺席）` : meta.title,
      text: `${output}${absentNotice}`,
      tags: [FINAL_DELIVERABLE_LIBRARY_TAG],
      sourceSessionId: meta.sourceSessionId,
    });
  } catch (error) {
    console.warn('[TeamRecipe] 聚合产物归档失败（团队本身已完成）', error);
  }
}

/**
 * 会话级产品状态只写 metadata.teamLead，不整列替换 metadata，避免覆盖其它并发写入的 key。
 * 这是组队主链路的附带记录：失败只报警，不阻断团队发起。
 */
async function persistTeamLead(input: ValidatedTeamRecipeLaunch): Promise<void> {
  const lead = input.recipe.lead;
  if (!lead) return;

  const marker: PersistedTeamLead = {
    roleId: lead.roleId,
    recipeId: input.recipe.id,
    setAt: Date.now(),
  };
  try {
    const persisted = await getSessionManager().patchSessionMetadata(input.sessionId, {
      [TEAM_LEAD_METADATA_KEY]: { ...marker },
    });
    if (!persisted) {
      console.warn(`[TeamRecipe] 主理人记录写入失败：会话 ${input.sessionId} 不存在`);
    }
  } catch (error) {
    console.warn('[TeamRecipe] 主理人记录写入失败（不阻断组队）', error);
  }
}

async function writeVisibleTopicRow(input: ValidatedTeamRecipeLaunch): Promise<string> {
  const userMessage: Message = {
    id: generateMessageId(),
    role: 'user',
    content: input.topic,
    timestamp: Date.now(),
  };
  await getSessionManager().addMessageToSession(input.sessionId, userMessage);
  emitRendererAgentEvent(input.sessionId, { type: 'message', data: userMessage });
  return userMessage.id;
}

const PARALLEL_MEMBER_BLOCK_RE = /^\[([^\]]+)\]\s+(\w+)(?:\s+in\s+[^\n]*)?(?:\n([\s\S]*))?$/;
const STACK_FRAME_LINE_RE = /^\s*at\s+\S.*$/gm;
const INTERNAL_TOOL_NAME_RE = /\b(?:spawn_agent|AgentSpawn)\b/g;
const DURABLE_TEAM_NOT_READY_RESULT: LaunchTeamRecipeResult = {
  ok: false,
  error: '组队运行时尚未就绪，请稍后重试',
};

interface ActiveRunCheckOptions {
  taskManager?: {
    hasActivePrimaryRun?: (sessionId: string) => boolean;
    getSessionState?: (sessionId: string) => { status?: string } | undefined;
  };
}

function hasActivePrimarySessionRun(
  sessionId: string,
  options: ActiveRunCheckOptions = {},
): boolean {
  const registry = getConfiguredApplicationRunRegistry();
  const activeHandle = typeof registry?.getBySessionId === 'function'
    ? registry.getBySessionId(sessionId)
    : undefined;
  if (activeHandle) {
    return true;
  }
  if (options.taskManager?.hasActivePrimaryRun?.(sessionId)) {
    return true;
  }
  const taskStatus = options.taskManager?.getSessionState?.(sessionId)?.status;
  if (taskStatus === 'running' || taskStatus === 'queued' || taskStatus === 'cancelling') {
    return true;
  }
  return false;
}

function hasFollowUpUserMessage(messages: Message[], topicMessageId: string): boolean {
  const topicIndex = messages.findIndex((message) => message.id === topicMessageId);
  if (topicIndex < 0) return false;
  return messages.slice(topicIndex + 1).some((message) => message.role === 'user' && !message.isMeta);
}

async function persistSessionStatus(
  sessionId: string,
  status: SessionStatus,
  updatedAt: number,
): Promise<boolean> {
  try {
    const sessionManager = getSessionManager();
    if (typeof sessionManager.updateSession === 'function') {
      await sessionManager.updateSession(sessionId, { status, updatedAt });
    }
    return true;
  } catch (error) {
    logger.warn('Failed to persist team session status', {
      sessionId,
      status,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function broadcastSessionStatus(
  sessionId: string,
  status: SessionStatus,
  updatedAt: number,
): void {
  broadcastToRenderer(IPC_CHANNELS.SESSION_UPDATED, {
    sessionId,
    updates: { status, updatedAt },
  });
  broadcastToRenderer(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
}

async function persistAndBroadcastSessionStatus(
  sessionId: string,
  status: SessionStatus,
  updatedAt: number,
): Promise<void> {
  if (await persistSessionStatus(sessionId, status, updatedAt)) {
    broadcastSessionStatus(sessionId, status, updatedAt);
  }
}

async function persistTerminalSessionStatusIfUnclaimed(
  sessionId: string,
  status: SessionStatus,
  updatedAt: number,
  options: ActiveRunCheckOptions = {},
): Promise<boolean> {
  if (hasActivePrimarySessionRun(sessionId, options)) {
    return false;
  }
  const sessionManager = getSessionManager();
  if (typeof sessionManager.updateSession !== 'function') {
    return true;
  }
  let commitCalled = false;
  let wrote = false;
  try {
    await sessionManager.updateSession(
      sessionId,
      { status, updatedAt },
      {
        commit: (write) => {
          commitCalled = true;
          if (hasActivePrimarySessionRun(sessionId, options)) return;
          write();
          wrote = true;
        },
      },
    );
  } catch (error) {
    logger.warn('Failed to persist team session status', {
      sessionId,
      status,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
  const didWrite = commitCalled ? wrote : true;
  if (!didWrite) {
    return false;
  }
  // If a newer primary run claimed the session while updateSession was awaiting (e.g. an async
  // storage adapter), roll the DB status back to 'running' so reload / switchSession never sees
  // a clobbered terminal status while the new turn is still running.
  if (hasActivePrimarySessionRun(sessionId, options)) {
    try {
      await sessionManager.updateSession(
        sessionId,
        { status: 'running', updatedAt: Date.now() },
        {
          commit: (write) => {
            if (!hasActivePrimarySessionRun(sessionId, options)) return;
            write();
          },
        },
      );
    } catch (rollbackError) {
      logger.warn('Failed to restore running session status after concurrent turn takeover', {
        sessionId,
        error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      });
    }
    return false;
  }
  return true;
}

/** Synchronously emit assistant bubble (or the failure card that replaces it) + idle + SESSION_UPDATED + agent_complete after durable/DB settlement. */
function emitTerminalSettlement(input: {
  sessionId: string;
  status: SessionStatus;
  settledAt: number;
  statusPersisted: boolean;
  publication: Awaited<ReturnType<typeof publishTeamMessage>>;
}): void {
  emitTeamPublication(input.sessionId, input.publication);
  getSessionStateManager().updateStatus(input.sessionId, 'idle');
  if (input.statusPersisted) broadcastSessionStatus(input.sessionId, input.status, input.settledAt);
  emitRendererAgentEvent(input.sessionId, { type: 'agent_complete', data: null });
}

async function settleFailedTeamLaunch(
  sessionId: string,
  options: ActiveRunCheckOptions = {},
): Promise<void> {
  if (hasActivePrimarySessionRun(sessionId, options)) return;

  const content = teamRecipeDeterministicFallback(getHostUiLocale(), 'execution_failed');
  const publication = await publishTeamMessage(sessionId, content);

  const settledAt = Date.now();
  const statusPersisted = await persistTerminalSessionStatusIfUnclaimed(sessionId, 'error', settledAt, options);
  if (hasActivePrimarySessionRun(sessionId, options)) return;

  emitTerminalSettlement({ sessionId, status: 'error', settledAt, statusPersisted, publication });
  logger.warn('Failed team launch settled', {
    milestone: 'failed_team_launch_settled',
    sessionId,
    messageId: publication.message?.id,
  });
}

function sanitizeUserVisibleText(raw: string): string {
  return raw
    .replace(STACK_FRAME_LINE_RE, '')
    .replace(INTERNAL_TOOL_NAME_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatDeterministicTeamReply(
  result: MultiagentExecutionResult | null,
  locale: 'zh' | 'en',
): { content: string; hasMemberOutput: boolean } {
  const rawOutput = typeof result?.output === 'string' ? result.output.trim() : '';
  if (!result || !rawOutput) {
    return {
      content: teamRecipeDeterministicFallback(
        locale,
        !result?.success ? 'execution_failed' : 'empty_output',
      ),
      hasMemberOutput: false,
    };
  }

  const marker = '\nAgent Results:\n';
  const markerIdx = rawOutput.indexOf(marker);
  const structuredPayload = markerIdx >= 0
    ? rawOutput.slice(markerIdx + marker.length).trim()
    : (PARALLEL_MEMBER_BLOCK_RE.test(rawOutput) ? rawOutput : null);

  if (structuredPayload) {
    const sections: string[] = [];
    for (const block of structuredPayload.split('\n\n---\n\n')) {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) continue;
      const match = PARALLEL_MEMBER_BLOCK_RE.exec(trimmedBlock);
      if (!match) {
        const cleaned = sanitizeUserVisibleText(trimmedBlock);
        if (cleaned) sections.push(cleaned);
        continue;
      }
      const [, roleName, status, rawBody = ''] = match;
      const cleanedBody = sanitizeUserVisibleText(rawBody.replace(/\nFiles:\s[^\n]*$/m, ''));
      if (status === 'completed' && cleanedBody) {
        sections.push(teamRecipeMemberBlock(locale, roleName, cleanedBody));
      } else {
        sections.push(teamRecipeMemberIncompleteLine(locale, roleName));
      }
    }
    if (sections.length > 0) {
      const heading = teamRecipeDeterministicHeading(locale, !result.success);
      return {
        content: `${heading}\n\n${sections.join('\n\n')}`,
        hasMemberOutput: true,
      };
    }
  }

  const cleanedPlain = sanitizeUserVisibleText(rawOutput);
  if (cleanedPlain) {
    return { content: cleanedPlain, hasMemberOutput: true };
  }

  return {
    content: teamRecipeDeterministicFallback(
      locale,
      !result.success ? 'execution_failed' : 'empty_output',
    ),
    hasMemberOutput: false,
  };
}

/** 原有 durable 团队路径；lead 不可用或验真失败时的唯一降级目标。 */
async function launchTeamRecipeDeterministic(
  input: ValidatedTeamRecipeLaunch,
  options: { topicRowWritten?: boolean } = {},
): Promise<LaunchTeamRecipeResult> {
  const registry = getConfiguredApplicationRunRegistry();
  if (!registry) {
    return { ok: false, error: '组队功能需要 Durable 运行时' };
  }

  const agents = compileRecipeToAgents(input.recipe, input.topic);
  const checks = input.division ? [...input.division.sources.map(() => undefined), input.division.sources[0]]
    : input.recipe.members.some(m => m.checkSource !== undefined)
    ? input.recipe.members.map(m => m.checkSource) : undefined;
  if (checks && input.recipe.lead) agents.push({
    role: input.recipe.lead.roleId, task: input.recipe.lead.briefTemplate.split('{topic}').join(input.topic),
  });
  const requestedRunId = `team_recipe_${crypto.randomUUID()}`;
  // Durable kernel 是启动后异步配置的（实测冷启后约 13s 才 ready）；必须先拿到父 run 再广播起点
  // user 气泡，避免 startDurable 失败时已把渲染层点亮成 running 却没有终态收口。
  let parentRun;
  try {
    parentRun = await getApplicationRunRegistry().startDurable({
      sessionId: input.sessionId,
      runId: requestedRunId,
      workspace: input.workspace,
      cwd: input.workspace,
    });
  } catch (error) {
    console.warn('[TeamRecipe] 确定性组队起 Durable 父 run 失败', error);
    return { ...DURABLE_TEAM_NOT_READY_RESULT };
  }
  const parentRunId = parentRun.context.runId;
  const terminalParent = async (status: 'completed' | 'failed', reason?: string) => {
    try {
      await registry.terminalDurable(parentRunId, {
        now: Date.now(),
        status,
        reason,
        event: {
          type: status === 'completed' ? 'team_recipe_completed' : 'team_recipe_failed',
          payload: { recipeId: input.recipe.id, sessionId: input.sessionId, reason },
          recordedAt: Date.now(),
        },
      }, parentRun);
    } catch (error) {
      console.warn('[TeamRecipe] parent Durable Run 清理失败', error);
      // Release the in-memory session slot even when durable terminal persistence fails so
      // subsequent turns on this session do not hit permanent 409 session conflicts.
      if (typeof registry.unregister === 'function') {
        registry.unregister(parentRunId, parentRun);
      }
    }
  };

  // 起点消息既让会话可见组队请求，也是 Native Durable 工具 checkpoint 的 sourceMessageId 锚点
  // （prepareNativeToolCheckpoint 取会话最后一条 user 消息，缺则每个工具调用都抛）。
  // 主理人路径不需要它——已由 launchTeamRecipeViaLead 提前落过。
  // 可见内容只放用户自己的话（topic），不加任何前缀/编排文案。
  let sourceMessageId: string | undefined;
  if (!options.topicRowWritten) {
    try {
      sourceMessageId = await writeVisibleTopicRow(input);
    } catch (error) {
      console.warn('[TeamRecipe] 写入组队起点消息失败', error);
      await terminalParent('failed', error instanceof Error ? error.message : String(error));
      return { ...DURABLE_TEAM_NOT_READY_RESULT };
    }
  }
  const runningAt = Date.now();
  getSessionStateManager().updateStatus(input.sessionId, 'running');
  await persistAndBroadcastSessionStatus(input.sessionId, 'running', runningAt);

  const stop = new AbortController();
  if (checks) await parentRun.attach({ cancel: () => stop.abort() });
  const context: SubagentExecutionContext = {
    runId: parentRunId,
    sessionId: input.sessionId,
    workspace: input.workspace,
    cwd: input.workspace,
    ...(checks ? { sourceMessageId } : {}),
    ...(input.division ? {
      allowedToolNames: input.session.workingDirectory ? ['Read'] : [],
      restrictWritesToWorkspace: true,
    } : {}),
    modelConfig: input.session.modelConfig,
    resolver: getToolResolver(),
    permission: { request: async () => !checks },
    events: { emit: () => undefined },
    abortSignal: stop.signal,
    currentToolCallId: `${parentRunId}-team-recipe`,
  };

  const title = input.division ? input.recipe.name : `${input.recipe.name}·${input.topic}`.slice(0, 120);
  const archiveEntry = {
    projectId: input.session.projectId ?? null, title,
    sourceSessionId: input.sessionId, sourceRoleId: input.recipe.lead?.roleId,
  };

  const settleDeterministic = async (
    result: MultiagentExecutionResult | null,
    error?: unknown,
  ) => {
    if (result && !result.success) {
      console.warn('[TeamRecipe] 团队未成功启动/完成', result.error);
    }
    if (checks && stop.signal.aborted) result = { ...result, success: false, error: 'stopped' };
    if (!checks && result) {
      archiveTeamResult(result, {
        projectId: input.session.projectId ?? null,
        title,
        sourceSessionId: input.sessionId,
      });
    }

    const drafts = (result?.metadata?.drafts as string[] | undefined) ?? [];
    const reply = checks ? {
      content: result?.success && result.output ? result.output
        : result?.error === 'declined' ? divisionCopy[getHostUiLocale()].refused : teamCheckGap(getHostUiLocale(), result?.error,
        (result?.metadata?.outstanding as string[] | undefined) ?? checks.filter((s): s is string => !!s),
        drafts),
      hasMemberOutput: !!result?.success || drafts.length > 0,
    } : formatDeterministicTeamReply(result, getHostUiLocale());
    const publication = await publishTeamMessage(input.sessionId, reply.content, () => {
      if (input.division && (!input.division.plan.saveBrief || !result?.success)) return TEAM_NOTICE_UNSAVED;
      if (checks && result?.success) return TEAM_BRIEF_UNSAVED;
      // The conversation cannot hold the work so far, so keep it where the user can still open it.
      return reply.hasMemberOutput && archiveReadable({
        ...archiveEntry, title: teamUndeliveredTitle(getHostUiLocale(), title), text: reply.content,
      }) ? TEAM_NOTICE_ARCHIVED : TEAM_NOTICE_UNSAVED;
    });

    // A result the user cannot see in this conversation is not a completed delivery.
    const delivered = !!result?.success && !publication.unsaved;
    const durableStatus: 'completed' | 'failed' = delivered ? 'completed' : 'failed';
    const sessionStatus: SessionStatus = delivered ? 'completed' : 'error';
    const terminalReason = result
      ? result.error ?? publication.unsaved
      : (error instanceof Error ? error.message : String(error));
    // Release parentRunId BEFORE calling updateSession (which broadcasts SESSION_UPDATED
    // via SessionManager.notifySessionUpdated) or emitting assistant message / agent_complete,
    // so the UI cannot unlock while parentRunId still holds the primary session slot.
    await terminalParent(durableStatus, terminalReason);

    const settledAt = Date.now();
    const statusPersisted = await persistTerminalSessionStatusIfUnclaimed(
      input.sessionId,
      sessionStatus,
      settledAt,
    );
    const supersededByNewRun = hasActivePrimarySessionRun(input.sessionId);
    if (!supersededByNewRun) {
      emitTerminalSettlement({
        sessionId: input.sessionId,
        status: sessionStatus,
        settledAt,
        statusPersisted,
        publication,
      });
    }

    logger.info('Deterministic team parent durable run settled', {
      milestone: 'deterministic_parent_settled',
      sessionId: input.sessionId,
      recipeId: input.recipe.id,
      parentRunId,
      durableStatus,
      sessionStatus,
      hasMemberOutput: reply.hasMemberOutput,
      messageId: publication.message?.id,
      supersededByNewRun,
    });
  };

  const run = checks ? launchAgentTeam(agents, context, {
    sources: checks,
    division: input.division && { sources: input.division.sources, saveBrief: input.division.plan.saveBrief,
      hidden: divisionHiddenRoles(input.division, input.workspace) },
    openBrief(text, onVerified) {
      return !stop.signal.aborted && (input.division?.plan.saveBrief === false || archiveReadable({ ...archiveEntry, text }, onVerified));
    },
  }) : launchAgentTeam(agents, context);
  void run.then(result => settleDeterministic(result), async (error) => {
      console.warn('[TeamRecipe] 团队运行失败', error);
      await settleDeterministic(null, error);
    }).catch(error => logger.error('Team settlement failed', { error: String(error) }));

  return { ok: true, runId: parentRunId };
}

type LeadDegradationReason =
  | 'missing_orchestrator'
  | 'unresolvable_lead_role'
  | 'lead_turn_error'
  | 'members_not_run';

function logLeadDegradation(
  input: ValidatedTeamRecipeLaunch,
  leadRoleId: string,
  reason: LeadDegradationReason,
  error?: unknown,
): void {
  logger.warn('Lead team launch degraded to deterministic fallback', {
    milestone: 'lead_degraded_to_deterministic',
    reason,
    sessionId: input.sessionId,
    recipeId: input.recipe.id,
    leadRoleId,
    ...(error !== undefined ? { error: error instanceof Error ? error.message : String(error) } : {}),
  });
}

async function degradeToDeterministic(
  input: ValidatedTeamRecipeLaunch,
  leadRoleId: string,
  reason: LeadDegradationReason,
  options: {
    topicRowWritten?: boolean;
    error?: unknown;
    taskManager?: ActiveRunCheckOptions['taskManager'];
  } = {},
): Promise<void> {
  logLeadDegradation(input, leadRoleId, reason, options.error);
  const fallback = await launchTeamRecipeDeterministic(input, {
    topicRowWritten: options.topicRowWritten,
  });
  if (fallback.ok) return;

  logger.warn('Deterministic fallback failed to start after lead degradation', {
    milestone: 'deterministic_fallback_start_failed',
    reason,
    sessionId: input.sessionId,
    recipeId: input.recipe.id,
    leadRoleId,
    error: fallback.error,
  });
  await settleFailedTeamLaunch(input.sessionId, { taskManager: options.taskManager });
}

async function launchTeamRecipeViaLead(input: ValidatedTeamRecipeLaunch): Promise<void> {
  const lead = input.recipe.lead;
  if (!lead) return;

  // The checked lead is the last dependency-gated member. Never stream a free-form
  // conclusion to the conversation before the host has reopened the exact file.
  if (input.recipe.members.some(m => m.checkSource !== undefined)) {
    const launch = await launchTeamRecipeDeterministic(input);
    if (!launch.ok) await settleFailedTeamLaunch(input.sessionId);
    return;
  }

  const { getTaskManager } = await import('../../task');
  const taskManager = getTaskManager();
  const orchestrator = taskManager.getOrCreateCurrentOrchestrator(input.sessionId);
  if (!orchestrator) {
    console.warn('[TeamRecipe] 主理人降级：拿不到当前会话 orchestrator');
    await degradeToDeterministic(input, lead.roleId, 'missing_orchestrator', { taskManager });
    return;
  }

  const { buildRoleContextBlock } = await import('../roleAssets/roleAssetService');
  const contextBlock = await buildRoleContextBlock(lead.roleId, input.workspace);
  if (!contextBlock) {
    console.warn(`[TeamRecipe] 主理人降级：roleId=${lead.roleId} 不是可解析的持久化角色`);
    await degradeToDeterministic(input, lead.roleId, 'unresolvable_lead_role', { taskManager });
    return;
  }

  const { resolveAgent } = await import('../../agent/agentRegistry');
  const { resolveRoleToolBoundary, toRoleBoundaryRunAllowlist } = await import('../roleAssets/rolePersonalization');
  const leadRole = resolveAgent(lead.roleId);
  const leadToolBoundary = leadRole ? resolveRoleToolBoundary(lead.roleId, leadRole.tools) : null;

  const priorMessageIds = new Set(
    (input.session.messages ?? [])
      .map((message) => message.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  const startedAt = Date.now();
  // 首条可见气泡 = 用户原话；编排 brief 走 meta 通道（不渲染、仍发给模型）。
  const topicMessageId = await writeVisibleTopicRow(input);
  try {
    await orchestrator.sendMessage(buildLeadBrief(input.recipe, input.topic), undefined, {
      mode: 'normal',
      inputHistoryVisibility: 'meta',
      agentOverrideId: lead.roleId,
      turnSystemContext: [contextBlock],
      turnExtraToolNames: [...TEAM_LEAD_TURN_EXTRA_TOOL_NAMES],
      ...(leadToolBoundary ? {
        allowedToolNames: toRoleBoundaryRunAllowlist([
          ...leadToolBoundary.allowedTools,
          ...TEAM_LEAD_TURN_EXTRA_TOOL_NAMES,
        ]),
      } : {}),
    });
  } catch (error) {
    console.warn('[TeamRecipe] 主理人降级：主会话轮执行失败', error);
    await degradeToDeterministic(input, lead.roleId, 'lead_turn_error', {
      topicRowWritten: true,
      error,
      taskManager,
    });
    return;
  }

  // 铁律校验先于取稿：成员到底跑没跑，决定了「降级重跑」是省钱补救还是二次全额付费。
  // 查询本身出错时按「跑过」处理（fail-open）——重跑一整个团队的代价远高于漏判一次。
  let membersRan = true;
  let teamCompletedAt: number | undefined;
  try {
    // 两条证据取并集：SpawnGuard 覆盖全部委派形态（spawn_agent 单发 / 并行 / Task 工具都在这里注册），
    // swarm_runs 是并行路径的持久化痕迹，在 SpawnGuard 的 5 分钟清理窗口之后仍然可查。
    const { getSpawnGuard } = await import('../../agent/spawnGuard');
    const matchedSpawnAgents = getSpawnGuard().list({ sessionId: input.sessionId })
      .filter((agent) => agent.createdAt >= startedAt);
    const spawnedMember = matchedSpawnAgents.length > 0;

    const { getDatabase } = await import('../core');
    const matchedSwarmRuns = getDatabase().getSwarmTraceRepo().listRuns(SWARM_RUN_LOOKUP_LIMIT)
      .filter((run) => run.sessionId === input.sessionId && run.startedAt >= startedAt && run.completedCount > 0);
    const swarmMember = matchedSwarmRuns.length > 0;

    const completionTimestamps: number[] = [];
    for (const agent of matchedSpawnAgents) {
      if (typeof agent.completedAt === 'number') completionTimestamps.push(agent.completedAt);
    }
    for (const run of matchedSwarmRuns) {
      if (typeof run.endedAt === 'number') completionTimestamps.push(run.endedAt);
    }
    if (completionTimestamps.length > 0) {
      teamCompletedAt = Math.max(...completionTimestamps);
    }

    membersRan = spawnedMember || swarmMember;
  } catch (error) {
    console.warn('[TeamRecipe] 成员 run 铁律校验查询失败，按已跑处理（不重跑团队）', error);
  }

  if (!membersRan) {
    // 主理人没起团就自己出稿 = WorkBuddy 铁律④「禁止主理人代写成员产出」违规。
    // 此时几乎没花钱，降级重跑是划算的补救。
    console.warn('[TeamRecipe] 主理人降级：未发现本轮已完成成员 run，丢弃主理人自写稿');
    await degradeToDeterministic(input, lead.roleId, 'members_not_run', {
      topicRowWritten: true,
      taskManager,
    });
    return;
  }

  const sessionWithMessages = await getSessionManager().getSession(input.sessionId);
  const messages = sessionWithMessages?.messages ?? [];
  const followUpStarted = hasFollowUpUserMessage(messages, topicMessageId);
  const finalOutput = selectPostTeamAssistantSummary(messages, {
    topicMessageId,
    priorMessageIds,
    startedAt,
    teamCompletedAt,
  });
  if (!finalOutput) {
    // 成员已真跑过，重跑要再付一整个团队的钱 —— 落一条人话说明并收口会话态，不重跑团队。
    console.warn('[TeamRecipe] 主理人无可归档定稿；成员已跑过故不重跑团队，本次无定稿入库');
    const supersededBeforeFallback = followUpStarted
      || hasActivePrimarySessionRun(input.sessionId, { taskManager });
    const fallback = supersededBeforeFallback ? undefined
      : await publishTeamMessage(input.sessionId, teamRecipeLeadEmptySummaryFallback(getHostUiLocale()));

    let supersededByNewRun = supersededBeforeFallback
      || hasActivePrimarySessionRun(input.sessionId, { taskManager });
    if (!supersededByNewRun && fallback) {
      const status: SessionStatus = fallback.unsaved ? 'error' : 'completed';
      const settledAt = Date.now();
      const statusPersisted = await persistTerminalSessionStatusIfUnclaimed(
        input.sessionId,
        status,
        settledAt,
        { taskManager },
      );
      supersededByNewRun = hasActivePrimarySessionRun(input.sessionId, { taskManager });
      if (!supersededByNewRun) {
        emitTerminalSettlement({
          sessionId: input.sessionId,
          status,
          settledAt,
          statusPersisted,
          publication: fallback,
        });
      }
    }
    logger.warn('Lead produced no post-team summary; posting fallback notice and settling session', {
      milestone: 'lead_empty_summary_fallback',
      sessionId: input.sessionId,
      recipeId: input.recipe.id,
      leadRoleId: lead.roleId,
      messageId: fallback?.message?.id,
      supersededByNewRun,
    });
    return;
  }

  let supersededByNewRun = followUpStarted
    || hasActivePrimarySessionRun(input.sessionId, { taskManager });
  if (!supersededByNewRun) {
    if (sessionWithMessages?.status === 'running') {
      const settledAt = Date.now();
      const statusPersisted = await persistTerminalSessionStatusIfUnclaimed(
        input.sessionId,
        'completed',
        settledAt,
        { taskManager },
      );
      supersededByNewRun = hasActivePrimarySessionRun(input.sessionId, { taskManager });
      if (!supersededByNewRun) {
        if (getSessionStateManager().get(input.sessionId)?.status === 'running') {
          getSessionStateManager().updateStatus(input.sessionId, 'idle');
        }
        if (statusPersisted) {
          broadcastSessionStatus(input.sessionId, 'completed', settledAt);
        }
      }
    } else if (getSessionStateManager().get(input.sessionId)?.status === 'running') {
      getSessionStateManager().updateStatus(input.sessionId, 'idle');
    }
  }
  logger.info('Lead post-team summary settled', {
    milestone: 'lead_summary_settled',
    sessionId: input.sessionId,
    recipeId: input.recipe.id,
    leadRoleId: lead.roleId,
    summaryLength: finalOutput.length,
    supersededByNewRun,
  });

  try {
    getLibraryService().archiveText({
      projectId: input.session.projectId ?? null,
      title: `${input.recipe.name}·${input.topic}`.slice(0, 120),
      text: finalOutput,
      tags: [FINAL_DELIVERABLE_LIBRARY_TAG],
      sourceSessionId: input.sessionId,
    });
  } catch (error) {
    console.warn('[TeamRecipe] 主理人定稿归档失败', error);
  }
}

/**
 * 待命期被 × 掉的成员在这里真正剔除（纯函数，供单测锁定口径）：
 * lead 被排除则自然降级到确定性路径；指向被排除成员的 dependsOn 一并摘掉，
 * 避免 unknown-dependency 校验误伤留下的成员。
 */
export function applyExcludedMembers(recipe: TeamRecipe, excludeMemberKeys?: string[]): TeamRecipe {
  const excludedKeys = new Set(excludeMemberKeys ?? []);
  if (excludedKeys.size === 0) return recipe;
  return {
    ...recipe,
    lead: recipe.lead && excludedKeys.has(recipe.lead.roleId) ? undefined : recipe.lead,
    members: recipe.members
      .filter((member) => !excludedKeys.has(teamRecipeMemberKey(member)))
      .map((member) => ({
        ...member,
        dependsOn: member.dependsOn?.filter((dependency) => !excludedKeys.has(dependency)),
      })),
  };
}

/** 用户点配方：lead 配方由主理人主会话轮自己起团；其余走确定性 durable 路径。 */
export async function launchTeamRecipe(request: TeamRecipeLaunchInput | { sessionId: string; plan: unknown }): Promise<LaunchTeamRecipeResult> {
  const division = 'plan' in request ? compileDivision(request.plan) : undefined;
  let args: TeamRecipeLaunchInput;
  if ('plan' in request) {
    if (!division) return { ok: false, error: TEAM_CHECK_GRAPH_INVALID };
    args = { sessionId: request.sessionId, topic: division.plan.goal, recipeId: division.recipe.id };
  } else args = request;
  const baseRecipe = division?.recipe ?? getTeamRecipeService().get(args.recipeId)
    ?? TEAM_RECIPES.find((candidate) => candidate.id === args.recipeId);
  if (!baseRecipe) return { ok: false, error: '配方不存在' };

  const recipe = applyExcludedMembers(baseRecipe, args.excludeMemberKeys);
  if (baseRecipe.members.some(m => m.checkSource !== undefined)
    && (!recipe.lead || recipe.members.length !== baseRecipe.members.length)) return { ok: false, error: TEAM_CHECK_GRAPH_INVALID };
  if (!recipe.members.length) return { ok: false, error: '待命成员已全部移除，团队无人可起' };

  // 启动期沿用「全部可解析 agent」这一既有口径，不收窄为持久化角色：
  // 收窄会让"存的时候合法、跑的时候被拒"，且本片的边界是只改查表顺序。
  // 更严的持久化角色口径只用于自建/编辑期（teamRecipeService 的 create/update）。
  const knownRoleIds = new Set(listAllAgents().map((agent) => agent.id));
  const errors = validateTeamRecipe(recipe, knownRoleIds, getHostUiLocale());
  if (errors.length > 0) return { ok: false, error: errors.map((error) => error.reason).join('; ') };

  const session = await getSessionManager().getSession(args.sessionId);
  if (!session) return { ok: false, error: '会话不存在' };
  if (division?.sources.some(source => /\.md$/i.test(source)) && !session.workingDirectory?.trim()) {
    return { ok: false, error: TEAM_SOURCE_FOLDER_REQUIRED };
  }

  if (!getConfiguredApplicationRunRegistry()) {
    return { ok: false, error: '组队功能需要 Durable 运行时' };
  }

  // Durable kernel 冷启后才异步配置；这期间点配方以前是静默失败，现在等它就绪再决定。
  if (!await getApplicationRunRegistry().waitForDurableKernel(SERVICE_TIMEOUTS.BOOTSTRAP)) {
    return { ok: false, error: '组队运行时正在启动，请稍后重试' };
  }

  const input: ValidatedTeamRecipeLaunch = {
    ...args,
    division,
    recipe,
    session,
    workspace: session.workingDirectory ?? process.cwd(),
  };
  if (division) return launchTeamRecipeDeterministic(input);
  await persistTeamLead(input);

  if (!recipe.lead) {
    console.warn('[TeamRecipe] 主理人降级：配方未配置 lead，走确定性组队路径');
    return launchTeamRecipeDeterministic(input);
  }

  void launchTeamRecipeViaLead(input).catch(async (error) => {
    console.warn('[TeamRecipe] 主理人流程异常退出', error);
    await settleFailedTeamLaunch(input.sessionId);
  });
  return { ok: true, sessionId: args.sessionId };
}
