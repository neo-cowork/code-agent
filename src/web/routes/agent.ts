import { judgeChatTurn } from '../../host/app/chatTurnIntent';
import { projectInferenceHistory } from '../../host/context/inferenceHistory';
import { noteFirstModelRequestPhase, watchFirstModelRequest } from '../../host/agent/runtime/firstModelRequestWatch';
import { expandSlashPromptForModel } from './agentSlashExpansion';
import { Router } from 'express';
import type { Request, Response } from 'express';
import fs from 'fs/promises';
import { existsSync } from 'node:fs';
import { resolveWorkspacePath } from '../../host/runtime/workspaceScope';
import { randomUUID } from 'node:crypto';
import type { MessageAttachment, MessageMetadata, Session, SessionStatus } from '../../shared/contract';
import type { ModelProvider } from '../../shared/contract/model';
import type {
  ConversationEnvelope,
  ConversationEnvelopeContext,
  WorkbenchMessageMetadata,
} from '../../shared/contract/conversationEnvelope';
import { AGENT_ENGINE_LABELS, normalizeAgentEngineSession } from '../../shared/contract/agentEngine';
import { readPersistedExpertIdentity } from '../../shared/contract/expertThread';
import { CLIENT_INSTANCE_ID_HEADER } from '../../shared/ipc/clientInstance';
import { broadcastSSE } from '../helpers/sse';
import { agentRunSseLimiter, extractRequestToken } from '../helpers/sseConnectionLimit';
import { formatError } from '../helpers/utils';
import {
  dbAvailable,
  getPersistenceHealth,
  type CachedMessage,
} from '../helpers/sessionCache';
import { createWebSessionStore, isPlaceholderSessionTitle } from '../helpers/webSessionStore';
import { syncSupabaseSessionRow } from '../helpers/supabaseSessionSync';
import { buildGoalContract } from '../../host/agent/goalModeController';
import {
  buildLivePreviewSelectionContext,
  buildWorkbenchCapabilityContextLines,
  resolveConnectorRequiredForTurn,
  buildWorkbenchToolScope,
} from '../../host/app/workbenchTurnContext';
import { withMissingAttachmentTurnSystemContext } from '../../host/app/missingAttachmentTurnContext';
import { refreshDeniedNativeConnectors } from '../../host/connectors/refreshDeniedNativeConnectors';
import { resolveForegroundMcpToolScope } from '../../host/mcp/foregroundMcpServers';
import { getSessionCommandCenterBrainContextForPrompt, getSessionCommandCenterTurnRulesForPrompt, getTextForegroundToolNamesForPrompt, resolveForegroundBrainTurnBudget } from '../../host/app/sessionCommandCenterBrain';
import { resolveRoleChatToolFace } from '../../host/app/morningBriefSaveDraftTools';
import { applySaveDraftRoleMailPermission, buildSaveDraftRoleMailPermissionContext } from '../../host/app/roleMailPermissionContext';
import { RUN_ERROR_CODE_MAX_ITERATIONS } from '../../shared/constants/agent';
import { isSessionCommandCenterTurn } from '../../shared/constants/sessionCommandCenter';
import { resetShortTierWait } from '../../host/tools/shell/foregroundTier';
import { cancelTimeWakesOnUserReturn } from '../../host/services/wake/userReturn';
import { INTERACTION_TIMEOUTS } from '../../shared/constants/timeouts';
import { AUTO_DELEGATION_TOOL_NAMES } from '../../host/agent/routingToolPolicy';
import { wrapWithTurnSystemContext } from '../../host/agent/turnScaffold';
import { buildCapabilityCandidateNotice } from '../../host/agent/capabilityCandidateNotice';
import { buildDesktopStopNotice } from '../../host/session/desktopStopNote';
import { getLibraryService } from '../../host/services/library/libraryService';
import {
  type ExternalEngineAdapter,
  getExternalEngineAdapter,
  getRemoteAgentEngineModelCatalogService,
  isExternalAgentEngine,
  resolveExternalEngineLaunch,
} from '../../host/services/agentEngine';
import {
  type ExternalAgentEngineFailureContext, recordExternalEngineFailure,
} from './agentEngineFailureRecorder';
import { buildTurnTerminalFailure } from './agentTurnTerminalFailure';
import { getAgentErrorMessage } from '../../shared/utils/agentErrorClassification';
import { createMarkSessionExecutionEnvironment } from '../../host/services/cloudRun/sessionExecutionEnvironmentMarker';
import { checkEnvironmentProtocol } from './environmentProtocolGate';
import { PROMPT_REQUIRED, REQUEST_INVALID } from '../../shared/contract/agentRunErrors';
import {
  AgentRunBodySchema,
  isPromptRequiredFailure,
  AgentToolResultBodySchema,
  type AgentRunBody,
} from './agentBodySchemas';
import { registerAgentLifecycleControlRoutes } from './agentLifecycleControls';
import { upgradeLegacyAnchor } from '../../host/tools/artifacts/artifactLocatorHost';
import type {
  AgentSessionManagerLike,
  SupabaseAgentBinding,
} from './agentRouteTypes';
import type { WebRouteLogger } from './routeTypes';
import { sanitizeAttachmentsForPersistence, stripInlineAttachmentBlocks } from '../../shared/utils/messageAttachments';
import { generateMessageId } from '../../shared/utils/id';
import { buildSessionTitle } from '../../shared/sessionTitlePlaceholder';
import { composeDesignCanvasSystemPrompt } from '../../shared/design/canvasSessionReminder';
import { AgentRunController } from './agentRunController';
import { getBackgroundTaskManager } from '../../host/session/backgroundTaskManager';
import { getTaskManager } from '../../host/task/TaskManager';
import { beginSteerSupersede, clearSteerSupersede } from '../../host/agent/steerSupersedeRegistry';
import { hasApprovedRmSettlementTargets, takeApprovedRmLeftovers } from '../../host/session/approvedRmSettlementTargets';
import { recordUnfinishedRmSettlementTargets } from '../../host/tools/modules/shell/unfinishedRmSettlementTargets';
import { settleOrHoldBackgroundRun } from '../../host/session/backgroundSettlementHold';
import { resolveStoredRunTerminalConclusion } from '../../host/task/runTerminalConclusion';
import { BrowserTakeoverErrors } from '../../host/task/browserTakeoverErrors';
import { readStoredBrowserTakeoverTaskHandoff } from '../../host/services/commandCenter/browserTakeoverTaskHandoff';
import { closeBackgroundRunAtTerminal, formatRunTerminalConclusionFailure, notifyForegroundTaskComplete } from '../../host/task/backgroundTaskTerminal';
import { getProjectSourceTrustFailureMarker, ProjectSourceTrustError } from '../../host/services/project/projectSourceTrustError';
import { getModelAuthFailureMarker, getModelUsageLimitFailureMarker } from '../../host/model/errorClassifier';
import { failedTaskProgress } from './failedTaskProgress';
import { AgentRunEventCollector } from './agentRunEventCollector';
import { sessionConflictReason } from './sessionConflictReason';
import { RunRegistry, RunSessionConflictError } from '../../host/runtime/runRegistry';
import { isTerminalRunStatus, type RunEnvelope } from '../../shared/contract/durableRun';
import {
  type RunControlTarget,
  type RunContext,
  type RunHandle,
} from '../../host/runtime/runContext';
import {
  createBridgeToolDispatch,
  type PendingLocalToolCall,
} from './agentBridgeToolDispatch';
import {
  type AgentDurableRouteDeps,
  createAgentDurableRouteRunLifecycle,
  resolveAgentDurableActivation,
  resolveNativeRunWorkspaceScope,
} from './agentDurableRouteLifecycle';
import { registerAgentCancelRoute } from './registerAgentCancelRoute';
import { registerAgentContinueRoute } from './registerAgentContinueRoute';
import { envResumeProbeFactory } from '../../host/ipc/envAssist.ipc';
import {
  admitDelegatedTurn,
  CloudRunRouteRuntime,
  handleCloudRunAdmission,
  registerCloudRunRoutes,
} from './cloudRunRoutes';
import { CloudRunWorkspaceError, planCloudRunWorkspace } from './cloudRunWorkspace';
import { channelCloudRuntimeDeps, wireChannelCloudRun } from './cloudChannelRun';
import { isWebServiceMode } from '../middleware/auth';
import { CloudCronScheduler } from '../../host/services/cloudRun/cloudCronScheduler';
import { CloudRunRetentionSweep } from '../../host/services/cloudRun/cloudRunRetention';
import type { CloudRunState } from '../../shared/contract/cloudRun';
import type { CloudRunLedger } from '../../host/services/cloudRun/cloudRunLedger';
import { answerOverflow } from '../../host/tools/modules/commandCenter/overflowQueueChoice';
import { steerOrQueue } from '../../host/runtime/steerQueueFence';
import { QueuedInputRepository } from '../../host/services/core/repositories/QueuedInputRepository';
import { getDatabase } from '../../host/services/core/databaseService';
import { getLogsPath } from '../../host/platform/appPaths';
import { getDefaultWorkDirectory, isLegacyDefaultWorkDirectory } from '../../host/config/configPaths';
import {
  isPlannedSessionWorkDirectory,
  maybeDivertCollidingSessionWorkDirectory,
  needsWorkspaceModelTitleForDeliverable,
  maybeReplanSessionWorkDirectory,
  planSessionWorkDirectory,
  releaseSessionWorkDirectoryClaim,
} from '../../host/config/sessionWorkDirectory';
import { listSessionWorkDirectoryReservations } from '../../host/config/sessionWorkDirectoryReservations';
import { materializeRunWorkDirectoryOnce } from '../../host/agent/runtime/workDirectoryMaterializer';
import { hasInteractiveUi } from '../../host/platform';
import { getProjectService } from '../../host/services/project/projectService';
import { resolveEffectiveMemoryMode, resolveProjectMemoryPolicySafe } from '../../host/agent/sessionMemoryPolicy';
import { getAuthService } from '../../host/services/auth/authService';
import {
  DEFAULT_EXTERNAL_FORK_CONTEXT_POLICY,
  SessionForkRuntimeContextService,
} from '../../host/services/sessionFork/context';
import { resolveSessionWorkspaceScope } from '../../host/services/sessionFork/workspace';
import {
  createClaudeContinuationResumeLaunch,
  createCodexContinuationResumeLaunch,
} from '../../host/services/agentEngine/externalEngineResumeBuilders';
import { IPC_CHANNELS } from '../../shared/ipc';
import { OrchestratorPermissionIsland } from '../../host/agent/orchestratorPermissions';
import type { AgentEvent, PermissionRequest } from '../../shared/contract';
import { getScriptedRunPermissionHandler } from '../../host/permissions/scriptedRunPermissionPolicy';
import { beginRunUserRuleContext, endRunPolicy } from '../../host/permissions/runPolicySnapshot';
import { resolveRunInitiatingText } from '../../host/permissions/runInitiatingText';
import { getConfigService as getHostConfigService } from '../../host/services/core/configService';
import {
  drainForegroundPermissionIsland,
  registerForegroundPermissionIsland,
  reregisterForegroundPermissionIsland,
  supersedeForegroundInteractiveApprovals,
  unregisterForegroundPermissionIsland,
} from '../foregroundPermissionRegistry';
import {
  createOfflineAgentRunResponseSink,
  createWebQueuedInputDrain,
  releaseThenTriggerWebQueuedInputDrain,
} from './webQueuedInputDrain';
import {
  createDelegationDrainHooks,
  createHostDelegationRuntime,
  stripDelegationOriginContext,
} from '../../host/services/delegation/delegationDrainHooks';
import { addDelegationModelNote, readDelegationSource } from '../../host/services/delegation/delegationDelivery';

export type { PendingLocalToolCall } from './agentBridgeToolDispatch';

export function buildQueuedAgentRunBody(envelope: ConversationEnvelope): AgentRunBody {
  const parsedBody = AgentRunBodySchema.safeParse({
    prompt: envelope.content,
    sessionId: envelope.sessionId,
    clientMessageId: envelope.clientMessageId,
    attachments: envelope.attachments,
    searchEnabled: envelope.searchEnabled,
    thinkingEnabled: envelope.thinkingEnabled,
    effortLevel: envelope.effortLevel,
    // N2：envelope 里的 delegationOrigin 只是存储形态，不是权威——一律剥掉，
    // 权威标记只经 runAgentTurn 带外 transport（投递层校验后注入）。
    context: envelope.context ? stripDelegationOriginContext(envelope.context) : undefined,
    goal: envelope.options?.goal,
    model: envelope.options?.modelSpec?.model,
    provider: envelope.options?.modelSpec?.provider,
  });
  if (!parsedBody.success) {
    throw new Error('Persisted queued input envelope is invalid');
  }
  return parsedBody.data;
}

interface AgentRouterDeps extends AgentDurableRouteDeps {
  runRegistry: RunRegistry;
  pendingLocalToolCalls: Map<string, PendingLocalToolCall>;
  logger: WebRouteLogger;
  tryGetSessionManager: () => Promise<AgentSessionManagerLike | null>;
  tryGetCLISessionManager?: () => Promise<AgentSessionManagerLike | null>;
  getSupabaseForSession: () => Promise<SupabaseAgentBinding | null>;
  getCloudRunLedger?: () => CloudRunLedger;
  registerQueuedInputStartupSweep?: (runStartupSweep: () => void) => void;
  registerQueuedInputEnqueueHook?: (onEnqueued: (sessionId: string) => void) => void;
  registerQueuedInputSendNowHook?: (sendNow: (input: {
    id: string;
    sessionId: string;
    envelope: ConversationEnvelope;
    delegationOrigin?: import('../../shared/contract/queuedInput').DelegationOriginMarker;
  }, route: 'active' | 'idle') => Promise<'sent' | 'steered' | 'queued'>) => void;
  registerCompanionRun?: (run: (body: AgentRunBody) => Promise<{ runId: string }>) => void;
  hasCompanionApprovalUi?: (sessionId: string, request: PermissionRequest) => boolean;
  publishCompanionEvent?: (sessionId: string, kind: string, payload: Record<string, unknown>) => void;
}

export type ActiveAgentLoop = RunControlTarget;

/** Presence is read at the call, never captured when the island is constructed. */
function liveHasApprovalUi(
  sessionId: string,
  request: PermissionRequest,
  hasCompanionApprovalUi: AgentRouterDeps['hasCompanionApprovalUi'],
): boolean {
  return hasInteractiveUi() || hasCompanionApprovalUi?.(sessionId, request) === true;
}

function extractWorkingDirectory(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const workingDirectory = (value as { workingDirectory?: unknown }).workingDirectory;
  return typeof workingDirectory === 'string' && workingDirectory.trim().length > 0
    ? workingDirectory.trim()
    : undefined;
}

async function ensureDefaultWebWorkingDirectory(): Promise<string> {
  const workDir = getDefaultWorkDirectory();
  await fs.mkdir(workDir, { recursive: true });
  return workDir;
}

/**
 * preflight 读到的会话是否已有历史消息。getSession 实际返回 SessionWithMessages
 * （cli/session.ts），messages 数组带消息上限——limit=1 时非空即「跑过至少一轮」。
 */
function persistedSessionHasMessages(session: Session | null): boolean {
  return ((session as (Session & { messages?: unknown[] }) | null)?.messages?.length ?? 0) > 0;
}

// ── run 入口幂等重放（N-RUNENTRY-IDEMPOTENT）────────────────────────────────
// 同 clientMessageId 的用户消息已存在时，重试不再建新 run，而是把既有 run 的
// 描述回给客户端。runId/status/eventCursor 取自该消息归因到的 durable run；
// 归因不到（非 durable 老轮 / 降级态）时 runId 与 eventCursor 为 null、status
// 为 'unknown'，由客户端决定怎么呈现。
interface RunEntryReplayPayload {
  runId: string | null;
  status: RunEnvelope['status'] | 'unknown';
  eventCursor: { nextEventSeq: number; checkpointSeq: number } | null;
}

async function readRunReplayEnvelope(runId: string | null): Promise<RunEnvelope | null> {
  if (!runId || !dbAvailable) return null;
  // 读库异常向上抛：吞成 null 会把「读不到」当「归因不到」回 status:'unknown'
  // 收口重放（rework r2）。
  return await getDatabase().getDurableRunRepository().get(runId);
}

function toRunReplayPayload(envelope: RunEnvelope | null): RunEntryReplayPayload {
  if (!envelope) return { runId: null, status: 'unknown', eventCursor: null };
  return {
    runId: envelope.runId,
    status: envelope.status,
    eventCursor: {
      nextEventSeq: envelope.cursor.nextEventSeq,
      checkpointSeq: envelope.cursor.checkpointSeq,
    },
  };
}

async function tryGetSharedCLISessionManager(): Promise<AgentSessionManagerLike | null> {
  if (!dbAvailable) return null;
  try {
    const { getSessionManager } = await import('../../cli/bootstrap');
    return getSessionManager();
  } catch {
    return null;
  }
}

function toWorkbenchMetadata(context?: ConversationEnvelopeContext): MessageMetadata | undefined {
  if (!context) return undefined;

  const workbench: WorkbenchMessageMetadata = {};
  if (context.workingDirectory !== undefined) {
    workbench.workingDirectory = context.workingDirectory;
  }
  // UX round2 20f：专家/命令 chip 此前只走桌面链路（useAgentIPC / agentAppService），
  // web 这条独立 HTTP 路径漏接，重开会话后用户消息上方 chip 行丢失——这里补齐。
  if (context.preferredAgentId !== undefined) {
    workbench.preferredAgentId = context.preferredAgentId;
  }
  if (context.preferredAgentName !== undefined) {
    workbench.preferredAgentName = context.preferredAgentName;
  }
  if (context.selectedAgent) {
    workbench.selectedAgent = { ...context.selectedAgent };
  }
  if (context.selectedPromptCommand) {
    workbench.selectedPromptCommand = {
      ...context.selectedPromptCommand,
      hints: context.selectedPromptCommand.hints ? [...context.selectedPromptCommand.hints] : undefined,
    };
  }
  if (context.pendingCommand) {
    workbench.pendingCommand = { ...context.pendingCommand };
  }
  if (context.routing) {
    workbench.routingMode = context.routing.mode;
    if (context.routing.targetAgentIds?.length) {
      workbench.targetAgentIds = [...context.routing.targetAgentIds];
    }
  }
  if (context.selectedSkillIds?.length) {
    workbench.selectedSkillIds = [...context.selectedSkillIds];
  }
  if (context.selectedConnectorIds?.length) {
    workbench.selectedConnectorIds = [...context.selectedConnectorIds];
  }
  if (context.selectedMcpServerIds?.length) {
    workbench.selectedMcpServerIds = [...context.selectedMcpServerIds];
  }
  if (context.turnCapabilityScopeMode) {
    workbench.turnCapabilityScopeMode = context.turnCapabilityScopeMode;
  }
  if (context.designBrief) {
    workbench.designBrief = context.designBrief;
  }
  if (context.executionIntent) {
    workbench.executionIntent = { ...context.executionIntent };
  }
  if (context.runtimeInput) {
    workbench.runtimeInputMode = context.runtimeInput.mode;
  }
  if (context.memoryTainted === true || context.mcpAppSource) workbench.memoryTainted = true;
  if (typeof context.mcpAppSource === 'string') workbench.mcpAppSource = context.mcpAppSource;
  if (context.voiceInput) {
    workbench.voiceInput = { ...context.voiceInput };
  }

  return Object.keys(workbench).length > 0 ? { workbench } : undefined;
}

/** 运行中插话不经过 runAgentTurn 的脚手架拼装。选区只进模型面，落库、展示和排队仍用原话。 */
function withLivePreviewSelection(
  content: string,
  context?: ConversationEnvelopeContext,
): { content: string; displayContent?: string } {
  const selection = buildLivePreviewSelectionContext(context?.livePreviewSelection);
  return selection.length ? { content: wrapWithTurnSystemContext(selection, content), displayContent: content } : { content };
}

/**
 * UX round2 20f：pin 资料是会话级状态、不在 envelope——持久化 user message 时把当前
 * pin 条目 id+标题快照进 metadata（与桌面 agentAppService.getPinnedLibrarySnapshot 对称）。
 */
function getPinnedLibrarySnapshot(sessionId?: string): Array<{ id: string; title: string }> | undefined {
  if (!sessionId) return undefined;
  try {
    const items = getLibraryService().getPinnedItems(sessionId);
    return items.length > 0
      ? items.map((item) => ({ id: item.id, title: item.title }))
      : undefined;
  } catch {
    return undefined;
  }
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();
  const {
    runRegistry,
    pendingLocalToolCalls,
    logger,
    tryGetSessionManager,
    tryGetCLISessionManager: tryGetCLISessionManagerOverride,
    getSupabaseForSession,
  } = deps;
  const sessionStore = createWebSessionStore({
    tryGetSessionManager: tryGetCLISessionManagerOverride ?? tryGetSharedCLISessionManager,
    tryGetInfraSessionManager: tryGetSessionManager,
    logger,
    getDatabase: async () => {
      const { getDatabase } = await import('../../host/services/core/databaseService');
      return getDatabase();
    },
    captureSessionForkAnchorEvidence: async (sessionId, messageId) => (
      getDatabase().captureSessionForkAnchorEvidence(sessionId, messageId)
    ),
  });

  const delegationHooks = createDelegationDrainHooks(createHostDelegationRuntime({
    getActiveRunId: (sessionId) => runRegistry.getBySessionId(sessionId)?.context.runId ?? null,
    logger,
  }));
  const queuedInputDrain = createWebQueuedInputDrain({
    getRepository: () => {
      const db = getDatabase().getDb();
      if (!db) {
        throw new Error('Queued input database is unavailable');
      }
      return new QueuedInputRepository(db);
    },
    hasActiveRun: (sessionId) => Boolean(runRegistry.getBySessionId(sessionId)),
    runEnvelope: async (envelope, response, onActivated, options) => {
      const runBody = buildQueuedAgentRunBody(envelope);
      const origin = options?.delegationOrigin;
      if (origin && await admitDelegated(runBody, origin, (cloudBody, cloudRunId) => runAgentTurn(cloudBody, response, {
        connectedClient: false, onDurableActivated: onActivated, delegationOrigin: origin, cloudRunId,
      }))) return;
      await runAgentTurn(runBody, response, {
        connectedClient: false,
        onDurableActivated: onActivated,
        ...(origin ? { delegationOrigin: origin } : {}),
      });
    },
    emitAgentEvent: (sessionId, event) => {
      broadcastSSE('agent:event', { ...event, sessionId });
    },
    notifyQueuedInputSettled: (settled) => {
      broadcastSSE(IPC_CHANNELS.QUEUED_INPUT_SETTLED, settled);
    },
    notifyQueuedInputActivated: (activated) => {
      broadcastSSE(IPC_CHANNELS.QUEUED_INPUT_ACTIVATED, activated);
    },
    delegation: delegationHooks,
    logger,
  });
  const markSessionExecutionEnvironment = createMarkSessionExecutionEnvironment({
    readSessionMetadata: async (sessionId) => {
      const sm = await tryGetSessionManager();
      const session = sm?.getSession ? await sm.getSession(sessionId, 1) : null;
      return session?.metadata;
    },
    patchSessionMetadata: async (sessionId, patch) => {
      const sm = await tryGetSessionManager();
      return (await sm?.patchSessionMetadata?.(sessionId, patch)) ?? false;
    },
    logger,
  });
  // ADR-087 S4B：服务模式把通道入站接进云端账本（admit 唯一入口），并给提升的
  // channel 行装执行体；桌面态两样都不装，通道行为不变。
  const getCloudLedger = () => deps.getCloudRunLedger?.() ?? getDatabase().getCloudRunLedger();
  const channelCloud = isWebServiceMode()
    ? wireChannelCloudRun({ getLedger: getCloudLedger, logger })
    : undefined;
  const cloudRunRuntime = new CloudRunRouteRuntime({
    getLedger: getCloudLedger,
    runRegistry,
    ...channelCloudRuntimeDeps(channelCloud),
    execute: (body, cloudRunId, options) => runAgentTurn(body, createOfflineAgentRunResponseSink(), {
      connectedClient: false,
      cloudRunId,
      ...(options?.delegationOrigin ? { delegationOrigin: options.delegationOrigin } : {}),
      ...(options?.onDurableActivated ? { onDurableActivated: options.onDurableActivated } : {}),
    }),
    // ADR-072 INV-4（rework r1）：排进账本的委托提升起跑时回填 target_run_id。
    onDelegateRunActivated: ({ queuedInputId, sessionId, runId }) =>
      delegationHooks.onActivated({ id: queuedInputId, sessionId }, { runId }),
    // ADR-081/087 S4B：manual 云端轮准入即打「跑过云」粘性会话标记（永不清理）。
    markSessionExecutionEnvironment,
    logger,
  });
  const admitDelegated = async (
    body: AgentRunBody,
    delegationOrigin: import('../../shared/contract/queuedInput').DelegationOriginMarker,
    runInline: (body: AgentRunBody, cloudRunId: string) => Promise<void>,
  ): Promise<boolean> => (await admitDelegatedTurn({
    runtime: cloudRunRuntime, body, delegationOrigin, runInline, logger,
    readSessionMetadata: async (sid) => (await (await tryGetSessionManager())?.getSession?.(sid, 1))?.metadata,
  })) !== 'direct';
  deps.registerQueuedInputStartupSweep?.(() => {
    queuedInputDrain.runStartupSweep();
    const startupSweep = cloudRunRuntime.runStartupSweep().catch((error) => {
      logger.error('[CloudRun] Startup sweep failed', error);
    });
    // ADR-087 S4（方案 B）：cloud webServer 自己排程 cron，admit 之后才执行；
    // 执行体缺省 fail-closed，等 FU5 的 OpenClaw 核对单关账后再接真执行体。
    const cloudCronDb = getDatabase().getDb();
    if (cloudCronDb) {
      new CloudCronScheduler({ db: cloudCronDb, getLedger: () => cloudRunRuntime.ledger() }).start();
      if (isWebServiceMode()) {
        void startupSweep.finally(() => {
          new CloudRunRetentionSweep({ db: cloudCronDb, runRegistry, logger }).start();
        });
      }
    } else {
      logger.error('[CloudCron] Scheduler not started: database unavailable');
    }
  });
  deps.registerQueuedInputEnqueueHook?.((sessionId) => queuedInputDrain.handleEnqueued(sessionId));
  deps.registerQueuedInputSendNowHook?.(async ({ id, sessionId, envelope, delegationOrigin }, route) => {
    if (route === 'idle') {
      const idleBody = buildQueuedAgentRunBody({ ...envelope, clientMessageId: id, sessionId });
      // I2/INV-4：sendNow 空闲分支也要回填 target_run_id（此前漏传 onDurableActivated）。
      const onDurableActivated = ({ runId }: { runId: string }) => delegationHooks.onActivated({ id, sessionId }, { runId });
      if (delegationOrigin && await admitDelegated(idleBody, delegationOrigin, (cloudBody, cloudRunId) => runAgentTurn(
        cloudBody, createOfflineAgentRunResponseSink(),
        { connectedClient: false, delegationOrigin, cloudRunId, onDurableActivated },
      ))) return 'sent';
      await runAgentTurn(
        idleBody,
        createOfflineAgentRunResponseSink(),
        {
          connectedClient: false,
          ...(delegationOrigin ? { delegationOrigin } : {}),
          onDurableActivated,
        },
      );
      return 'sent';
    }

    const activeLoop = runRegistry.getBySessionId(sessionId);
    if (!activeLoop) throw new Error(`Active queued input run disappeared: ${sessionId}`);
    const db = getDatabase().getDb();
    if (!db) throw new Error('Queued input database is unavailable');
    const repository = new QueuedInputRepository(db);
    const metadata = (() => {
      const base = toWorkbenchMetadata(envelope.context);
      const pinnedLibraryItems = getPinnedLibrarySnapshot(sessionId);
      if (!pinnedLibraryItems) return base;
      return { ...base, workbench: { ...(base?.workbench ?? {}), pinnedLibraryItems } };
    })();
    const outcome = await steerOrQueue(activeLoop, {
      sessionId,
      ...withLivePreviewSelection(envelope.content, envelope.context),
      clientMessageId: id,
      attachments: envelope.attachments,
      metadata,
      context: envelope.context,
      expectedTurnId: envelope.expectedTurnId,
    }, {
      enqueue: () => {
        if (!repository.requeueRedirectedInput(id)) {
          throw new Error(`Queued input could not return to waiting state: ${id}`);
        }
      },
    });
    return outcome.outcome === 'queued' ? 'queued' : 'steered';
  });

  const runAgentTurn = (...args: Parameters<typeof runObservedAgentTurn>): Promise<void> =>
    watchFirstModelRequest(args[0].sessionId, () => runObservedAgentTurn(...args));
  async function runObservedAgentTurn(
    body: AgentRunBody,
    res: Response,
    transport: (
      | { connectedClient: true; requestToken: string; originClientInstanceId?: string }
      | {
          connectedClient: false;
          /** ADR-072 K1C：投递层校验过的委托来源标记（带外，客户端永远给不了）。 */
          delegationOrigin?: import('../../shared/contract/queuedInput').DelegationOriginMarker;
          /** `/interrupt` 在无活跃前台轮次时起新一轮：保留本次改向作废窗口并作废/登记等待审批的后台操作指纹。 */
          fromSteer?: boolean;
          onDurableActivated?: (activation: { runId: string; activatedAt: number }) => void;
          /** 幂等重放命中：不建新 run，调用方按既有 runId 收口回执（不再发 run_started）。
           * 离线调用方传了它才允许重放收口；不传（drain / send-now idle 排队投递）时
           * 一律落回真实起跑——没有回执通道的重放会被上层当成功结算（drainOne 标
           * consumed），上一轮失败后的重投就被静默吞掉（rework r1）。
           */
          onReplayedRun?: (replay: { runId: string | null }) => void;
        }
    ) & { cloudRunId?: string },
  ): Promise<void> {
    const { prompt, project, sessionDir, model, provider, eventFilter } = body;
    const clientMessageId = body.clientMessageId?.trim()
      ? body.clientMessageId.trim()
      : undefined;

    if (!prompt.trim() && !body.attachments?.length) {
      if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, 'failed');
      res.status(400).json({ error: 'Missing prompt', code: PROMPT_REQUIRED });
      return;
    }

    // 使用请求中的 sessionId，或生成一个临时的（web 模式兼容）
    const sessionId = body.sessionId?.trim() || `web-session-${randomUUID()}`;

    // 幂等重放前置查重（N-RUNENTRY-IDEMPOTENT）：首轮结束后客户端拿同一
    // clientMessageId 重试（丢回执 / 断线重连 / 双击）此前会静默再起一轮、追加
    // 重复用户消息并重复计费。同会话已存在该消息 ⇒ 不建新 run、不追加消息，
    // HTTP 入口回 200 JSON（不是 409——409 专指「另一条 run 正在跑」）。
    // 以下情况都不在此收口，落回下方 run 注册的现有分支（活跃时 409，否则真跑）：
    // ① 本会话挂着任何活跃 run——不只是归因 run（durable 非终态 / 归因 run 即
    //   活跃 run），同会话另一条 run 活跃时同样不能收口：前端把 200 JSON 当
    //   SSE 解析零事件后走流尾兜底 clearSessionProcessing，会把那条活跃 run 的
    //   运行中状态清掉（rework r2）。
    // ② 查重链路（归因 / envelope 点读）读库异常——拿不到确定状态不是「归因不
    //   到」，吞成 replayed(unknown) 会让终态失败轮的重试静默无反应；照常真跑
    //   一轮，与基线同窗口行为一致，且 warn 留痕（rework r2）。
    // ③ 归因 run 终态 failed——失败轮的客户端重试（renderer 错误卡重试/编辑重发、
    //   排队输入 requeue 重投）都复用原 clientMessageId，重试语义就是再跑一轮；
    //   重放对 HTTP 是 200 JSON 被前端按 SSE 解析（零事件、UI 无反应），该 id
    //   从此再也起不了新 run（rework r1）。
    // ④ 没传 onReplayedRun 的离线投递（drain / send-now idle 排队重投）——它们的
    //   重投只发生在上一轮失败（requeueAfterFailure）或崩溃孤儿恢复之后，静默
    //   收口会被上层当成功结算（drainOne 标 consumed），排队输入被吞（rework r1）。
    if (clientMessageId) {
      let replayedMessage: Awaited<ReturnType<typeof sessionStore.findUserMessageByClientMessageId>> | null = null;
      let replayEnvelope: RunEnvelope | null = null;
      try {
        const hit = await sessionStore.findUserMessageByClientMessageId(
          sessionId,
          clientMessageId,
        );
        if (hit) {
          // 两读都成功才认定可判定；任一读抛异常进 catch，不当「查不到」。
          replayEnvelope = await readRunReplayEnvelope(hit.runId);
          replayedMessage = hit;
        }
      } catch (error) {
        logger.warn(
          `[AgentRouter] Replay precheck read failed for clientMessageId ${clientMessageId} in ${sessionId}; starting a new run:`,
          error,
        );
      }
      if (replayedMessage) {
        const activeRunId = runRegistry.getBySessionId(sessionId)?.context.runId;
        const runStillActive = activeRunId != null
          || (replayEnvelope ? !isTerminalRunStatus(replayEnvelope.status) : false);
        const earlierRunFailed = replayEnvelope?.status === 'failed';
        const canSettleReplay = transport.connectedClient
          || transport.onReplayedRun !== undefined;
        if (!runStillActive && !earlierRunFailed && canSettleReplay) {
          const replay = toRunReplayPayload(replayEnvelope);
          logger.info('run entry replayed', {
            sessionId,
            clientMessageId,
            runId: replay.runId,
          });
          if (transport.connectedClient) {
            res.status(200).json({
              replayed: true,
              sessionId,
              clientMessageId,
              runId: replay.runId,
              status: replay.status,
              eventCursor: replay.eventCursor,
            });
            return;
          }
          transport.onReplayedRun?.({ runId: replay.runId });
          return;
        }
      }
    }
    const durableActivation = transport.connectedClient
      ? resolveAgentDurableActivation(deps, res)
      : (() => {
        const rollout = deps.getDurableRunRollout?.();
        if (rollout?.policy.durableActivation && !rollout.ready) {
          throw new Error('Durable Run persistence is unavailable');
        }
        return rollout?.policy.durableActivation ?? true;
      })();
    if (durableActivation === null) {
      if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, 'failed');
      return;
    }
    let preflightDisconnected = transport.connectedClient && res.destroyed;
    const markPreflightDisconnected = (): void => {
      preflightDisconnected = true;
    };
    if (transport.connectedClient) {
      res.once('close', markPreflightDisconnected);
    }

    // Preflight must finish before writeHead so a same-session race can be
    // rejected with an HTTP 409 instead of a misleading 200 SSE stream.
    let persistedSession: Session | null = null;
    let sessionManagerForRun: AgentSessionManagerLike | null = null;
    let sessionPreflightReadFailed = false;
    // 行「确认还不存在」：preflight 真读了（sm 带 getSession、读未失败）且返回 null。
    // 只有这种确认缺失才把 kickoff 的 running 写推迟到建行后（见 pre-persist 处）；
    // 读失败或 sm 缺席（降级态）保持原地点写，行为不变。
    let sessionRowMissingAtPreflight = false;
    try {
      const sm = await tryGetSessionManager();
      sessionManagerForRun = sm ?? null;
      if (sm?.getSession) {
        persistedSession = await sm.getSession(sessionId, 1);
        sessionRowMissingAtPreflight = persistedSession === null;
      }
    } catch (err) {
      sessionPreflightReadFailed = true;
      logger.warn(`[AgentRouter] Failed to restore session ${sessionId}:`, err);
    }

    // ADR-081/087 S4B：admit 时会话行可能尚不存在（标记没写成），run 真正起跑、
    // 会话恢复后再补一次；仍缺失只 warn（mark 实现内），不阻塞 run。
    if (transport.cloudRunId && body.environmentSelection?.environmentId) {
      void markSessionExecutionEnvironment(sessionId, body.environmentSelection.environmentId);
    }

    const rawRequestWorkingDirectory =
      typeof project === 'string' && project.trim().length > 0
        ? project.trim()
        : typeof sessionDir === 'string' && sessionDir.trim().length > 0
          ? sessionDir.trim()
          : extractWorkingDirectory(body.context);
    const requestedWorkingDirectory = rawRequestWorkingDirectory && !isLegacyDefaultWorkDirectory(rawRequestWorkingDirectory)
      ? rawRequestWorkingDirectory
      : undefined;
    let resolvedProject: string | undefined = rawRequestWorkingDirectory;
    if (!resolvedProject) {
      const fromSession = persistedSession?.workingDirectory?.trim();
      if (fromSession) resolvedProject = fromSession;
    }
    // 旧默认目录 <dataDir>/work 已经存进了一批会话（请求里也可能原样带回来）：按没有目录处理，走下面的新默认目录
    if (resolvedProject && isLegacyDefaultWorkDirectory(resolvedProject)) resolvedProject = undefined;
    // 撞名占用集（rework r2）：其它会话行已记下（可能尚未落盘）的工作目录。懒开后
    // 只看磁盘会让两个同日同题会话共享产出目录；只在要规划/重规划/撞名改道时才查这一次。
    const needsWorkDirReservations = !resolvedProject
      || isPlannedSessionWorkDirectory(persistedSession?.workingDirectory ?? '');
    const workDirReservations = needsWorkDirReservations && dbAvailable && !sessionPreflightReadFailed
      ? await listSessionWorkDirectoryReservations({ exceptSessionId: sessionId })
      : [];
    let selectedEngine = normalizeAgentEngineSession(persistedSession?.engine);
    // 请求退出（包括预检抛错）时只归还本次新占的名字，绝不释放行内原路径。
    using claim = {
      pending: undefined as string | undefined,
      [Symbol.dispose]() { this.release(); },
      release() {
        if (this.pending) releaseSessionWorkDirectoryClaim(this.pending);
        this.pending = undefined;
      },
    };
    let firstRunNoFolderSession = false;
    if (!resolvedProject) {
      // 无文件夹首轮只规划路径，首次非只读工具或外部引擎 preflight 才 mkdir。
      // 数据库降级后仍可能 durable: true，必须同时检查 status，否则每轮都会新开带后缀的目录。
      // 读取失败或会话行缺失时继续用扁平默认目录。
      const persistenceHealth = getPersistenceHealth();
      const persistenceIsDurable = persistenceHealth.durable === true
        && (persistenceHealth.status === 'available' || persistenceHealth.status === 'recovered');
      firstRunNoFolderSession = dbAvailable
        && !sessionPreflightReadFailed
        && persistenceIsDurable
        && persistedSession !== null
        && !persistedSession.workingDirectory?.trim()
        && !persistedSessionHasMessages(persistedSession);
      const deferWorkspaceTitle = firstRunNoFolderSession && !isExternalAgentEngine(selectedEngine.kind)
        && !body.goal && !prompt.trimStart().startsWith('/')
        && !needsWorkspaceModelTitleForDeliverable(prompt);
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('workspace_planning');
      try {
        resolvedProject = firstRunNoFolderSession
          ? await planSessionWorkDirectory({
            sessionTitle: persistedSession?.title,
            userMessage: prompt,
            deferModelTitle: deferWorkspaceTitle,
            askTitle: async (titlePrompt, signal) => {
              const { quickTask, isQuickModelAvailable } = await import('../../host/model/quickModel');
              return isQuickModelAvailable() ? quickTask(titlePrompt, undefined, signal) : undefined;
            },
            attachments: body.attachments,
            reservedPaths: workDirReservations,
            exhaustedSuffix: transport.cloudRunId?.slice(0, 8),
          })
          : await ensureDefaultWebWorkingDirectory();
        if (firstRunNoFolderSession && !transport.cloudRunId) claim.pending = resolvedProject;
        if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_run_setup');
        logger.info(`[AgentRouter] No project/sessionDir/context workingDirectory, falling back to app work dir ${resolvedProject}`);
      } catch (error) {
        if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, 'failed');
        if (transport.connectedClient) {
          res.status(500).json({ error: formatError(error), code: 'RUN_WORKSPACE_UNAVAILABLE' });
          return;
        }
        throw error;
      }
    }

    // 懒开目录的改名收口（N-DELIVERABLE-WORKDIR-LAZY）：首轮规划名取首条消息的
    // 第一个分句（智能标题要几十秒后才落库）。目录值来自会话行、仍是未落盘的规划
    // 路径、且智能标题已可用时，按标题重新规划并回写——「只补空」回写规则的唯一
    // 例外，盘上零改动；已落盘/标题不可用/路径不是规划形状时 maybeReplan 返回
    // undefined，什么都不发生。回写粘不住（无 updateSession）就不改，避免行与运行分叉。
    // 撞名改道（rework r2）：行内路径同时被其它会话行记下（规划期竞态残留）且盘上
    // 还没内容时，趁运行还没开始改道到下一个空闲后缀——运行中 cwd 不可变（run-scoped
    // ToolExecutor），落盘那一刻才改道已经晚了，必须在 preflight 收口。
    const sessionRowWorkingDirectory = persistedSession?.workingDirectory?.trim();
    const replanExistingSessionDirectory = async (): Promise<void> => {
      if (!sessionRowWorkingDirectory || resolvedProject !== sessionRowWorkingDirectory || !sessionManagerForRun?.updateSession) return;
      const replanned = await maybeReplanSessionWorkDirectory({
        workingDirectory: sessionRowWorkingDirectory,
        sessionTitle: persistedSession?.title,
        loadFirstUserMessage: async () => (await sessionManagerForRun?.getMessages?.(sessionId, 1))?.find((message) => message.role === 'user'),
        reservedPaths: workDirReservations,
      });
      const diverted = replanned
        ? undefined
        : await maybeDivertCollidingSessionWorkDirectory({
          workingDirectory: sessionRowWorkingDirectory,
          reservedPaths: workDirReservations,
        });
      const nextWorkingDirectory = replanned ?? diverted;
      if (nextWorkingDirectory && !transport.cloudRunId) {
        claim.pending = nextWorkingDirectory;
        resolvedProject = nextWorkingDirectory;
        return;
      }
      if (nextWorkingDirectory) {
        try {
          await sessionManagerForRun.updateSession(sessionId, {
            workingDirectory: nextWorkingDirectory,
            updatedAt: Date.now(),
          });
          // 回写成功才切运行目录：粘不住就保持原路径，本轮与行内值不分叉
          resolvedProject = nextWorkingDirectory;
          logger.info(`[AgentRouter] Re-planned colliding session work dir for ${sessionId}: ${sessionRowWorkingDirectory} -> ${nextWorkingDirectory}`);
        } catch (err) {
          logger.warn(`[AgentRouter] Failed to persist re-planned workingDirectory for ${sessionId}:`, err);
        }
      }
    };
    if (!transport.cloudRunId) await replanExistingSessionDirectory();

    const ownerUserId = getAuthService().getCurrentUser()?.id ?? null;
    // 写边界预检（identity 快照缺失/变化、Source 未信任）fail-closed 抛 ProjectSourceTrustError：
    // 在写 SSE 之前收口成可确认的 422（renderer 出「确认并重发」入口）；其余错误原样
    // 上抛，由 handleServerError 出 JSON。此时 run 尚未注册、SSE 名额尚未占用，无需回滚。
    let runWorkspaceScope: ReturnType<typeof resolveSessionWorkspaceScope>;
    try {
      runWorkspaceScope = resolveSessionWorkspaceScope(
        persistedSession,
        ownerUserId,
        dbAvailable ? getDatabase() : {},
        getProjectService(),
      );
    } catch (error) {
      if (!(error instanceof ProjectSourceTrustError)) throw error;
      logger.warn('[AgentRouter] run rejected by Project Source trust gate', {
        sessionId,
        kind: error.kind,
        sourcePath: error.sourcePath,
      });
      if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, 'failed');
      if (transport.connectedClient) {
        res.status(422).json(error.toHttpBody());
        return;
      }
      throw error;
    }
    if (runWorkspaceScope?.version.startsWith('isolated-v1:')) {
      // An isolated Fork's durable worktree is authoritative for the whole
      // run lifecycle, including Native RunContext/tool execution. Request
      // context and the legacy session cwd are only source provenance here.
      resolvedProject = runWorkspaceScope.primaryRoot;
    }
    if (runWorkspaceScope && !runWorkspaceScope.version.startsWith('isolated-v1:')) {
      // A saved Source replacement can leave both the session row and a mounted
      // client's request pointing at the removed folder. Repair only absent paths
      // outside the verified scope; valid project subdirectories keep their cwd.
      const verifiedScope = runWorkspaceScope;
      const isRemovedProjectDirectory = (directory: string): boolean =>
        !resolveWorkspacePath(verifiedScope, directory, 'read') && !existsSync(directory);
      if (persistedSession?.workingDirectory && isRemovedProjectDirectory(persistedSession.workingDirectory)) {
        if (!sessionManagerForRun?.updateSession) throw new Error('SESSION_WORKSPACE_RECOVERY_UNAVAILABLE');
        await sessionManagerForRun.updateSession(sessionId, {
          workingDirectory: runWorkspaceScope.primaryRoot,
          updatedAt: Date.now(),
        });
        persistedSession = { ...persistedSession, workingDirectory: runWorkspaceScope.primaryRoot };
      }
      if (isRemovedProjectDirectory(resolvedProject)) {
        resolvedProject = runWorkspaceScope.primaryRoot;
        logger.info('[AgentRouter] Using verified primary Source after folder replacement', { sessionId, projectId: runWorkspaceScope.projectId });
      }
    }
    let cloudWorkspacePlan: Awaited<ReturnType<typeof planCloudRunWorkspace>>;
    let cloudWorkspaceNote: string | undefined;
    if (transport.cloudRunId) {
      const updateSession = sessionManagerForRun?.updateSession?.bind(sessionManagerForRun);
      try {
        cloudWorkspacePlan = await planCloudRunWorkspace({
          cloudRunId: transport.cloudRunId,
          sessionId,
          ledger: cloudRunRuntime.ledger(),
          requestedWorkingDirectory,
          persistedSession,
          sessionPreflightReadFailed,
          runWorkspaceScope,
          plannedWorkingDirectory: firstRunNoFolderSession ? resolvedProject : undefined,
          prompt,
          attachments: body.attachments,
          reservedPaths: workDirReservations,
          readStoredWorkingDirectory: () => getDatabase().getSession(sessionId)?.workingDirectory,
          updateSession: updateSession
            ? async (updates, options) => { await updateSession(sessionId, updates, options); }
            : undefined,
          logger,
        });
      } catch (error) {
        cloudRunRuntime.settle(transport.cloudRunId, 'failed');
        if (transport.connectedClient) {
          res.status(500).json({ error: formatError(error), code: 'RUN_WORKSPACE_UNAVAILABLE' });
          return;
        }
        throw error;
      }
      if (cloudWorkspacePlan) {
        resolvedProject = cloudWorkspacePlan.workspacePath;
        if (persistedSession) persistedSession = { ...persistedSession, workingDirectory: resolvedProject };
        if (isExternalAgentEngine(selectedEngine.kind)) {
          selectedEngine = { ...selectedEngine, cwd: resolvedProject };
        }
      } else if (!runWorkspaceScope) {
        await replanExistingSessionDirectory();
      }
    }
    // 外部引擎把 resolvedProject 当子进程 cwd，缺失会被 assertWorkspaceCwd 硬拒
    // （"must exist"）——懒开目录对它们没有「等首个写工具」的余地，preflight 落盘。
    if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_workspace_materialization');
    const deferExternalDirectory = isExternalAgentEngine(selectedEngine.kind) && claim.pending === resolvedProject && !firstRunNoFolderSession;
    if (isExternalAgentEngine(selectedEngine.kind) && resolvedProject && !cloudWorkspacePlan && !deferExternalDirectory) {
      await materializeRunWorkDirectoryOnce(resolvedProject, { sessionId });
    }
    // 会话有真实 Project scope 时把 native run（durable 与非 durable 同一份）的写边界钉成该项目，
    // 与 orchestrator 路径（cron/唤醒/IPC）和外部引擎一致。此前只传 workspace 字符串，
    // createRunContext 兜底铸造 legacy-background-authority：只读 Source 不设防、Additional
    // Source 不在界内，恢复侧拿假 id 查项目库还会误判 scope drift（N-DURABLE-FOLLOWUPS-0917）。
    const nativeRunWorkspaceScope = resolveNativeRunWorkspaceScope({
      sessionScope: runWorkspaceScope,
      workspace: resolvedProject,
    });
    if (runWorkspaceScope && !nativeRunWorkspaceScope) {
      logger.info('[AgentRouter] Session WorkspaceScope not bindable to the native run, keeping legacy fallback', {
        sessionId,
        projectId: runWorkspaceScope.projectId,
        isolatedFork: runWorkspaceScope.version.startsWith('isolated-v1:'),
      });
    }
    const explicitForkLineage = isExternalAgentEngine(selectedEngine.kind) && dbAvailable
      ? getDatabase().getSessionForkLineage(
          sessionId,
          ownerUserId,
        )
      : null;
    const persistedForkExternalSessionId = explicitForkLineage
      ? selectedEngine.externalSessionId?.trim() || undefined
      : undefined;
    if (
      persistedForkExternalSessionId
      && isExternalAgentEngine(selectedEngine.kind)
    ) {
      new SessionForkRuntimeContextService(getDatabase()).assertConsumedForResume(
        sessionId,
        selectedEngine.kind,
      );
    }

    // per-token 并发上限（WP3-4，fail-closed）：必须在 writeHead 之前拒。
    const releaseSseSlot = transport.connectedClient
      ? agentRunSseLimiter.tryAcquire(transport.requestToken)
      : () => {};
    if (!releaseSseSlot) {
      if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, 'failed');
      res.status(429).json({ error: 'Too many concurrent runs for this token', code: 'TOO_MANY_CONNECTIONS' });
      return;
    }

    let runContext: RunContext | undefined;
    let runHandle: RunHandle | undefined;
    let cloudRunTerminalState: CloudRunState | undefined;
    let foregroundPermissionIsland: OrchestratorPermissionIsland | undefined;
    const durableRunLifecycle = createAgentDurableRouteRunLifecycle({
      runRegistry,
      sessionId,
      workspace: resolvedProject,
      ...(nativeRunWorkspaceScope ? { workspaceScope: nativeRunWorkspaceScope } : {}),
      durableActivation,
      externalEngine: isExternalAgentEngine(selectedEngine.kind) ? selectedEngine.kind : undefined,
      externalSessionId: persistedForkExternalSessionId,
      logger,
    });
    let externalDurableLifecycle: Awaited<ReturnType<typeof durableRunLifecycle.start>>['externalLifecycle'];
    let runCorrelationId: string;
    try {
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_durable_run_start');
      const started = await durableRunLifecycle.start();
      runHandle = started.runHandle;
      externalDurableLifecycle = started.externalLifecycle;
      runContext = runHandle.context;
      runCorrelationId = runContext.runId;
      if (transport.cloudRunId) cloudRunRuntime.bindExecutionRunId(transport.cloudRunId, runCorrelationId);
      if (claim.pending === resolvedProject && !firstRunNoFolderSession) {
        try {
          if (!sessionManagerForRun?.updateSession) throw new Error('SESSION_WORKSPACE_UPDATE_UNAVAILABLE');
          await sessionManagerForRun.updateSession(sessionId, {
            workingDirectory: resolvedProject,
            updatedAt: Date.now(),
          });
          claim.pending = undefined;
          // 启动校验读取本轮快照；只同步跟随原规划目录的 cwd，不覆盖显式选择。
          if (deferExternalDirectory && selectedEngine.cwd === sessionRowWorkingDirectory) {
            selectedEngine = { ...selectedEngine, cwd: resolvedProject };
          }
          if (persistedSession) persistedSession = { ...persistedSession, workingDirectory: resolvedProject };
          if (deferExternalDirectory) await materializeRunWorkDirectoryOnce(resolvedProject, { sessionId });
        } catch (err) {
          logger.warn(`[AgentRouter] Failed to prepare re-planned workingDirectory for ${sessionId}:`, err);
          claim.release();
          const failure = new CloudRunWorkspaceError(err);
          failure.message = 'Session workspace could not be prepared';
          throw failure;
        }
      } else if (firstRunNoFolderSession) {
        claim.pending = undefined;
      }
      // 会话独占到手才复制前一轮文件、改会话目录：撞活跃 run 被拒时什么都没动过。
      cloudWorkspaceNote = (await cloudWorkspacePlan?.materialize())?.seededNote;
      if (!transport.connectedClient) {
        transport.onDurableActivated?.({
          runId: runCorrelationId,
          activatedAt: Date.now(),
        });
      }
    } catch (error) {
      releaseSseSlot();
      if (error instanceof CloudRunWorkspaceError) {
        // 已注册的 run 先让出会话再结算账本：结算会立刻提升下一条排队 run。
        await durableRunLifecycle.markFailure({ disconnected: false, message: error.message });
        await releaseThenTriggerWebQueuedInputDrain({
          release: () => durableRunLifecycle.release(),
          sessionId,
          triggerDrain: queuedInputDrain.handleReleasedSession,
        });
      }
      if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, 'failed');
      if (error instanceof RunSessionConflictError) {
        if (transport.connectedClient) {
          res.status(409).json({
            error: error.message,
            code: error.code,
            sessionId,
            activeRunId: error.existingRunId,
            conflictReason: await sessionConflictReason(sessionId, error.existingRunId),
          });
          return;
        }
        throw error;
      }
      if (transport.connectedClient && !preflightDisconnected && !res.destroyed) {
        res.status(500).json({
          error: formatError(error),
          code: error instanceof CloudRunWorkspaceError ? error.code : 'RUN_REGISTRATION_FAILED',
        });
        return;
      }
      throw error;
    }

    // Auxiliary session-command tasks have their own permission islands, separate
    // from the foreground registry. Plain new turns leave waiting background work
    // alone; only an idle-foreground redirect steer withdraws it.
    if (!('delegationOrigin' in transport && transport.delegationOrigin)) {
      if ('fromSteer' in transport && transport.fromSteer) {
        beginSteerSupersede(sessionId, clientMessageId);
        supersedeForegroundInteractiveApprovals(sessionId);
        // Parked cards are skipped by the supersede above; a redirect still ends their wait.
        drainForegroundPermissionIsland(sessionId);
        getTaskManager().cancelBackgroundTasksAwaitingApproval(sessionId);
        logger.info('[AgentRouter] /interrupt superseded idle-foreground approvals before continuation', { sessionId, runId: runCorrelationId });
      } else {
        clearSteerSupersede(sessionId, clientMessageId);
      }
    }

    if (transport.connectedClient) {
      res.once('close', releaseSseSlot);
    }
    if (preflightDisconnected || res.destroyed) releaseSseSlot();

    // A request accepted before its page closed still runs, without writing headers to a dead socket.
    if (transport.connectedClient && !preflightDisconnected && !res.destroyed) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
    }

    const taskId = `task-${Date.now()}`;
    const runController = new AgentRunController({
      res,
      runId: runCorrelationId,
      sessionId,
      runHandle,
      logger,
      tryGetSessionManager,
      mirrorToBroadcast: !transport.connectedClient,
      originClientInstanceId: transport.connectedClient ? transport.originClientInstanceId : undefined,
      eventFilter,
    });

    // N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO：后台 lane 的审批可以在 run 收线**之后**
    // 才抛（ask 晚于 finalize 几秒）。收线清理看到「岛上无 pending」已把岛注销，迟到的
    // permission_request 照常发事件，但注册表里没有这座岛——快照补全列不出它、点击应答
    // 落 unknown_request。岛再抛未裁决审批时把**自己**挂回注册表（已在表里就不动；新 run
    // 已在位时挂进 retained，不覆盖 active——停靠的旧 run 被新 run 取代、还没收线时也走这里）；
    // 收线后最后一条审批结算（resolved 且岛已空）时随手注销。
    const emitIslandEvent = (event: AgentEvent): void => {
      if (event.type === 'permission_request' && foregroundPermissionIsland) {
        if (!event.data?.resolved) {
          reregisterForegroundPermissionIsland(sessionId, foregroundPermissionIsland);
        } else if (runController.settled && !foregroundPermissionIsland.hasPendingRequests()) {
          unregisterForegroundPermissionIsland(sessionId, foregroundPermissionIsland);
        }
      }
      runController.emitAgentEvent(event);
    };

    if (transport.connectedClient) {
      res.once('close', runController.cancelForDisconnect);
      res.off('close', markPreflightDisconnected);
    }
    if (preflightDisconnected || res.destroyed) {
      runController.cancelForDisconnect();
    }
    runController.emitSSE('task_start', {
      taskId,
      prompt,
      sessionId,
      ...(clientMessageId ? { clientMessageId } : {}),
      ...(runHandle ? { runId: runHandle.context.runId } : {}),
    });
    // kickoff running 写：新会话的行此刻还没建（try 内 prePersistUserMessage 才建行），
    // 在这里写必然 assertAccessibleSession 抛 Session not found ⇒ 每个新会话一条
    // 「Failed to persist session status running」WARN（基线实测 3/3 个新会话各一条）。
    // 行确认缺失就不在这里写：新会话的 running 在建行之后补写；老会话/读失败/降级态
    // 维持原地点写不变。终态写路径（interrupted/completed/error）不在此列，照旧原样写。
    if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_running_status');
    if (!sessionRowMissingAtPreflight) {
      await runController.updateSessionStatus('running');
    }

    let externalEngineFailureContext: ExternalAgentEngineFailureContext | undefined;
    // try 路径 commitTurn 成功后置位：catch 里的失败收口据此避免二次 commit。
    let turnCommitted = false;
    // try 块内装配（那里才有 runModelConfig/history/userMsg 这些块内 const），
    // catch 里调用：引擎失败在 finalize 后会再抛，try 的 commitTurn 被跳过，
    // 不补 commit 失败就只活在内存事件里，刷新后「无回复也无失败提示」。
    // 交接时传 null，保留本轮消息和投影，不附加失败信息。
    let commitThrownTurn: ((fallbackMessage: string | null) => Promise<void>) | null = null;
    // runEventCollector 是 try 块内 const，catch 读不到。取消事件在这里留一笔，抛错收线时不把取消改成接管。
    let backgroundRunCancelled = false;
    let takeoverErrors: BrowserTakeoverErrors | undefined;
    const readErrorHandoff = async () => {
      // A live browser alone cannot replace a foreground failure. Only a
      // running background task has a waiting row to own the handoff.
      const takeoverBlocked = !takeoverErrors || !getBackgroundTaskManager().isTaskRunning(sessionId)
        || backgroundRunCancelled
        || runController.backgroundSettlementInput({
          status: 'error',
          errorCode: typeof runController.lastTerminalErrorData?.code === 'string'
            ? runController.lastTerminalErrorData.code
            : undefined,
        }).errorCode === RUN_ERROR_CODE_MAX_ITERATIONS
        || hasApprovedRmSettlementTargets(sessionId, runContext?.runId);
      return takeoverBlocked ? undefined : readStoredBrowserTakeoverTaskHandoff(sessionId);
    };
    let finishOpeningUserMessage: ((ready: boolean) => void) | undefined;

    try {
      // 解析有效的 model/provider:body 显式参数 > session override > 默认。
      // 切换 UI 把模型写进 modelSessionState 后,/api/run 必须从这里读,
      // 否则 UI 切换看似生效但推理仍走 default(实测:UI 选 deepseek,日志仍 xiaomi)。
      let effectiveModel = model;
      let effectiveProvider = provider;
      // 自动模式（override.adaptive=true）：不用 override 的占位模型（保持默认模型），
      // 但必须把 adaptive 标志透传进 agent loop 的 modelConfig，
      // 否则 adaptiveRouter 简单任务路由 / vision capability fallback 全部失效
      //（实测 0.16.89：UI 选"自动"后日志仍报"显式模型 ... 不启用 vision fallback"）。
      let sessionAdaptive = false;
      // 只有 model 和 provider 都未显式给出才读 session override（audit R1-MED2：
      // 半显式 body（只传 model）不能拿 override 的 provider 拼成杂交配置，
      // 例如显式 deepseek-chat + 持久化 zhipu override → zhipu/deepseek-chat）。
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_model_override');
      if (!effectiveModel && !effectiveProvider) {
        const { getModelSessionState } = await import('../../host/session/modelSessionState');
        const { rehydrateModelOverrideFromSession } = await import('../../host/session/modelOverridePersistence');
        // 重启后内存 Map 为空：按 session 持久化标记回灌（模板=engine 的"DB 列每轮现读"）。
        // 未切换过的会话没有标记，不回灌，仍跟随全局默认。
        const override = getModelSessionState().getOverride(sessionId)
          ?? rehydrateModelOverrideFromSession(persistedSession);
        if (override?.adaptive === true) {
          sessionAdaptive = true;
        } else if (override) {
          effectiveProvider = override.provider;
          effectiveModel = override.model;
        }
      }
      if (effectiveModel && effectiveProvider && runContext) {
        runRegistry.setModelSpec(runContext.runId, {
          provider: effectiveProvider,
          model: effectiveModel,
        });
      }

      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_cli_imports');
      const { createCLIAgent } = await import('../../cli/adapter');
      const { createAgentLoop, createRunToolExecutor } = await import('../../cli/bootstrap');

      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_workspace_backfill');
      // 首轮生效值补写（只补空）：working_directory 为空的会话每次重开都按
      // 上面的解析链重解析，而 context.workingDirectory 来自 renderer 全局
      // workspace 值（随其他会话切目录漂移）→ 同一会话隔天 <env> 目录漂移。
      // 已持久化的值（用户显式选择或既有补写）不覆盖。
      if (
        persistedSession &&
        !persistedSession.workingDirectory?.trim() &&
        resolvedProject &&
        sessionManagerForRun?.updateSession
      ) {
        try {
          await sessionManagerForRun.updateSession(sessionId, {
            workingDirectory: resolvedProject,
            updatedAt: Date.now(),
          });
        } catch (err) {
          logger.warn(`[AgentRouter] Failed to backfill workingDirectory for ${sessionId}:`, err);
        }
      }

      if (isExternalAgentEngine(selectedEngine.kind)) {
        // 外部引擎分支在 preferredAgentId 路由真相块之前 return——显式 agent 选择
        // 在引擎会话不适用，此前完全静默（chip 继续谎报）。发降级事件让 renderer
        // 清选择 + toast（对称于 native 路径的解析失败降级）。
        const enginePreferredAgentId = typeof body.context?.preferredAgentId === 'string'
          ? body.context.preferredAgentId.trim() || undefined
          : undefined;
        if (enginePreferredAgentId) {
          const { buildRoutingResolvedEventData } = await import('../../host/agent/routingResolvedEvent');
          const engineLabel = AGENT_ENGINE_LABELS[selectedEngine.kind] ?? selectedEngine.kind;
          runController.emitAgentEvent({
            type: 'routing_resolved',
            data: buildRoutingResolvedEventData(null, {
              requestedAgentId: enginePreferredAgentId,
              timestamp: Date.now(),
              fallbackAgentName: engineLabel,
              fallbackReason: `External engine session (${engineLabel}) does not support agent selection; the engine runs the turn directly.`,
            }),
          });
          logger.info('[AgentRouter] Explicit agent selection ignored on external engine session', {
            preferredAgentId: enginePreferredAgentId,
            engine: selectedEngine.kind,
            sessionId,
          });
        }
        externalEngineFailureContext = {
          kind: selectedEngine.kind,
          stage: 'launch_policy',
          cwd: resolvedProject,
        };
        const launch = resolveExternalEngineLaunch(
          persistedSession,
          selectedEngine,
          resolvedProject,
          runWorkspaceScope,
        );
        externalEngineFailureContext = {
          kind: selectedEngine.kind,
          stage: 'adapter_run',
          cwd: launch.cwd,
        };
        // codex/claude 走签名 catalog 的 resolveModelId；mimo/kimi 未注册签名 catalog，
        // resolveModelId 对未注册 kind 返回 undefined 会丢掉用户所选模型，故直传 launch.model。
        let adapter: ExternalEngineAdapter;
        let resolvedEngineModel: string | undefined;
        if (selectedEngine.kind === 'codex_cli') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = await getRemoteAgentEngineModelCatalogService().resolveModelId('codex_cli', launch.model, { strict: true });
        } else if (selectedEngine.kind === 'claude_code') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = await getRemoteAgentEngineModelCatalogService().resolveModelId('claude_code', launch.model, { strict: true });
        } else if (selectedEngine.kind === 'mimo_code') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = launch.model;
        } else if (selectedEngine.kind === 'kimi_code') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = launch.model;
        } else if (selectedEngine.kind === 'codebuddy_code') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = await getRemoteAgentEngineModelCatalogService()
            .resolveModelId('codebuddy_code', launch.model, { strict: true });
        } else if (selectedEngine.kind === 'grok_cli') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = await getRemoteAgentEngineModelCatalogService()
            .resolveModelId('grok_cli', launch.model, { strict: true });
        } else if (selectedEngine.kind === 'kimi_code_acp') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          resolvedEngineModel = launch.model;
          // ACP 的副作用（写文件/跑命令）反向委托回 Neo，必须在这条路上也有审批口，
          // 否则 acpClientHostBridge 会 fail-closed 把所有写操作拒掉——放开写权限就白放了。
          // 构造方式与下方 native run 那处**必须一致**，用的是同一个 ConfigService 单例。
          const acpConfigService = getHostConfigService();
          foregroundPermissionIsland = new OrchestratorPermissionIsland({
            getSettings: () => acpConfigService.getSettings(),
            isDevModeAutoApproveEnabled: () => acpConfigService.isDevModeAutoApproveEnabled(),
            getExecutionTopology: () => 'main',
            hasApprovalUi: (request) => liveHasApprovalUi(sessionId, request, deps.hasCompanionApprovalUi),
            isDetachedRun: () => runController.detached,
            onEvent: emitIslandEvent,
          });
          registerForegroundPermissionIsland(sessionId, foregroundPermissionIsland);
        } else if (selectedEngine.kind === 'dsh_cli') {
          adapter = getExternalEngineAdapter(selectedEngine.kind);
          // 同 mimo/kimi：无签名 catalog，直传才不会把用户选的 provider/model 丢掉。
          resolvedEngineModel = launch.model;
        } else {
          // 兜底 else 曾经等于「跑 Grok」：新引擎忘了接线会被静默当成 Grok 跑掉，
          // 两边都不报错。改成显式报错，让漏接线在第一次真跑时就现形。
          throw new Error(`external engine ${selectedEngine.kind} has no adapter wired in the web route`);
        }
        const persistedExternalSessionId = persistedForkExternalSessionId;
        const forkContext = !persistedExternalSessionId
          && (selectedEngine.kind === 'codex_cli' || selectedEngine.kind === 'claude_code')
          ? await new SessionForkRuntimeContextService(getDatabase()).prepareFirstChildRun({
              childSessionId: sessionId,
              engine: selectedEngine.kind,
              firstUserPrompt: prompt,
              policy: DEFAULT_EXTERNAL_FORK_CONTEXT_POLICY,
            })
          : null;
        if (persistedExternalSessionId && !externalDurableLifecycle) {
          throw new Error(`${selectedEngine.kind} continuation requires durable lifecycle identity`);
        }
        const externalPrompt = cloudWorkspaceNote ? `${cloudWorkspaceNote}\n\n${prompt}` : prompt;
        const resumeLaunch = persistedExternalSessionId && externalDurableLifecycle
          ? selectedEngine.kind === 'codex_cli'
            ? createCodexContinuationResumeLaunch({
                lifecycle: externalDurableLifecycle,
                sessionId,
                persistedExternalSessionId,
                cwd: launch.cwd,
                model: resolvedEngineModel,
                continuationInput: externalPrompt,
                permissionProfile: launch.permissionProfile,
                logsRoot: getLogsPath(),
              })
            : selectedEngine.kind === 'claude_code'
              ? createClaudeContinuationResumeLaunch({
                  lifecycle: externalDurableLifecycle,
                  sessionId,
                  persistedExternalSessionId,
                  cwd: launch.cwd,
                  model: resolvedEngineModel,
                  continuationInput: externalPrompt,
                  permissionProfile: launch.permissionProfile,
                })
              : undefined
          : undefined;
        const result = await adapter.run({
          sessionId,
          prompt: externalPrompt,
          ...(cloudWorkspaceNote ? { displayPrompt: prompt } : {}),
          cwd: launch.cwd,
          workspaceRoot: launch.workspaceRoot,
          model: resolvedEngineModel,
          permissionProfile: launch.permissionProfile,
          clientMessageId,
          attachmentsCount: body.attachments?.length ?? 0,
          messageMetadata: toWorkbenchMetadata(body.context),
          emitEvent: (event) => runController.emitAgentEvent(event),
          durableLifecycle: externalDurableLifecycle,
          resumeLaunch,
          // ACP 专属：续接靠 session/load（每次 run 都是新起的 agent 进程），
          // 审批靠上面这一轮构造的 island；两者对 CLI 系 adapter 是多余字段，会被忽略。
          ...(selectedEngine.kind === 'kimi_code_acp'
            ? {
              ...(selectedEngine.externalSessionId?.trim()
                ? { externalSessionId: selectedEngine.externalSessionId.trim() }
                : {}),
              ...(foregroundPermissionIsland
                ? { requestPermission: foregroundPermissionIsland.requestPermission.bind(foregroundPermissionIsland) }
                : {}),
            }
            : {}),
          ...(forkContext ? {
            forkContextHandoff: forkContext.handoff,
            onForkContextDispatchStart: forkContext.onDispatchStart,
            onForkContextDispatched: forkContext.onDispatched,
          } : {}),
        });
        const authoritativeStatus = await durableRunLifecycle.markSuccess({ result });
        cloudRunTerminalState = authoritativeStatus === 'completed'
          ? 'succeeded'
          : authoritativeStatus === 'cancelled' ? 'cancelled' : 'failed';
        runController.flush();
        await runController.updateSessionStatus(
          authoritativeStatus === 'completed'
            ? 'completed'
            : authoritativeStatus === 'cancelled' ? 'interrupted' : 'error',
        );
        return;
      }

      if (!runContext || !runHandle) {
        throw new Error('Native run is missing its RunContext or RunHandle');
      }

      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_cli_agent_init');
      const agent = await createCLIAgent({
        project: resolvedProject,
        model: effectiveModel,
        provider: effectiveProvider,
        json: true,
      });

      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_agent_config');
      const config = agent.getConfig();
      if (body.historyVisibility) config.historyVisibility = body.historyVisibility;
      // disableAutoAgent 透传（对照桌面 orchestrator options.disableAutoAgent 的扇出禁用）：
      // web 路径不经 agentOrchestrator，宿主侧无自动扇出可禁，等价语义是把委派类工具收出
      // 本轮工具面（deniedToolNames → AgentLoop filterToolsByRunPolicy）——手机批准的计划
      // 由本循环顺序执行，模型无法再 spawn 代理执行计划外委派动作（ai-review 2026-09-14）。
      if (body.disableAutoAgent === true) {
        config.deniedToolNames = Array.from(new Set([
          ...(config.deniedToolNames ?? []),
          ...AUTO_DELEGATION_TOOL_NAMES,
        ]));
      }
      // recent-conversations uses the product Project identity. The cwd may move and
      // WorkspaceScope may be absent on this web-native route, so bind the persisted row.
      config.projectId = persistedSession?.projectId ?? null;

      // 会话「不用记忆」档与空间级记忆策略透传（web HTTP 路径）：真源是持久化会话行与项目行。
      // AgentLoop ctx 据此关读（bootstrap 侧同时并入 MEMORY_OFF_DENYLIST）也关写。
      const projectMemoryPolicy = resolveProjectMemoryPolicySafe(config.projectId);
      config.projectMemoryPolicy = projectMemoryPolicy;
      if (resolveEffectiveMemoryMode(persistedSession?.memoryMode, projectMemoryPolicy) === 'off') {
        config.memoryMode = 'off';
      }
      if (persistedSession?.suppressedMemoryEntryIds?.length) {
        config.suppressedMemoryEntryIds = [...persistedSession.suppressedMemoryEntryIds];
      }

      // 每轮执行意图透传（web HTTP 路径）：renderer 的 context.executionIntent 必须进 AgentLoop
      // config → RuntimeContext.executionIntent，否则设计会话的 designCanvasActive 丢失，画布工具
      // 不会提进工具表、shell 代码画图守卫也不触发（桌面 Electron 路径经 agentAppService 已透传，
      // web 这条独立 HTTP 路径此前漏接）。
      if (body.context?.executionIntent) {
        config.executionIntent = { ...body.context.executionIntent };
      }
      // ADR-072 K1C：带外委托标记 → AgentLoop config → RuntimeContext，工具引擎据此
      // 铸 orchestrator 起源、遥测记 turn_source='delegation'（connectedClient 路径无此字段）。
      if (!transport.connectedClient && transport.delegationOrigin) {
        config.delegationOrigin = { ...transport.delegationOrigin };
      }
      const commandCenterBrain = isSessionCommandCenterTurn({ prompt, hasGoal: Boolean(body.goal) });
      if (commandCenterBrain) {
        await refreshDeniedNativeConnectors(prompt);
      }
      config.toolScope = buildWorkbenchToolScope(body.context);

      // 自动模式标志透传：adaptiveRouter 简单任务路由 + vision capability fallback 的总闸门
      if (sessionAdaptive) {
        config.modelConfig.adaptive = true;
      }

      // /agent 显式选择透传（P0：此前 web 独立 HTTP 路径完全丢弃 preferredAgentId，
      // /agent 切换在生产 web 路径是 no-op——与 executionIntent 当年同款漏接）。
      // trim 规整：未规整 id 会在 requestedAgentId !== agentId 比较上产生假降级警示
      const explicitPreferredAgentId = typeof body.context?.preferredAgentId === 'string'
        ? body.context.preferredAgentId.trim() || undefined
        : undefined;
      const preferredAgentId = explicitPreferredAgentId
        ?? readPersistedExpertIdentity(getDatabase().getSession(sessionId)?.metadata)?.roleId;
      if (preferredAgentId) {
        const { resolveExplicitAgentOverride } = await import('../../host/agent/explicitAgentOverride');
        const { buildRoutingResolvedEventData } = await import('../../host/agent/routingResolvedEvent');
        const agentOverride = resolveExplicitAgentOverride(preferredAgentId);
        // 路由真相事件：命中/失败都发射 routing_resolved（此前失败只打 warn 日志，
        // renderer 零信号=静默兜底；徽标/路由证据在生产 web 路径恒空）。
        // requestedAgentId 同时进 config → AgentLoop ctx → turnQuality 徽标降级判定。
        config.requestedAgentId = preferredAgentId;
        if (agentOverride) {
          config.agentOverride = agentOverride;
          runController.emitAgentEvent({
            type: 'routing_resolved',
            data: buildRoutingResolvedEventData(
              {
                agent: { id: agentOverride.id, name: agentOverride.name },
                score: 1000,
                reason: `Explicit agent selected: ${agentOverride.id}`,
              },
              { requestedAgentId: preferredAgentId, timestamp: Date.now() },
            ),
          });
          logger.info('[AgentRouter] Explicit agent override applied', {
            agentId: agentOverride.id,
            deniedTools: agentOverride.deniedToolNames.length,
            sessionId,
          });
        } else {
          runController.emitAgentEvent({
            type: 'routing_resolved',
            data: buildRoutingResolvedEventData(null, { requestedAgentId: preferredAgentId, timestamp: Date.now() }),
          });
          logger.warn('[AgentRouter] Unknown preferredAgentId, falling back to default routing', { preferredAgentId, sessionId });
        }
      }

      // 选中/专家声明的连接器未就绪：每轮首个模型输出前发一次 connector_required（renderer 出连接卡）。
      // web 路径不应用专家声明的连接器，仅用已解析的 preferredAgentId 做事件口径。
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_connector_check');
      const connectorRequired = await resolveConnectorRequiredForTurn(
        preferredAgentId ? { agentOverrideId: preferredAgentId } : undefined,
        body.context,
      );
      if (connectorRequired.length > 0) {
        runController.emitAgentEvent({ type: 'connector_required', data: { connectors: connectorRequired } });
      }

      // /goal 自治模式：body.goal 存在则激活（schema 保证 verify/review 至少有一个）。
      // 设 config.goalContract → agentLoop 据此建 ctx.goalMode + maxIterations=maxTurns + 预加载 attempt_completion。
      if (body.goal) {
        config.goalContract = buildGoalContract({
          goal: body.goal.goal ?? prompt,
          verifyCommand: body.goal.verify,
          reviewCondition: body.goal.review,
          tokenBudget: body.goal.budget,
          maxTurns: body.goal.maxTurns,
          allowSwarm: body.goal.allowSwarm,
        });
        logger.info('[AgentRouter] Goal mode activated', { verify: body.goal.verify, review: body.goal.review, allowSwarm: body.goal.allowSwarm, sessionId });
      }

      config.searchEnabled = body.searchEnabled ?? true;
      // 桌面主链走本路由而非 appService.sendMessage 的 envelope 分支——
      // 逐轮设置必须在这里落进 options，否则 renderer 带了也会被丢（QE-01 真机抓获）。
      config.thinkingEnabled = body.thinkingEnabled ?? true;
      if (body.effortLevel !== undefined) config.effortLevel = body.effortLevel;

      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_history_load');
      const cachedHistory = await sessionStore.loadSessionHistoryForRun(sessionId);
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_turn_config');
      const roleMailPermissionBlock = await buildSaveDraftRoleMailPermissionContext(prompt, preferredAgentId, 'web-save-draft');
      const turnSignals = commandCenterBrain && config.originKind !== 'headless' && !config.delegationOrigin
        && !body.context?.memoryTainted && !body.context?.mcpAppSource
        ? await judgeChatTurn(prompt, cachedHistory) : undefined;
      if (commandCenterBrain) {
        Object.assign(config, await resolveForegroundMcpToolScope(config.toolScope));
        // 文字前台由 web TaskManager 承载，免除 CLI 专用的任务工具禁用表。
        config.taskManagerToolsEnabled = true;
        const foregroundHistory = config.originKind === 'headless' ? undefined : cachedHistory;
        config.allowedToolNames = resolveRoleChatToolFace(
          prompt,
          // 手选/专家连接器收窄必须透传（rework r1）：非空 scope 之外即使意图命中也不进白名单，
          // 否则 run policy 放行范围外连接器写、预载却按收窄不送 schema，判决互相矛盾。
          getTextForegroundToolNamesForPrompt(prompt, config.toolScope?.allowedConnectorIds, {
            attachments: body.attachments,
            model: config.modelConfig,
          }, foregroundHistory, config.executionIntent?.designCanvasActive, turnSignals),
          config.agentOverride?.tools, config.agentOverride?.id, true, undefined, foregroundHistory,
        );
        config.foregroundToolFace = true;
        // 回合级规则块（如存草稿）与工具面同一真源，都从 sessionCommandCenterBrain 取，
        // 不能只同步 getTextForegroundToolNamesForPrompt 一边（rework r1：存草稿曾只送
        // mail_draft 不送解析规则，模型即兴解析晨报草稿块）。
        config.systemPrompt = [
          config.systemPrompt,
          ...applySaveDraftRoleMailPermission(getSessionCommandCenterBrainContextForPrompt(prompt, config.originKind === 'headless' ? undefined : cachedHistory, turnSignals), roleMailPermissionBlock),
        ]
          .filter((part): part is string => Boolean(part?.trim()))
          .join('\n\n');
      }

      const runModelConfig = {
        provider: config.modelConfig.provider,
        model: config.modelConfig.model,
      };

      // Bug 4 fix: 注入 Web 模式上下文，避免 Agent 默认以 CLI 模式自居
      if (!config.systemPrompt) {
        config.systemPrompt = 'You are running in Web UI mode (browser-based interface), not CLI/terminal mode. Users interact with you through a web chat interface with rich rendering support (markdown, code blocks, images). Respond accordingly.';
      }

      // 设计画布会话冷启动引导：按轮服务端注入 systemPrompt（不进用户 content，免污染历史提示词）。
      // canvasSnapshot 只在画布非空时由 renderer 附带（withCanvasSnapshotContext），故其缺席即空画布。
      config.systemPrompt = composeDesignCanvasSystemPrompt(
        config.systemPrompt,
        config.executionIntent?.designCanvasActive,
        !body.context?.canvasSnapshot,
      );

      // Fix: CLI config maps 'anthropic' but provider is 'claude'
      // Ensure apiKey is populated from env if missing
      if (!config.modelConfig.apiKey) {
        const providerEnvMap: Record<string, string> = {
          claude: 'ANTHROPIC_API_KEY',
          openai: 'OPENAI_API_KEY',
          deepseek: 'DEEPSEEK_API_KEY',
          gemini: 'GEMINI_API_KEY',
          zhipu: 'ZHIPU_API_KEY',
          groq: 'GROQ_API_KEY',
          moonshot: 'MOONSHOT_API_KEY',
          xiaomi: 'XIAOMI_API_KEY',
        };
        const envKey = providerEnvMap[config.modelConfig.provider];
        if (envKey && process.env[envKey]) {
          config.modelConfig.apiKey = process.env[envKey];
        }
      }

      // ── 构建消息历史（多轮上下文）──
      const requestAttachments = body.attachments ?? [];
      const persistedAttachments = sanitizeAttachmentsForPersistence(requestAttachments);
      const delegationSource = config.delegationOrigin && readDelegationSource(getDatabase().getDb(), config.delegationOrigin, sessionId,
        (originSessionId) => getDatabase().getSession(originSessionId, { includeDeleted: true })?.title);
      const visiblePrompt = delegationSource ? prompt : stripInlineAttachmentBlocks(prompt);
      const draftTitle = buildSessionTitle(visiblePrompt, requestAttachments[0]?.name);
      const msgId = clientMessageId || generateMessageId();
      // ADR-040：renderer 只报它诚实知道的坐标，revision 在这里读源文件现算。
      // 升不上去（PPT / 缺 sheetName / 文件读不到）就没有 locator，退回 legacy 行为。
      const artifactLocator = body.context?.localityAnchor
        ? await upgradeLegacyAnchor(body.context.localityAnchor)
        : null;
      // Persist workbench and host provenance for conversation reloads.
      const userWorkbench = toWorkbenchMetadata(body.context)?.workbench;
      const pinnedLibraryItems = getPinnedLibrarySnapshot(sessionId);
      const userMessageMetadata: MessageMetadata | undefined = (() => {
        const workbench = userWorkbench || pinnedLibraryItems
          ? { ...(userWorkbench ?? {}), ...(pinnedLibraryItems ? { pinnedLibraryItems } : {}) }
          : undefined;
        const metadata: MessageMetadata = {
          ...(workbench ? { workbench } : {}),
          ...(delegationSource ? { delegationSource } : {}),
          ...(artifactLocator ? { artifactLocator } : {}),
        };
        return Object.keys(metadata).length > 0 ? metadata : undefined;
      })();
      const userMsg: CachedMessage & { role: 'user' } = {
        id: msgId,
        role: 'user' as const,
        content: visiblePrompt,
        timestamp: Date.now(),
        attachments: persistedAttachments,
        ...(userMessageMetadata ? { metadata: userMessageMetadata } : {}),
        ...(body.historyVisibility === 'meta' ? { isMeta: true } : {}),
      };

      // 加载历史消息 + 当前用户消息
      // The web-native route hydrates the shared session projection directly. Background
      // child prompts are persisted there as meta messages, but they must never enter the
      // foreground model transcript: doing so can split an assistant tool call from its
      // tool result and make the provider reject the next user turn as malformed history.
      const inferenceHistory = projectInferenceHistory(cachedHistory);
      if (commandCenterBrain) config.maxIterations = resolveForegroundBrainTurnBudget(
        prompt, inferenceHistory.slice().reverse().find(message => message.role === 'assistant')?.metadata?.stoppedByStepLimit === true,
        config.maxIterations, logger,
      );
      const history = inferenceHistory.map(({
        id, role, content, timestamp, toolCalls, toolResults, attachments, metadata, compaction,
      }) => ({
        id, role, timestamp, toolCalls, toolResults, metadata,
        ...(compaction ? { compaction } : {}),
        content: stripInlineAttachmentBlocks(content),
        attachments: sanitizeAttachmentsForPersistence(attachments),
      }));
      // 能力挂载透传（web 独立 HTTP 路径补接）：composer 里选的 skills/connectors/MCP
      // 此前只被 toWorkbenchMetadata 存进消息 metadata，模型完全看不到（桌面路径经
      // agentAppService → withWorkbenchTurnSystemContext 注入）。模型面消息拼
      // turnSystemContext 脚手架；持久化与展示仍用 visiblePrompt（extractUserRequest
      // 负责还原，agentLoop.run 第二参 displayPrompt 即桌面双轨语义的对应物）。
      const capabilityContextLines = [
        ...buildWorkbenchCapabilityContextLines(body.context),
        ...buildLivePreviewSelectionContext(body.context?.livePreviewSelection),
      ];
      if (cloudWorkspaceNote) capabilityContextLines.push(cloudWorkspaceNote);
      // 候选能力（N-CAP1 / F12「人与 agent 共用同一张表」）：每会话首轮注入一次。
      // 必须在这里补一遍——桌面 renderer 走的就是本路由，
      // agentOrchestrator 的 applyTurnSystemContext 在真机上根本不执行。
      const candidateNotice = buildCapabilityCandidateNotice(sessionId);
      if (candidateNotice) capabilityContextLines.push(candidateNotice);
      const desktopStopNotice = buildDesktopStopNotice(sessionId, { messageId: msgId });
      if (desktopStopNotice) capabilityContextLines.push(desktopStopNotice);
      // 回合级规则块（存草稿解析规则，FU1 rework r2）：必须并进模型面 turn 脚手架——
      // 基块由 config.systemPrompt 保留，回合规则与桌面 envelope 路
      // （withSessionCommandCenterBrain → turnSystemContext）同源同形。
      capabilityContextLines.push(
        ...applySaveDraftRoleMailPermission(getSessionCommandCenterTurnRulesForPrompt(prompt, config.originKind === 'headless' ? undefined : cachedHistory, turnSignals), roleMailPermissionBlock),
      );
      const missingAttachmentContext = withMissingAttachmentTurnSystemContext(
        { turnSystemContext: capabilityContextLines },
        {
          sessionId,
          userText: visiblePrompt,
          attachments: requestAttachments,
          session: { messages: history },
          workingDirectory: resolvedProject,
        },
      )?.turnSystemContext ?? capabilityContextLines;
      // FB-523：桌面主链不经 appService.sendMessage，/init-memory 等内置命令在此展开（仅模型面）
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_slash_expand');
      const slashExpandedPrompt = delegationSource ? addDelegationModelNote(visiblePrompt, delegationSource) : await expandSlashPromptForModel(visiblePrompt, resolvedProject);
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_loop_setup');
      const modelFacePrompt = missingAttachmentContext.length > 0
        ? wrapWithTurnSystemContext(missingAttachmentContext, slashExpandedPrompt)
        : slashExpandedPrompt;
      deps.publishCompanionEvent?.(sessionId, 'message', { event: userMsg, runId: runContext.runId });
      const messages = [
        ...history,
        delegationSource || modelFacePrompt === visiblePrompt ? userMsg : { ...userMsg, content: modelFacePrompt },
      ] as import('../../shared/contract').Message[];
      const isNewSession = history.length === 0;

      // ── Tool Executor 选择 ──
      // webServer 本身是 Node.js 进程，默认用当前 run 独占的 executor 执行本地工具。
      // 仅当 BRIDGE_MODE=true（远程部署）时才走 Bridge 代理路径。
      const useBridge = process.env.BRIDGE_MODE === 'true';
      const bridgeDispatch = useBridge
        ? createBridgeToolDispatch({
          runContext,
          pendingLocalToolCalls,
          emitSSE: (event, data) => runController.emitSSE(event, data),
          logger,
          traceContext: runHandle.traceContext,
        })
        : undefined;
      const configService = getHostConfigService();
      foregroundPermissionIsland = new OrchestratorPermissionIsland({
        // Must stay identical to TaskManager → AgentOrchestrator wiring.
        getSettings: () => configService.getSettings(),
        isDevModeAutoApproveEnabled: () => configService.isDevModeAutoApproveEnabled(),
        getExecutionTopology: () => 'main',
        hasApprovalUi: (request) => liveHasApprovalUi(sessionId, request, deps.hasCompanionApprovalUi),
        isDetachedRun: () => runController.detached,
        onEvent: emitIslandEvent,
      });
      registerForegroundPermissionIsland(sessionId, foregroundPermissionIsland);
      const scripted = getScriptedRunPermissionHandler();
      const runToolExecutor = createRunToolExecutor(
        runContext,
        bridgeDispatch,
        scripted ?? foregroundPermissionIsland.requestPermission.bind(foregroundPermissionIsland),
        scripted !== undefined,
      );

      const runEventCollector = new AgentRunEventCollector({
        sessionId,
        emitToolWarning: (data) => runController.emitSSE('tool_warning', data),
      });

      takeoverErrors = new BrowserTakeoverErrors(() => messages.slice(history.length));
      const agentLoop = createAgentLoop(config, (event) => {
        if (event.type === 'error' && getBackgroundTaskManager().isTaskRunning(sessionId) && takeoverErrors?.hold(event)) return;
        // Loop failures can be recoverable (context overflow). Forward the error,
        // but only the stored verdict may publish failed progress before completion.
        if (event.type === 'agent_complete' || (event.type === 'task_progress' && event.data.phase === 'failed')) return;
        const emitted = runController.emitAgentEvent(event);
        runEventCollector.observe(event, emitted);
        if (runEventCollector.runCancelled) backgroundRunCancelled = true;
        if (event.type === 'tool_call_end') recordUnfinishedRmSettlementTargets(sessionId, runContext.runId, messages, event.data, runContext.cwd);
        // 终态（完成/取消/失败）只由本路由收尾处发一次：引擎失败时 runFinalizer 先发 error 再抛出，
        // 这里再转一遍手机就收到两条 error ⇒ 两条「任务失败」推送（FB-193，爸 build 51 真机）。
        if (event.type !== 'agent_cancelled' && event.type !== 'error') {
          deps.publishCompanionEvent?.(sessionId, event.type, { event: event.data, runId: runContext.runId });
        }
      }, messages, sessionId, undefined, runToolExecutor, runContext, runHandle.traceContext);

      // Startup controls can reach the loop as soon as it exists. Stop may write and
      // publish a marker, so its delivery waits for the local opening user message.
      const openingUserMessage = new Promise<boolean>((resolve) => { finishOpeningUserMessage = resolve; });
      let cancellationDelivery: Promise<void> | undefined;
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_run_attach');
      const attachment = runHandle.attach({
        cancel: (reason) => {
          cancellationDelivery = openingUserMessage.then(async (ready) => {
            if (!ready) return;
            const cancellation = agentLoop.cancel(reason);
            foregroundPermissionIsland?.drainPendingPermissions();
            await cancellation;
          });
          return cancellationDelivery;
        },
        pause: () => agentLoop.pause(),
        resume: () => agentLoop.resume(),
        steer: (...args) => agentLoop.steer(...args),
      });
      // Await after openingUserMessage is released. Observe an early rejection immediately.
      void attachment.catch(() => {});

      // 新会话时立即通知前端刷新列表（不等 agentLoop 完成）。
      // 只覆盖占位标题：手机/用户起过名的会话不能被首条 prompt 改写。
      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_session_title');
      let titleAlreadyBroadcast = false;
      if (isNewSession && body.historyVisibility !== 'meta') {
        const current = await (await deps.tryGetSessionManager())?.getSession?.(sessionId, 1);
        if (isPlaceholderSessionTitle(current?.title)) {
          broadcastSSE('session:updated', { sessionId, updates: { title: draftTitle } });
          titleAlreadyBroadcast = true;
          broadcastSSE('session:list-updated', undefined);
        }
      }

      // === pre-persist user message before agentLoop.run ===
      // 把 user msg 在 run 之前落库,避免 cancel/abort/异常时 user prompt 丢失。
      // assistant/tool 消息由 messageProcessor 在 run 中自己落库,这里只补 user。
      let userMsgPrePersistedDb = false;
      let userMsgPrePersistedSupabase = false;

      // 用户本人回来说话就撤掉本会话的定时唤醒——与 AgentOrchestrator.executeMessage 同一个 helper。
      // 桌面 / web 主链不经 orchestrator，这里不接，卡片和回复说的「再发消息会取消」就落空（PR#4425 I1）。
      // 隐藏轮（meta）和别的会话委派进来的话不是用户本人回来；在 run 之前撤，本轮新设的唤醒不受影响。
      resetShortTierWait(sessionId);
      await cancelTimeWakesOnUserReturn(sessionId, {
        historyVisibility: body.historyVisibility,
        inputSource: config.delegationOrigin ? 'automation' : 'user',
      });

      if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_user_message_persist');
      userMsgPrePersistedDb = await sessionStore.prePersistUserMessage({
        sessionId,
        title: draftTitle,
        titleAlreadyBroadcast,
        // preflight 时行还不存在的会话（服务端生成 sessionId 等），行在本轮 pre-persist
        // 才建：目录必须随建行落库——回写守卫要求 persistedSession 非空，跳过它的话
        // 第二轮起会话掉回扁平默认目录，同会话产物分裂（rework r1）
        workingDirectory: resolvedProject,
        modelConfig: { provider: runModelConfig.provider as ModelProvider, model: runModelConfig.model },
        message: {
          id: msgId,
          role: 'user',
          content: visiblePrompt,
          timestamp: userMsg.timestamp,
          attachments: userMsg.attachments,
          // 与 commitTurn 的 user 侧对称：chip 行 metadata（workbench/locator）随 pre-persist 落库
          metadata: userMsg.metadata,
          // 同一对称：meta 轮（手机批准计划等后台 prompt）必须落 is_meta——pre-persist
          // 成功后 commitTurn 会跳过 user 侧重写，这里不带 isMeta 标记就永久丢失，
          // 计划内部 prompt 混进可见历史并被下一轮当真实用户输入（ai-review 2026-09-14）。
          ...(userMsg.isMeta ? { isMeta: true } : {}),
        },
      });

      // 新会话的 kickoff running 补写：行刚由 pre-persist 建好，此刻写才落得进去。
      // pre-persist 失败（行仍缺）就不补写——再写还是必失败，只会多一条 WARN；
      // 老会话的 running 已在 opening 原地写过，这里只补行刚建的那批。
      if (sessionRowMissingAtPreflight && userMsgPrePersistedDb) {
        await runController.updateSessionStatus('running');
      }

      // 宿主自起轮推给全部连接，直连轮仅镜像给排除发起页外的其他 `/api/events` 标签页（同 id 幂等）。
      runController.emitUserMessage({ ...userMsg, sessionId });
      finishOpeningUserMessage?.(true);
      await attachment;

      try {
        const sb = await getSupabaseForSession();
        if (sb) {
          if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_cloud_session_row_sync');
          await syncSupabaseSessionRow(sb, {
            sessionId,
            isNewSession,
            title: draftTitle,
            provider: runModelConfig.provider,
            model: runModelConfig.model,
          });
          if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_cloud_user_message_insert');
          await sb.supabase.from('messages').insert({
            id: msgId,
            session_id: sessionId,
            user_id: sb.userId,
            role: 'user',
            content: visiblePrompt,
            timestamp: userMsg.timestamp,
            updated_at: Date.now(),
            source_device_id: 'web',
          });
          if (firstRunNoFolderSession) noteFirstModelRequestPhase('web_cloud_user_message_done');
          userMsgPrePersistedSupabase = true;
        }
      } catch (err) {
        logger.warn('Pre-persist user message to Supabase failed (continuing run):', (err as Error).message);
      }

      // 失败收口的 commit 装配点：此后任何一步抛错（含 agentLoop.run），catch 里都能
      // 用这组块内 const 补落失败终态。
      commitThrownTurn = async (fallbackMessage) => {
        // 守卫放闭包内：catch 里只能引用外层名字（runEventCollector 等都是 try 块内 const，
        // 在 catch 侧求值是编译错/ReferenceError）。取消轮不落（用户主动停，不算失败）。
        if (runEventCollector.runCancelled || turnCommitted) return;
        const terminalFailure = fallbackMessage === null ? null : buildTurnTerminalFailure({
          errorData: runController.lastTerminalErrorData,
          fallbackMessage,
          modelId: runModelConfig.model,
          runCancelled: runEventCollector.runCancelled,
        });
        await sessionStore.commitTurn({
          sessionId,
          title: draftTitle,
          modelConfig: runModelConfig,
          historyLength: history.length,
          userMessagePrePersistedDb: userMsgPrePersistedDb,
          userMessage: userMsg,
          turn: runEventCollector,
          terminalFailure,
        });
        turnCommitted = true;
      };

      if (runHandle.cancellationRequested) {
        await cancellationDelivery;
        const cancelledEvent: import('../../shared/contract').AgentEvent = {
          type: 'agent_cancelled',
          data: null,
        };
        runEventCollector.observe(cancelledEvent, runController.emitAgentEvent(cancelledEvent));
      } else {
        // K2（N-PERM-NL-RULES-K2）：桌面聊天不经 AgentOrchestrator，本轮的角色与发起话在这里
        // 盖章（只盖章不冻结，权限视图不变）——带角色范围的一句话规则才认得出这是谁的 run，
        // 「我说了才做」才有用户原话可比。发起话取 visiblePrompt（用户打的字），不是拼了
        // 能力上下文/斜杠命令展开的 modelFacePrompt。下面 finally 里 endRunPolicy 配对清除。
        beginRunUserRuleContext(runContext.runId, sessionId, {
          roleId: config.agentOverride?.id,
          // 外来文本不是用户授权：委派身份只认服务端注入 config 的带外标记。
          initiatingText: body.context?.memoryTainted === true || config.delegationOrigin
            ? undefined
            : resolveRunInitiatingText(visiblePrompt, { historyVisibility: body.historyVisibility }),
        });
        await agentLoop.run(modelFacePrompt, visiblePrompt);
      }

      // Some loops emit their failure and return instead of rethrowing.
      const heldHandoff = takeoverErrors.hasPending ? await readErrorHandoff() : undefined;
      for (const event of takeoverErrors.settle(Boolean(heldHandoff))) {
        runEventCollector.observe(event, runController.emitAgentEvent(event));
      }

      // 终态失败记录（N-CHAT-EMPTY-FINAL-NO-EXIT）：run 没抛但以失败收场
      // （空最终回复被 runFinalizer 转失败等）时，把 agentError 交给 commitTurn
      // 落库，刷新后失败卡与重试入口不丢。
      const turnTerminalFailure = buildTurnTerminalFailure({
        errorData: runController.lastTerminalErrorData,
        fallbackMessage: null,
        modelId: runModelConfig.model,
        runCancelled: runEventCollector.runCancelled,
      });
      const { assistantMsgId } = await sessionStore.commitTurn({
        sessionId,
        title: draftTitle,
        modelConfig: runModelConfig,
        historyLength: history.length,
        userMessagePrePersistedDb: userMsgPrePersistedDb,
        userMessage: userMsg,
        turn: runEventCollector,
        terminalFailure: turnTerminalFailure,
      });
      turnCommitted = true;

      // 本地这一轮已提交（commitTurn）即结束执行：先落终态、发 agent_complete，再做云端同步。
      // 原来排在云同步之后——未登录时每次访问云端都要先失败一轮恢复登录，回复早已显示，
      // 手机上的执行条却要多挂 3 秒左右（爸 2026-09-16 真机「回复都出了，正在处理没及时消失」）。
      // 云同步自带 try/catch，失败不改变这一轮的结果。
      const terminalConclusion = heldHandoff || runEventCollector.runCancelled || runController.hadTerminalError
        ? { status: 'completed' as const }
        : await resolveStoredRunTerminalConclusion(sessionId, runContext.runId);
      const finalStatus: SessionStatus = runEventCollector.runCancelled
        ? 'interrupted'
        : runController.hadTerminalError && (turnTerminalFailure !== null || !getAgentErrorMessage(runController.lastTerminalErrorData))
          ? 'error'
          : terminalConclusion.status === 'error'
            ? 'error'
            : 'completed';
      cloudRunTerminalState = finalStatus === 'completed'
        ? 'succeeded'
        : finalStatus === 'interrupted' ? 'cancelled' : 'failed';
      await runController.updateSessionStatus(finalStatus);

      // 转后台会话在 web 直连轮的终态收线（桌面 orchestrator 轮在 TaskManager 的
      // task_complete / agent 终态分支）：每个终态都要收——只认 completed 时，max-step
      // 撞顶（error 事件带 MAX_ITERATIONS code）/失败/取消轮会把面板和侧栏 spinner
      // 挂在 running 永不收线（2026-10-11 验收实测 12/22 分钟不落，reload 后依旧）。
      const backgroundManager = getBackgroundTaskManager();
      const isBackground = backgroundManager.isTaskRunning(sessionId);
      // 判决翻成失败的轮同样要核对已批准的删除目标：还在磁盘上的路径随失败行一起落
      // （与 closeBackgroundRunAtTerminal 的桌面口径一致），只有取消/运行时终态 error 不核对。
      // take(check=false) 也会清掉记录：出错轮先拍下快照，防止未核对的已批删除被接管覆盖。
      const checkApprovedRm = isBackground && (finalStatus === 'completed' || terminalConclusion.status === 'error');
      const approvedRmOnError = (runController.hadTerminalError || !checkApprovedRm)
        && hasApprovedRmSettlementTargets(sessionId, runContext.runId);
      const leftovers = takeApprovedRmLeftovers(sessionId, runContext.runId, 'web', checkApprovedRm);
      const errorData = runController.lastTerminalErrorData;
      const settlementInput = runController.backgroundSettlementInput({
        status: finalStatus,
        ...leftovers,
        errorMessage: typeof errorData?.message === 'string'
          ? errorData.message
          : terminalConclusion.status === 'error'
            ? formatRunTerminalConclusionFailure(terminalConclusion)
            : undefined,
        errorCode: typeof errorData?.code === 'string' ? errorData.code : terminalConclusion.code,
      });
      const browserTakeoverServiceKey = isBackground && !runEventCollector.runCancelled && !approvedRmOnError
        && settlementInput.errorCode !== RUN_ERROR_CODE_MAX_ITERATIONS && !settlementInput.leftoverPaths?.length
        ? heldHandoff ?? await readStoredBrowserTakeoverTaskHandoff(sessionId)
        : undefined;
      const closeResult = await closeBackgroundRunAtTerminal(
        sessionId,
        finalStatus === 'interrupted' ? 'agent_cancelled' : 'agent_complete',
        new Map(),
        runContext.runId,
        { settlementInput: browserTakeoverServiceKey ? { status: 'completed', browserTakeoverServiceKey } : settlementInput },
      );
      if (!closeResult.inBackground
        && !closeResult.hasUnfinishedDelegates
        && finalStatus === 'completed'
        && closeResult.settlementInput.status === 'completed'
        && !closeResult.settlementInput.browserTakeoverServiceKey) {
        if (isWebServiceMode()) {
          logger.info('Foreground completion notice skipped', { sessionId, reason: 'web-service-mode' });
        } else {
          await notifyForegroundTaskComplete(sessionId, { duration: Date.now() - runContext.createdAt })
            .catch((error: unknown) => logger.warn('Foreground completion notice failed', { sessionId, error }));
        }
      }

      await durableRunLifecycle.markSuccess({ finalStatus });

      // session:updated 和 session:list-updated 已按运行状态广播

      if (!isBackground && terminalConclusion.status === 'error') {
        runController.emitAgentEvent(failedTaskProgress(terminalConclusion, runEventCollector.lastTaskTurnId ?? runEventCollector.lastTurnId ?? runContext.runId));
      }
      // 发送 agent_complete（useAgent 依赖此事件清除处理状态）
      runController.emitAgentEvent({ type: 'agent_complete', data: null });
      deps.publishCompanionEvent?.(sessionId,
        finalStatus === 'interrupted' ? 'agent_cancelled' : finalStatus === 'error' ? 'error' : 'agent_complete',
        { event: finalStatus === 'error' ? { code: 'RUN_FAILED', ...(runController.lastTerminalFailure ? { failure: runController.lastTerminalFailure } : {}) } : null, runId: runContext.runId });

      // ── 持久化到 Supabase（Web 模式云端同步）──
      try {
        const sb = await getSupabaseForSession();
        if (sb) {
          await syncSupabaseSessionRow(sb, {
            sessionId,
            isNewSession,
            title: draftTitle,
            provider: runModelConfig.provider,
            model: runModelConfig.model,
          });
          // Insert user message (skip if pre-persisted)
          if (!userMsgPrePersistedSupabase) {
            await sb.supabase.from('messages').insert({
              id: msgId,
              session_id: sessionId,
              user_id: sb.userId,
              role: 'user',
              content: visiblePrompt,
              timestamp: userMsg.timestamp,
              updated_at: Date.now(),
              source_device_id: 'web',
            });
          }
          // Insert assistant message
          if (!runEventCollector.runCancelled && runEventCollector.hasAssistantOutput()) {
            await sb.supabase.from('messages').insert({
              id: assistantMsgId,
              session_id: sessionId,
              user_id: sb.userId,
              role: 'assistant',
              content: runEventCollector.assistantText,
              tool_calls: runEventCollector.assistantToolCalls.length > 0 ? JSON.stringify(runEventCollector.assistantToolCalls) : null,
              thinking: runEventCollector.assistantThinking || null,
              timestamp: Date.now(),
              updated_at: Date.now(),
              source_device_id: 'web',
            });
          }
          // 首轮标题只在 syncSupabaseSessionRow 以 insert-if-absent 写入；这里不再用截断档覆盖已回写的智能标题。
        }
      } catch (sbErr) {
        logger.warn('Failed to persist messages to Supabase:', (sbErr as Error).message);
      }
    } catch (error) {
      finishOpeningUserMessage?.(false);
      const message = error instanceof Error ? error.message : 'Unknown error';
      if (externalEngineFailureContext) {
        recordExternalEngineFailure({
          sessionId,
          message,
          context: externalEngineFailureContext,
        }, logger);
      }
      // try 路径没走到终态收线就抛出（引擎在 finalize 后把模型错误再抛出来）：后台条目同样要收线。
      // 浏览器已交给用户时按接管收线，否则仍按失败收线。撞顶 / 取消 / 已批删除不改口。
      const thrownTakeoverKey = await readErrorHandoff();
      for (const event of takeoverErrors?.settle(Boolean(thrownTakeoverKey)) ?? []) runController.emitAgentEvent(event);
      if (thrownTakeoverKey) {
        try {
          await commitThrownTurn?.(null);
        } catch (commitError) {
          logger.warn('[AgentRouter] Failed to commit handoff turn:', (commitError as Error).message);
        }
        cloudRunTerminalState = 'succeeded';
        await runController.updateSessionStatus('completed');
        await settleOrHoldBackgroundRun(getBackgroundTaskManager(), sessionId, runContext?.runId,
          { status: 'completed', browserTakeoverServiceKey: thrownTakeoverKey });
        await durableRunLifecycle.markSuccess({ finalStatus: 'completed' });
        runController.emitAgentEvent({ type: 'agent_complete', data: null });
        deps.publishCompanionEvent?.(sessionId, 'agent_complete', { event: null, runId: runContext?.runId });
        return;
      }
      cloudRunTerminalState = 'failed';
      await runController.updateSessionStatus('error');
      await durableRunLifecycle.markFailure({ disconnected: false, message });
      await settleOrHoldBackgroundRun(getBackgroundTaskManager(), sessionId, runContext?.runId,
        { status: 'error', errorMessage: message });
      // 引擎发过终态 error 时它的 failure 优先：那条带着这一轮真正跑的模型（provider/model），
      // 抛出的原始错误上通常没有——这里是手机唯一收到的那条 error，丢了「换走失败模型收起卡片」就失效。
      const failure = getProjectSourceTrustFailureMarker(error) ?? runController.lastTerminalFailure ?? getModelAuthFailureMarker(error) ?? getModelUsageLimitFailureMarker(error);
      deps.publishCompanionEvent?.(sessionId, 'error', { event: { code: 'RUN_FAILED', ...(failure ? { failure } : {}) }, runId: runContext?.runId });
      // 引擎已发过终态 error（runFinalizer 先发再抛）就不补发：同轮第二条 error 只会让
      // renderer 再渲染一张同款红卡。引擎那条自带 failure，落库分类走 lastTerminalErrorData。
      if (!runController.hadTerminalError) {
        runController.emitAgentEvent({
          type: 'error',
          data: {
            message,
            ...(failure ? { failure } : {}),
          },
        });
      }
      // 终态失败落库（N-CHAT-EMPTY-FINAL-NO-EXIT）：引擎失败在 finalize 后会再抛，
      // try 里的 commitTurn 被跳过——不在这里补 commit，失败就只活在内存事件里，
      // 刷新后「无回复也无失败提示」。放在 publish/emit 之后：失败通知先走，
      // 落库（真 DB，可能慢）不许拖住手机错误推送（FB-193 只保一条，没保时延）。
      // 取消轮不落（用户主动停，不算失败）。
      if (commitThrownTurn) {
        try {
          await commitThrownTurn(message);
        } catch (commitError) {
          logger.warn('[AgentRouter] Failed to commit failed turn:', (commitError as Error).message);
        }
      }
      if (!transport.connectedClient) {
        throw error;
      }
    } finally {
      if (runContext) endRunPolicy(runContext.runId);
      if (runContext) takeApprovedRmLeftovers(sessionId, runContext.runId, 'web', false);
      // N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO：run 收线只清本 run 自己的（无 runId/agentId
      // 身份）挂起审批；后台任务/子代理 lane 的审批消费方还活着，机器拒绝会让「批准后后台任务
      // 继续」变成不可能，卡也会跟着变成点了就 unknown_request 的死卡。还留着后台审批的岛
      // 继续注册，直到它的最后一条后台审批结算或用户显式 Stop/改向才收口。
      foregroundPermissionIsland?.drainPendingPermissions('deny', { skipBackgroundLanes: true });
      if (foregroundPermissionIsland && !foregroundPermissionIsland.hasPendingRequests()) {
        unregisterForegroundPermissionIsland(sessionId, foregroundPermissionIsland);
      }
      runController.markSettled();
      if (transport.connectedClient) {
        res.off('close', runController.cancelForDisconnect);
      }
      await releaseThenTriggerWebQueuedInputDrain({
        release: () => durableRunLifecycle.release(),
        sessionId,
        triggerDrain: queuedInputDrain.handleReleasedSession,
      });
      if (transport.cloudRunId) cloudRunRuntime.settle(transport.cloudRunId, cloudRunTerminalState ?? 'failed');
      runController.destroy();
      // Telemetry: 结束会话追踪（写入聚合指标到 telemetry_sessions）
      try {
        const { getTelemetryCollector } = await import('../../host/telemetry');
        const collector = getTelemetryCollector();
        collector.endSession(sessionId);
      } catch { /* telemetry cleanup failure is non-fatal */ }
      runController.endResponseIfOpen();
      releaseSseSlot(); // 并发槽位释放兜底（与 res 'close' 双保险，release 幂等）
    }
  }

  deps.registerCompanionRun?.((body) => new Promise((resolve, reject) => {
    let activated = false;
    // 伴随 App 的所有运行（发消息、确认计划后续跑）都从这里进：统一标来源端
    void runAgentTurn({ ...body, context: { ...body.context, clientSurface: 'mobile' } }, createOfflineAgentRunResponseSink(), {
      connectedClient: false,
      onDurableActivated: ({ runId }) => {
        activated = true;
        if (body.sessionId) deps.publishCompanionEvent?.(body.sessionId, 'run_started', { event: {}, runId });
        resolve({ runId });
      },
      // 幂等重放命中（手机重发同一 commandId）：回执按 accepted 结算到既有 run，
      // 不再发 run_started——重放不产生新事件，否则手机端多一条「任务开始」。
      onReplayedRun: ({ runId }) => {
        activated = true;
        resolve({ runId: runId ?? '' });
      },
    }).then(() => {
      if (!activated) reject(new Error('COMPANION_RUN_NOT_STARTED'));
    }, error => {
      if (!activated) reject(error);
      logger.error('[AgentRouter] Companion run failed', error);
    });
  }));

  router.post('/run', async (req: Request, res: Response) => {
    const environmentProtocol = checkEnvironmentProtocol(req.body);
    if (!environmentProtocol.supported) {
      res.status(400).json({ success: false, error: { code: environmentProtocol.errorCode } });
      return;
    }
    const parsedBody = AgentRunBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json(isPromptRequiredFailure(parsedBody.error, req.body)
        ? { error: 'Missing prompt', code: PROMPT_REQUIRED }
        : { error: 'Invalid request', code: REQUEST_INVALID });
      return;
    }
    // N2：/run 的 context 是 passthrough，客户端可伪造 delegationOrigin——一律剥掉。
    const body = parsedBody.data.context
      ? { ...parsedBody.data, context: stripDelegationOriginContext(parsedBody.data.context) }
      : parsedBody.data;
    if (!body.goal && !body.environmentSelection && !parsedBody.data.context?.delegationOrigin
      && body.inputSource !== 'automation' && body.historyVisibility !== 'meta' && await answerOverflow({
      sessionId: body.sessionId, content: body.prompt, attachments: body.attachments, context: body.context,
    })) {
      res.json({ success: true, answeredOverflow: true });
      return;
    }
    const originClientInstanceId = req.header(CLIENT_INSTANCE_ID_HEADER)?.trim() || undefined;
    if (body.environmentSelection) {
      await handleCloudRunAdmission({
        body,
        res,
        runtime: cloudRunRuntime,
        logger,
        runInline: (cloudBody, cloudRunId) => runAgentTurn(cloudBody, res, {
          connectedClient: true,
          requestToken: extractRequestToken(req),
          originClientInstanceId,
          cloudRunId,
        }),
      });
      return;
    }
    await runAgentTurn(body, res, {
      connectedClient: true,
      requestToken: extractRequestToken(req),
      originClientInstanceId,
    });
  });

  registerCloudRunRoutes(router, {
    runtime: cloudRunRuntime,
    runRegistry,
    getReadService: deps.getDurableRunReadService,
  });

  registerAgentCancelRoute(router, runRegistry, deps.getDurableRunReadService, (recovered) => {
    // 桌面经本次 HTTP 响应收尾；手机没有 ack 可吃，补发 agent_cancelled 让事件流
    // 把「正在处理」清掉（payload 形状与正常终局 agent.ts 的发布保持一致）。
    deps.publishCompanionEvent?.(recovered.sessionId, 'agent_cancelled', { event: null, runId: recovered.runId });
  });

  registerAgentContinueRoute(router, runRegistry, undefined, undefined, envResumeProbeFactory, queuedInputDrain.handleReleasedSession);

  registerAgentLifecycleControlRoutes(router, runRegistry, deps.getDurableRunReadService?.());

  router.post('/interrupt', async (req: Request, res: Response) => {
    const rawBody: unknown = req.body;
    const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? rawBody as Record<string, unknown>
      : {};
    const content = stripInlineAttachmentBlocks(typeof body.content === 'string'
      ? body.content
      : typeof body.prompt === 'string'
        ? body.prompt
        : '');
    const runId = typeof body.runId === 'string' ? body.runId : undefined;
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
    const clientMessageId = typeof body.clientMessageId === 'string' ? body.clientMessageId : undefined;
    const expectedTurnId = typeof body.expectedTurnId === 'string' ? body.expectedTurnId : undefined;
    const attachments = Array.isArray(body.attachments)
      ? body.attachments as MessageAttachment[]
      : undefined;
    const context = body.context && typeof body.context === 'object'
      ? body.context as ConversationEnvelopeContext
      : undefined;

    if (!content.trim()) {
      res.status(400).json({ success: false, error: { code: 'INVALID_PAYLOAD', message: 'Missing interrupt content' } });
      return;
    }

    const activeLoop = runRegistry.resolve({ runId, sessionId });
    const targetSessionId = activeLoop?.context.sessionId;
    const targetRunId = activeLoop?.context.runId;
    const isSupplement = context?.runtimeInput?.mode === 'supplement';

    if (sessionId && body.inputSource !== 'automation' && body.historyVisibility !== 'meta'
      && (!runId || runId === targetRunId) && (!targetSessionId || sessionId === targetSessionId)
      && content === (body.content ?? body.prompt) && await answerOverflow({ sessionId, content, attachments, context, expectedTurnId })) {
      res.json({ success: true, data: { outcome: 'steered' } });
      return;
    }
    if (!activeLoop && sessionId) {
      const envelope: ConversationEnvelope = {
        content,
        sessionId,
        clientMessageId,
        expectedTurnId,
        attachments,
        context,
      };
      // 等新一轮真登记起跑再回执：先答 steered 再只写日志，起跑失败（会话被旧 run 占着等）时
      // 界面永远停在「正在发送消息…」（N-FIX-SEND-HANGS-WHEN-PARKED-RUN-SUPERSEDE-FAILS）。
      const started = await new Promise<{ ok: true } | { ok: false; status: number; code: string }>((resolve) => {
        const timer = setTimeout(
          () => resolve({ ok: false, status: 504, code: 'RUN_START_TIMEOUT' }),
          INTERACTION_TIMEOUTS.FOREGROUND_TURN_START,
        );
        const settle = (outcome: { ok: true } | { ok: false; status: number; code: string }) => {
          clearTimeout(timer);
          resolve(outcome);
        };
        runAgentTurn(
          buildQueuedAgentRunBody(envelope),
          createOfflineAgentRunResponseSink(),
          { connectedClient: false, ...(isSupplement ? {} : { fromSteer: true }), onDurableActivated: () => settle({ ok: true }) },
        ).then(
          // 轮次结束都没走到起跑 = 预检就被拒了（离线 sink 吞掉了 4xx 回执）。
          () => settle({ ok: false, status: 500, code: 'RUN_NOT_STARTED' }),
          (error: unknown) => {
            logger.error(`[AgentRouter] Failed to start foreground continuation for ${sessionId}:`, error);
            settle(error instanceof RunSessionConflictError
              ? { ok: false, status: 409, code: error.code }
              : { ok: false, status: 500, code: 'RUN_START_FAILED' });
          },
        );
      });
      if (started.ok) {
        res.json({ success: true, data: { outcome: 'steered' } });
      } else {
        // 不带 message：界面按 status/code 出人话，内部报错只进日志。
        res.status(started.status).json({ success: false, error: { code: started.code } });
      }
      return;
    }

    if (!targetSessionId || !targetRunId || !activeLoop?.isAttached || activeLoop.cancellationRequested) {
      res.status(409).json({
        success: false,
        error: {
          code: 'NO_ACTIVE_RUN',
          message: 'Agent not initialized for session',
        },
      });
      return;
    }

    broadcastSSE('agent:event', {
      type: 'interrupt_start',
      data: { message: '正在调整方向...', newUserMessage: content, runId: targetRunId },
      sessionId: targetSessionId,
    });

    try {
      beginSteerSupersede(targetSessionId, clientMessageId);
      supersedeForegroundInteractiveApprovals(targetSessionId, isSupplement ? { keepBackgroundHelpers: true } : undefined);
      if (!isSupplement) {
        getTaskManager().supersedeBackgroundApprovalsForSteer(targetSessionId);
      }
      logger.info('[AgentRouter] /interrupt checked foreground approvals before steer', { runId: targetRunId });
      const outcome = await steerOrQueue(activeLoop, {
        sessionId: targetSessionId,
        ...withLivePreviewSelection(content, context),
        clientMessageId,
        attachments,
        metadata: (() => {
          const base = toWorkbenchMetadata(context);
          const pinnedLibraryItems = getPinnedLibrarySnapshot(targetSessionId);
          if (!pinnedLibraryItems) return base;
          return { ...base, workbench: { ...(base?.workbench ?? {}), pinnedLibraryItems } };
        })(),
        context,
        expectedTurnId,
      });
      broadcastSSE('agent:event', {
        type: 'interrupt_complete',
        data: { message: '已调整方向', newUserMessage: content, runId: targetRunId },
        sessionId: targetSessionId,
      });
      res.json({ success: true, data: outcome });
    } catch (error) {
      logger.error(`[AgentRouter] Failed to interrupt active run for ${targetSessionId}:`, error);
      res.status(500).json({
        success: false,
        error: {
          code: 'INTERRUPT_FAILED',
          message: formatError(error),
        },
      });
    }
  });

  // ── Tool Result (Local Bridge 前端回传工具执行结果) ────────────────
  router.post('/tool-result', (req: Request, res: Response) => {
    const parsedBody = AgentToolResultBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Missing toolCallId' });
      return;
    }
    const { toolCallId, success, output, error, metadata } = parsedBody.data;
    const pending = pendingLocalToolCalls.get(toolCallId);
    if (!pending) {
      res.status(404).json({ error: `No pending tool call: ${toolCallId}` });
      return;
    }
    clearTimeout(pending.timer);
    pendingLocalToolCalls.delete(toolCallId);
    pending.resolve({
      success: !!success,
      output: output ?? undefined,
      error: error ?? undefined,
      metadata: metadata ?? undefined,
    });
    res.json({ message: 'Tool result received', toolCallId });
  });

  return router;
}
