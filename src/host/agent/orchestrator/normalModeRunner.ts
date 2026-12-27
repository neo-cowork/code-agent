// ============================================================================
// normalModeRunner - normal 模式执行与收尾（自 agentOrchestrator.ts 拆出）
// ============================================================================

import type { AgentEvent, Message, ModelConfig } from '../../../shared/contract';
import { RepeatedFirstOutputTimeout, summarizeModelErrorForUser } from '../../../shared/modelErrorDiagnostics';
import { isPlaceholderSessionTitle } from '../../../shared/sessionTitlePlaceholder';
import { getHostUiLocale, getHostUiSurface } from '../../config/hostUiLocale';
import { getModelAuthFailureMarker } from '../../model/errorClassifier';
import type { AgentRunOptions } from '../../research/types';
import { getSessionManager } from '../../services';
import { createLogger } from '../../services/infra/logger';
import { getProjectSourceTrustFailureMarker } from '../../services/project/projectSourceTrustError';
import { getToolSearchService } from '../../services/toolSearch/toolSearchService';
import { getSessionStateManager } from '../../session/sessionStateManager';
import { getTelemetryCollector } from '../../telemetry';
import { getAgentRequirementsAnalyzer } from '../agentRequirementsAnalyzer';
import type { OrchestratorPermissionIsland } from '../orchestratorPermissions';
import type { TaskListManager } from '../taskList';
import { broadcastAgentNotice } from './agentNotice';
import { runAutoAgentMode } from './autoAgentRunner';
import { observeSpawnDenial } from './spawnDenialTimeout';

const logger = createLogger('AgentOrchestrator');

export interface RunNormalModeDeps {
  getWorkingDirectory: () => string;
  getSessionId: () => string | null;
  taskListManager: TaskListManager;
  permissions: OrchestratorPermissionIsland;
  applyTurnSystemContext: (content: string, options?: AgentRunOptions, sessionId?: string | null) => string;
  shouldForceDelegateAutoAgent: (needsAutoAgent: boolean, options?: AgentRunOptions) => boolean;
  generateId: () => string;
  addMessage: (message: Message) => void;
  applyHistoryVisibility: (message: Message, options?: AgentRunOptions) => Message;
  syncAutoAgentDAGStatus: (dagId: string, agentId: string, status: string) => void;
  getMessagesForRun: () => Message[];
  runStandardAgentLoop: (
    content: string,
    onEvent: (event: AgentEvent) => void,
    modelConfig: ModelConfig,
    sessionId?: string,
    executionContent?: string,
    toolScope?: AgentRunOptions['toolScope'],
    executionIntent?: AgentRunOptions['executionIntent'],
    options?: AgentRunOptions,
  ) => Promise<void>;
}

export async function runNormalMode(
  deps: RunNormalModeDeps,
  content: string,
  deliver: (event: AgentEvent) => void,
  modelConfig: ModelConfig,
  sessionId?: string,
  options?: AgentRunOptions,
): Promise<void> {
  const { onEvent, finish } = observeSpawnDenial(deliver);
  const sessionStateManager = getSessionStateManager();
  if (sessionId) {
    sessionStateManager.updateStatus(sessionId, 'running');
    getTelemetryCollector().startSession(sessionId, {
      title: content.substring(0, 80),
      modelProvider: modelConfig.provider,
      modelName: modelConfig.model,
      workingDirectory: deps.getWorkingDirectory(),
    });
  }

  let terminalError: unknown;
  try {
    const requirementsAnalyzer = getAgentRequirementsAnalyzer();
    const requirements = await requirementsAnalyzer.analyze(content, deps.getWorkingDirectory());
    const executionContent = deps.applyTurnSystemContext(content, options, sessionId);

    if (options?.disableAutoAgent) {
      if (requirements.needsAutoAgent) {
        logger.info('[AutoAgentRouting] skipped: disableAutoAgent option set by system-generated turn (e.g. background notification wake)', { sessionId });
      }
      requirements.needsAutoAgent = false;
      requirements.executionStrategy = 'sequential';
    }

    if (deps.shouldForceDelegateAutoAgent(requirements.needsAutoAgent, options)) {
      logger.info('[DelegateMode] Forcing auto agent mode — orchestrator will not execute tools directly');
      requirements.needsAutoAgent = true;
      requirements.executionStrategy = requirements.executionStrategy || 'parallel';
      requirements.confidence = Math.max(requirements.confidence, 0.8);
      void broadcastAgentNotice({ reasonCode: 'delegate_mode_active' });
    }

    if (requirements.needsAutoAgent) {
      await runAutoAgentMode(content, executionContent, requirements, onEvent, modelConfig, {
        workingDirectory: deps.getWorkingDirectory(), requestPermission: async (request) => (await deps.permissions.requestPermission(request as Parameters<OrchestratorPermissionIsland['requestPermission']>[0])).approved,
        sessionId: deps.getSessionId(),
        taskListManager: deps.taskListManager,
        generateId: () => deps.generateId(),
        addMessage: (msg) => deps.addMessage(deps.applyHistoryVisibility(msg, options)),
        sendDAGStatusEvent: (dagId, agentId, status) => deps.syncAutoAgentDAGStatus(dagId, agentId, status),
        runStandardAgentLoop: (c, e, m, s, executionPrompt, toolScope, executionIntent) =>
          deps.runStandardAgentLoop(c, e, m, s, executionPrompt, toolScope, executionIntent, options),
        toolScope: options?.toolScope,
        executionIntent: options?.executionIntent,
        sourceMessageId: deps.getMessagesForRun().filter((message) => message.role === 'user').at(-1)?.id,
      }, sessionId);
    } else {
      await deps.runStandardAgentLoop(
        content,
        onEvent,
        modelConfig,
        sessionId,
        executionContent,
        options?.toolScope,
        options?.executionIntent,
        options,
      );
    }
  } catch (error) {
    logger.error('========== Normal mode EXCEPTION ==========');
    logger.error('Error:', error, error instanceof Error ? error.stack : 'no stack');
    const failureMarker = getProjectSourceTrustFailureMarker(error) ?? getModelAuthFailureMarker(error);
    onEvent({
      type: 'error',
      data: {
        message: error instanceof RepeatedFirstOutputTimeout
          ? summarizeModelErrorForUser(error.message, undefined, getHostUiLocale(), getHostUiSurface(), true)
          : error instanceof Error ? error.message : 'Unknown error',
        // 同一次失败会经由多个出口各发一条 error（这里 + runFinalizer 的 RUN_FAILED）。
        // 渲染侧按后到的覆盖，所以每一条都得带这一轮真跑的模型，缺一条就把前面
        // 带对的那条盖掉——真机 2026-08-01：卡片指认了一个根本没跑过的模型。
        details: { provider: modelConfig.provider, model: modelConfig.model },
        ...(failureMarker ? { failure: failureMarker } : {}),
      },
    });
    terminalError = error;
  } finally {
    if (sessionId) {
      // 本轮结束即放开工具占用，避免冻结的回合钟钉住别的会话。
      sessionStateManager.updateStatus(sessionId, 'idle'); getToolSearchService().releaseSession(sessionId);
      // 云端同步直写 db.updateSession，绕过 SM 钩子；轮末把 sessions 真标题补进遥测。
      try {
        const session = await getSessionManager().getSession(sessionId);
        if (session?.title && !isPlaceholderSessionTitle(session.title)) {
          getTelemetryCollector().updateSessionTitle(sessionId, session.title);
        }
      } catch { /* ignore - title sync is best effort */ }
      try {
        const sessionData = getTelemetryCollector().getSessionData(sessionId);
        if (sessionData && (sessionData.totalInputTokens > 0 || sessionData.totalOutputTokens > 0)) {
          const sm = getSessionManager();
          await sm.updateSession(sessionId, {
            lastTokenUsage: {
              inputTokens: sessionData.totalInputTokens,
              outputTokens: sessionData.totalOutputTokens,
              totalTokens: sessionData.totalTokens,
              timestamp: Date.now(),
            },
          });
        }
      } catch { /* ignore - token sync is best effort */ }
      getTelemetryCollector().endSession(sessionId);
    }
  }

  if (await finish(async message => {
    const visible = deps.applyHistoryVisibility(message, options);
    if (sessionId) await getSessionManager().addMessageToSession(sessionId, visible);
    deps.addMessage(visible);
  })) return;
  if (terminalError) throw terminalError;
}
