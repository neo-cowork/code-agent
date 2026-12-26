import { isSessionTurnActiveNow } from '../useSessionTurnActive';
// useAgentIPC owns send/cancel IPC calls and direct-routing metadata.
import { useCallback, type MutableRefObject } from 'react';
import { recordFailedSend } from '../../stores/failedSendOutbox';
import { generateMessageId } from '@shared/utils/id';
import type { Message } from '@shared/contract';
import type {
  ConversationEnvelope,
  ConversationEnvelopeContext,
  RuntimeInputMode,
  WorkbenchMessageMetadata,
} from '@shared/contract/conversationEnvelope';
import type { MessageMetadata } from '@shared/contract/message';
import type { SteerOrQueueOutcome } from '@shared/contract/appService';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { VoiceSchemas } from '@shared/ipc/schemas';
import { parseScopedSwarmAgentId, type SwarmAgentState } from '@shared/contract/swarm';
import type { TeamRecordPage } from '@shared/contract/teamRecord';
import { createLogger } from '../../utils/logger';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { usePendingStopStore } from '../../stores/pendingStopStore';
import { useSwarmStore } from '../../stores/swarmStore';
import { useTeamReadingStore } from '../../stores/teamReadingStore';
import { withWaitingMembers } from '../../utils/teamProgress';
import { useTaskStore } from '../../stores/taskStore';
import {
  clearResolvedSendFailure,
  finishOfflineAutoReplayAttempt,
  getOfflineAutoReplaySurface,
  isOfflineSendFailureCode,
  recordOfflineOutboxPendingRevisionIfNeeded,
  resolveOfflineSendFailureCode,
  stripStaleOfflineErrorMessages,
} from '../../utils/offlineSend';
import { readInstalledVoiceCall } from '../useVoiceLiveRuntime';
import { useTurnExecutionStore } from '../../stores/turnExecutionStore';
import ipcService from '../../services/ipcService';
import { flushPendingSessionPins } from '../../services/sessionPinQueue';
import { typedInvokeDomain } from '../../services/typedInvoke';
import { useI18n } from '../useI18n';
import { interpolate } from '../../i18n/interpolate';
import {
  applyDesignAcceptanceContractToContent,
  applyDesignBriefToContent,
  applyDesignCanvasSessionToContent,
  applyDesignCodeHandoffToContent,
  enrichDesignBrief,
  withCanvasSnapshotContext,
  withDesignBriefContext,
  withDesignCanvasActiveIntent,
  withHandoffContext,
} from './agentDesignContext';
import {
  beginInFlightAgentSend,
  clearInFlightAgentSend,
  completeInFlightAgentSend,
  getAgentSendFailureMessage,
  getRuntimeInputMode,
  hasActiveInFlightSendStop,
  isDurableRunRolloutUnavailable,
  isRuntimeBusyStatus,
  isRuntimeCancellingStatus,
  isSessionBusyRunConflict,
  resolveEffectiveSessionIdForSend,
  waitForDurableRunReady,
  type InFlightAgentSendRecord,
} from './agentRuntimeFollowup';
import {
  deliverAgentCancel,
  invokeAgentCancel,
  usePendingStopReplay,
} from './usePendingStopReplay';
import {
  chatSendInflightKey,
  claimSendInflight,
  type ChatSendDelivery,
} from '../../utils/chatSendState';
import { isProjectSourceTrustFailure, isSessionConflictFailure, projectSourceTrustFieldsOf } from '../../utils/httpFailureMessage';
import {
  buildSendFailureRetryAnchor,
  markOptimisticUserSendFailed,
  replaceOptimisticUserMessage,
  upsertOptimisticUserMessage,
} from '../../utils/optimisticUserSend';

const logger = createLogger('useAgent');
const SEND_REJECTED_FAILURE_CODE = 'SEND_REJECTED';

type AppStoreState = ReturnType<typeof useAppStore.getState>;
type SessionStoreState = ReturnType<typeof useSessionStore.getState>;

type DirectRoutingTarget = Pick<SwarmAgentState, 'id' | 'name'>;

type DirectRoutingResolution =
  | { kind: 'skip' }
  | {
      kind: 'error';
      reason: 'missing-target' | 'attachments-not-supported' | 'targets-unavailable';
      targetIds: string[];
    }
  | {
      kind: 'send';
      targets: DirectRoutingTarget[];
      targetIds: string[];
      missingTargetIds: string[];
    };

export function getRuntimeFollowupFailureMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || 'Unknown error');
  if (/already cancelling/i.test(raw)) {
    return '上一轮还在暂停或收尾，等它回到运行中再发。草稿还在输入框里。';
  }
  if (/agent not initialized|no active session|not initialized/i.test(raw)) {
    return '当前任务还没准备好接收引导消息，稍后再发一次。';
  }
  return `引导消息没发出去：${raw}`;
}

export function getRuntimeInputSuccessMessage(mode: RuntimeInputMode): string {
  return mode === 'redirect' ? '已改道处理' : '已加入当前任务';
}

export interface SendMessageOptions {
  silentFailure?: boolean;
  /** Record an unsuccessful preflight through the failure card without sending to the host. */
  preflightError?: Error;
  /** Recheck the original session's send eligibility before retrying a preflight failure. */
  validateRetry?: (sessionId: string | null) => Promise<Error | undefined>;
}

export function resolveDirectRouting(
  envelope: ConversationEnvelope,
  agents: DirectRoutingTarget[],
): DirectRoutingResolution {
  const routing = envelope.context?.routing;
  if (routing?.mode !== 'direct') {
    return { kind: 'skip' };
  }

  if ((envelope.attachments?.length || 0) > 0) {
    return {
      kind: 'error',
      reason: 'attachments-not-supported',
      targetIds: routing.targetAgentIds || [],
    };
  }

  const targetIds = Array.from(new Set(routing.targetAgentIds || []));
  if (targetIds.length === 0) {
    return {
      kind: 'error',
      reason: 'missing-target',
      targetIds,
    };
  }

  const agentMap = new Map(agents.map((agent) => [agent.id, agent]));
  const targets = targetIds
    .map((id) => agentMap.get(id))
    .filter((agent): agent is DirectRoutingTarget => Boolean(agent));

  if (targets.length === 0) {
    return {
      kind: 'error',
      reason: 'targets-unavailable',
      targetIds,
    };
  }

  return {
    kind: 'send',
    targets,
    targetIds,
    missingTargetIds: targetIds.filter((id) => !agentMap.has(id)),
  };
}

/** The host's roster of the run this member belongs to. Undefined when nobody can tell. */
async function readTeamMembers(sessionId: string | null, memberId: string): Promise<TeamRecordPage['members']> {
  const scope = parseScopedSwarmAgentId(memberId)?.scope;
  if (scope?.sessionId !== sessionId) return undefined;
  try {
    return (await ipcService.invoke(IPC_CHANNELS.SWARM_GET_TEAM_RECORD, scope)).members;
  } catch (error) {
    logger.warn('Team roster unavailable, keeping the message private', { message: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** Which revision last named this member, so a higher number afterwards means the host gave them this one. */
function lastAssigned(members: TeamRecordPage['members'], memberId: string): number {
  return members?.find(member => member.memberId === memberId)?.assigned ?? 0;
}

function toWorkbenchMetadata(
  context?: ConversationEnvelopeContext,
  directTargets: DirectRoutingTarget[] = [],
): WorkbenchMessageMetadata | undefined {
  if (!context) return undefined;

  const metadata: WorkbenchMessageMetadata = {};

  if (context.workingDirectory !== undefined) {
    metadata.workingDirectory = context.workingDirectory;
  }
  if (context.preferredAgentId !== undefined) {
    metadata.preferredAgentId = context.preferredAgentId;
  }
  if (context.preferredAgentName !== undefined) {
    metadata.preferredAgentName = context.preferredAgentName;
  }
  if (context.selectedAgent) {
    metadata.selectedAgent = { ...context.selectedAgent };
  }
  if (context.selectedPromptCommand) {
    metadata.selectedPromptCommand = {
      ...context.selectedPromptCommand,
      hints: context.selectedPromptCommand.hints ? [...context.selectedPromptCommand.hints] : undefined,
    };
  }
  if (context.pendingCommand) {
    metadata.pendingCommand = { ...context.pendingCommand };
  }
  if (context.routing) {
    metadata.routingMode = context.routing.mode;
    if (context.routing.targetAgentIds?.length) {
      metadata.targetAgentIds = [...context.routing.targetAgentIds];
      if (directTargets.length > 0) {
        metadata.targetAgentNames = directTargets.map((target) => target.name);
      }
    }
    // targetAgentIds are routing intent. Actual delivery evidence is recorded
    // only after Host replies; preflight candidates must never be persisted as
    // delivered because a target can finish between availability check and send.
  }
  if (context.selectedSkillIds?.length) {
    metadata.selectedSkillIds = [...context.selectedSkillIds];
  }
  if (context.selectedConnectorIds?.length) {
    metadata.selectedConnectorIds = [...context.selectedConnectorIds];
  }
  if (context.selectedMcpServerIds?.length) {
    metadata.selectedMcpServerIds = [...context.selectedMcpServerIds];
  }
  if (context.turnCapabilityScopeMode) {
    metadata.turnCapabilityScopeMode = context.turnCapabilityScopeMode;
  }
  if (context.designBrief) {
    metadata.designBrief = context.designBrief;
  }
  if (context.designAcceptanceContract) {
    metadata.designAcceptanceContract = context.designAcceptanceContract;
  }
  if (context.designCodeHandoff) {
    metadata.designCodeHandoff = context.designCodeHandoff;
  }
  if (context.executionIntent) {
    metadata.executionIntent = {
      ...context.executionIntent,
    };
  }
  if (context.runtimeInput) {
    metadata.runtimeInputMode = context.runtimeInput.mode;
  }
  if (context.mcpAppSource) {
    metadata.mcpAppSource = context.mcpAppSource;
    metadata.memoryTainted = true;
  }
  if (context.voiceInput) {
    metadata.voiceInput = { ...context.voiceInput };
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function toMessageMetadata(
  context?: ConversationEnvelopeContext,
  directTargets: DirectRoutingTarget[] = [],
): MessageMetadata | undefined {
  const workbench = toWorkbenchMetadata(context, directTargets);
  return workbench ? { workbench } : undefined;
}

interface UseAgentIPCArgs {
  addMessage: SessionStoreState['addMessage'];
  currentSessionId: string | null;
  currentTurnMessageIdRef: MutableRefObject<string | null>;
  isProcessing: boolean;
  setIsProcessing: AppStoreState['setIsProcessing'];
  setSessionProcessing: AppStoreState['setSessionProcessing'];
}

export function useAgentIPC({
  addMessage,
  currentSessionId,
  currentTurnMessageIdRef,
  isProcessing,
  setIsProcessing,
  setSessionProcessing,
}: UseAgentIPCArgs) {
  const { t } = useI18n();
  usePendingStopReplay({ currentSessionId, setSessionProcessing });
  // Send a message to the agent
  // Turn-based model: 不再预创建 placeholder，等待后端 turn_start 事件
  // 运行中继续发送时，直接交给前台 brain；短暂拒收由 host 输入投递层缓冲重投。
  const sendMessage = useCallback(
    async (envelope: ConversationEnvelope, options?: SendMessageOptions) => {
      // 外层只用 content/attachments 做空消息检查；context 在 claimSendInflight 内层
      // 重新解构后才用得上，这里带上它就是个未用变量（eslint 棘轮 +1）。
      const { content, attachments } = envelope;
      logger.debug('sendMessage called', { contentPreview: content.substring(0, 50), sessionId: currentSessionId });

      // 空消息检查
      if (!content.trim() && !attachments?.length) {
        logger.debug('sendMessage blocked - empty content');
        return { outcome: 'failed' as const };
      }

      // 建会话竞态：点「新会话」后 create 尚未完成时，composer 仍挂在旧 currentSessionId。
      // await 进行中的 create 并把消息绑到新会话；运行会话 = composer 会话重新成立。
      if (useSessionStore.getState().getPendingSessionCreate()) {
        logger.info('sendMessage - awaiting in-flight session create before bind');
      }
      const effectiveSessionId = await resolveEffectiveSessionIdForSend({
        envelopeSessionId: envelope.sessionId,
        getCurrentSessionId: () => useSessionStore.getState().currentSessionId,
        getPendingSessionCreate: () => useSessionStore.getState().getPendingSessionCreate(),
        createFallbackSession: async () => {
          logger.warn('sendMessage - no current session, creating fallback');
          const created = await useSessionStore.getState().createSession('新对话');
          if (!created) {
            const tempId = `web-session-${Date.now()}`;
            logger.warn('sendMessage - session creation failed, using temp sessionId', { tempId });
            useSessionStore.setState({ currentSessionId: tempId });
            return { id: tempId };
          }
          return created;
        },
      });
      const pinFlush = flushPendingSessionPins(effectiveSessionId);
      if (pinFlush) await pinFlush;

      const clientMessageId = envelope.clientMessageId ?? generateMessageId();
      const outboundEnvelope: ConversationEnvelope = {
        ...envelope,
        clientMessageId,
        sessionId: effectiveSessionId ?? envelope.sessionId,
      };

      return claimSendInflight(
        chatSendInflightKey(effectiveSessionId ?? 'none', clientMessageId),
        async (): Promise<ChatSendDelivery> => {
      const envelope = outboundEnvelope;
      const { content, attachments, context } = envelope;
      if (context?.mcpAppSource && (!effectiveSessionId || isSessionTurnActiveNow(effectiveSessionId))) {
        return { outcome: 'failed' };
      }
      let preflightError = options?.preflightError;
      if (options?.validateRetry) {
        preflightError = await options.validateRetry(effectiveSessionId);
      }
      if ((preflightError || options?.validateRetry) && useSessionStore.getState().currentSessionId !== effectiveSessionId) {
        return { outcome: 'failed' };
      }
      const swarmState = useSwarmStore.getState();
      const sessionSnapshot = swarmState.activeSessionId === effectiveSessionId && swarmState.activeRunId
        ? {
            runId: swarmState.activeRunId,
            agents: swarmState.agents,
          }
        : Object.values(swarmState.runSnapshots)
            .filter((snapshot) => snapshot.sessionId === effectiveSessionId)
            .sort((left, right) => {
              if (left.isRunning !== right.isRunning) return left.isRunning ? -1 : 1;
              return (right.updatedAt ?? 0) - (left.updatedAt ?? 0);
            })[0];
      const swarmAgents = sessionSnapshot?.agents ?? [];
      const directRouting = resolveDirectRouting(envelope, swarmAgents);

      // 读取当前 session 锁定的 design brief（仅运行时内存态）。
      // 三条 IPC 路径（direct routing / runtime follow-up / auto）都会在 content 前面 prepend
      // 一段 <system-reminder> 让下一轮 LLM 按 brief 出 artifact，不进 store/DB。
      const sessionDesignBrief = enrichDesignBrief(effectiveSessionId
        ? useSessionStore.getState().getSessionDesignBrief(effectiveSessionId)
        : undefined);
      const contextWithDesignContext = withDesignCanvasActiveIntent(
        withHandoffContext(
          withCanvasSnapshotContext(
            withDesignBriefContext(context, sessionDesignBrief),
          ),
        ),
        effectiveSessionId,
      );

      // A redirect can also name members the live list lost on a reload. Their ids carry the session and run.
      const redirected = !preflightError && getRuntimeInputMode(contextWithDesignContext) === 'redirect'
        ? resolveDirectRouting(envelope, withWaitingMembers(swarmAgents, useTeamReadingStore.getState().waitingMembers)) : undefined;
      const reassigned = redirected?.kind === 'send' ? redirected : undefined;
      const rosterBefore = reassigned && await readTeamMembers(effectiveSessionId, reassigned.targetIds[0]);
      // Redirecting to a member the host still holds hands over work in the main conversation.
      // Any other member keeps receiving the message privately.
      const handsOver = Boolean(rosterBefore?.some(member => member.assignable && reassigned?.targetIds.includes(member.memberId)));

      if (!preflightError && directRouting.kind === 'error' && !handsOver) {
        const errorContent =
          directRouting.reason === 'attachments-not-supported'
            ? 'Direct 路由暂不支持附件，先去掉附件，或切回 Auto / Parallel。'
            : directRouting.reason === 'missing-target'
              ? 'Direct 模式还没选中 agent，先在输入框上方选一个目标 agent。'
              : 'Direct 模式选中的 agent 当前不可用，先检查 swarm 是否仍在运行。';

        addMessage({
          id: generateMessageId(),
          role: 'assistant',
          content: errorContent,
          timestamp: Date.now(),
        });
        return { outcome: 'failed' as const };
      }

      if (!preflightError && directRouting.kind === 'send' && !handsOver) {
        const directRunId = sessionSnapshot!.runId;
        const isDirectScopeActive = () => {
          const sessionState = useSessionStore.getState();
          const currentSwarm = useSwarmStore.getState();
          return sessionState.currentSessionId === effectiveSessionId
            && currentSwarm.activeSessionId === effectiveSessionId
            && currentSwarm.activeRunId === directRunId;
        };
        const addDirectMessage = (message: Message) => {
          if (isDirectScopeActive()) useSessionStore.getState().addMessage(message);
        };
        const userMessage: Message = {
          id: generateMessageId(),
          role: 'user',
          content,
          timestamp: Date.now(),
          metadata: toMessageMetadata(contextWithDesignContext, directRouting.targets),
        };
        addDirectMessage(userMessage);

        const rollbackDirectMessage = () => {
          if (!isDirectScopeActive()) return;
          const sessionState = useSessionStore.getState();
          sessionState.setMessages(sessionState.messages.filter((message) => message.id !== userMessage.id));
        };

        try {
          const directMessage = applyDesignCanvasSessionToContent(
            applyDesignCodeHandoffToContent(
              applyDesignAcceptanceContractToContent(
                applyDesignBriefToContent(content.trim(), sessionDesignBrief),
                contextWithDesignContext?.designAcceptanceContract,
              ),
              contextWithDesignContext?.designCodeHandoff,
            ),
            effectiveSessionId,
          );
          const results = await Promise.allSettled(
            directRouting.targets.map((target) =>
              Promise.resolve().then(() => ipcService.invoke(IPC_CHANNELS.SWARM_SEND_USER_MESSAGE, {
                agentId: target.id,
                message: directMessage,
                sessionId: effectiveSessionId!,
                runId: directRunId,
                messageId: userMessage.id,
                timestamp: userMessage.timestamp,
                metadata: userMessage.metadata,
              })),
            ),
          );

          const deliveredTargets = directRouting.targets.filter((_, index) => {
            const result = results[index];
            return result?.status === 'fulfilled' && Boolean(result.value?.delivered);
          });
          // Multi-target Direct uses one canonical session message. A single
          // successful persistence makes that shared turn durable for every
          // delivered target; duplicate inserts on later targets are idempotent.
          const canonicalPersisted = results.some((result) => (
            result.status === 'fulfilled' && Boolean(result.value?.persisted)
          ));
          const unpersistedTargetIds = canonicalPersisted
            ? []
            : deliveredTargets.map((target) => target.id);
          const failedTargetIds = directRouting.targets
            .filter((_, index) => {
              const result = results[index];
              return result?.status === 'rejected' || !result?.value?.delivered;
            })
            .map((target) => target.id);

          if (deliveredTargets.length === 0) {
            rollbackDirectMessage();
            const externalFailure = results.find((result) => (
              result.status === 'fulfilled' && result.value?.failure?.code === 'external_engine'
            ));
            const externalLabel = externalFailure?.status === 'fulfilled'
              ? externalFailure.value.failure?.engineLabel
              : undefined;
            addDirectMessage({
              id: generateMessageId(),
              role: 'assistant',
              content: externalLabel
                ? interpolate(t.expert.memberBar.rejectExternalEngine, { engine: externalLabel })
                : 'Direct 路由发送失败，消息未送达，也没有写入当前 Team 记录。请重试，或切回 Auto / Parallel。',
              timestamp: Date.now(),
            });
            return { outcome: 'failed' as const };
          }

          if (effectiveSessionId) {
            useTurnExecutionStore.getState().recordRoutingEvidence(effectiveSessionId, {
              kind: 'direct',
              mode: 'direct',
              timestamp: userMessage.timestamp,
              turnMessageId: userMessage.id,
              targetAgentIds: directRouting.targetIds,
              targetAgentNames: directRouting.targets.map((target) => target.name),
              deliveredTargetIds: deliveredTargets.map((target) => target.id),
              missingTargetIds: [...directRouting.missingTargetIds, ...failedTargetIds],
            });
          }

          if (isDirectScopeActive()) {
            useAppStore.getState().setSelectedSwarmAgentId(deliveredTargets[0]?.id || null);
          }

          const undeliveredTargetIds = [...directRouting.missingTargetIds, ...failedTargetIds];
          if (undeliveredTargetIds.length > 0 || unpersistedTargetIds.length > 0) {
            const details = [
              undeliveredTargetIds.length > 0 ? `未送达 ${undeliveredTargetIds.join('、')}` : '',
              unpersistedTargetIds.length > 0
                ? `已送达但未写入 Team 记录 ${unpersistedTargetIds.join('、')}`
                : '',
            ].filter(Boolean).join('；');
            addDirectMessage({
              id: generateMessageId(),
              role: 'assistant',
              content: `已发送给 ${deliveredTargets.map((target) => target.name).join('、')}。${details}。`,
              timestamp: Date.now(),
            });
          }
        } catch (error) {
          rollbackDirectMessage();
          addDirectMessage({
            id: generateMessageId(),
            role: 'assistant',
            content: 'Direct 路由发送失败，消息未送达，也没有写入当前 Team 记录。请重试，或切回 Auto / Parallel。',
            timestamp: Date.now(),
          });
          logger.error('direct routing send failed', error);
          return { outcome: 'failed' as const };
        }
        return { outcome: 'sent' as const };
      }

      // 检查当前会话是否正在处理（允许其他会话并发发送）
      const isCurrentSessionProcessing = effectiveSessionId
        ? (
            useAppStore.getState().isSessionProcessing(effectiveSessionId)
            || isRuntimeBusyStatus(useTaskStore.getState().sessionStates[effectiveSessionId]?.status)
          )
        : isProcessing;
      const currentTaskStatus = effectiveSessionId
        ? useTaskStore.getState().sessionStates[effectiveSessionId]?.status
        : undefined;

      if (isRuntimeCancellingStatus(currentTaskStatus)) {
        throw new Error('Session is already cancelling');
      }

      const deliverToForegroundBrain = async (
        clientMessageId?: string,
      ): Promise<ChatSendDelivery> => {
        const runtimeInputMode = getRuntimeInputMode(contextWithDesignContext);
        const messageId = clientMessageId ?? generateMessageId();
        const runtimeContext: ConversationEnvelopeContext | undefined = contextWithDesignContext
          ? {
              ...contextWithDesignContext,
              runtimeInput: { mode: runtimeInputMode },
            }
          : { runtimeInput: { mode: runtimeInputMode } };
        const runtimeEnvelope: ConversationEnvelope = {
          ...envelope,
          content: envelope.content,
          attachments,
          context: runtimeContext,
          clientMessageId: messageId,
          sessionId: effectiveSessionId!,
        };
        try {
          const outcome = await ipcService.invokeDomain<SteerOrQueueOutcome>(
            IPC_DOMAINS.AGENT,
            'interrupt',
            runtimeEnvelope,
          );
          const optimisticUser = {
            id: messageId,
            role: 'user' as const,
            content: runtimeEnvelope.content,
            attachments: runtimeEnvelope.attachments,
            timestamp: Date.now(),
            metadata: toMessageMetadata(runtimeContext),
          };
          if (
            !replaceOptimisticUserMessage(optimisticUser)
            && !useSessionStore.getState().messages.some((message) => message.id === messageId)
          ) {
            addMessage(optimisticUser);
          }
          clearResolvedSendFailure(effectiveSessionId, messageId);
          logger.info('sendMessage - foreground input delivery accepted', { outcome: outcome.outcome });
          return outcome;
        } catch (error) {
          logger.error('Foreground input delivery failed', error);
          // 没送达：用户气泡留在时间线上标失败，错误卡带重试锚点（与主发送失败同一出口）。
          const failedUser: Message = {
            id: messageId,
            role: 'user',
            content: runtimeEnvelope.content,
            attachments: runtimeEnvelope.attachments,
            timestamp: Date.now(),
            metadata: toMessageMetadata(runtimeContext),
          };
          upsertOptimisticUserMessage(failedUser, addMessage);
          markOptimisticUserSendFailed(messageId);
          const errorMessage: Message = {
            id: generateMessageId(),
            role: 'assistant',
            content: getAgentSendFailureMessage(error),
            timestamp: Date.now(),
            metadata: {
              ...buildSendFailureRetryAnchor(failedUser, effectiveSessionId),
              sendFailureCode: isSessionConflictFailure(error) ? 'RUN_SESSION_CONFLICT' : SEND_REJECTED_FAILURE_CODE,
            },
          };
          if (effectiveSessionId) recordFailedSend(effectiveSessionId, failedUser, errorMessage);
          addMessage(errorMessage);
          return { outcome: 'failed' as const };
        }
      };

      if (context?.mcpAppSource && isCurrentSessionProcessing) {
        return { outcome: 'failed' };
      }

      if (reassigned && handsOver) {
        const messageId = envelope.clientMessageId ?? generateMessageId();
        const delivery = await deliverToForegroundBrain(messageId);
        const rosterAfter = delivery.outcome === 'steered' && effectiveSessionId
          ? await readTeamMembers(effectiveSessionId, reassigned.targetIds[0]) : undefined;
        if (rosterAfter && effectiveSessionId) {
          // The host has the last word on who took over. Anyone else picked, such as a finished member, is missed.
          const tookOver = (id: string) => lastAssigned(rosterAfter, id) > lastAssigned(rosterBefore, id);
          const taken = reassigned.targets.filter(target => tookOver(target.id));
          const missed = reassigned.targets.filter(target => !tookOver(target.id));
          if (taken.length > 0) useTurnExecutionStore.getState().recordRoutingEvidence(effectiveSessionId, {
            kind: 'direct', mode: 'direct', timestamp: Date.now(), turnMessageId: messageId,
            targetAgentIds: taken.map(target => target.id),
            targetAgentNames: taken.map(target => target.name),
            deliveredTargetIds: taken.map(target => target.id),
            missingTargetIds: [...missed.map(target => target.id), ...reassigned.missingTargetIds],
            missingTargetNames: [...missed.map(target => target.name), ...reassigned.missingTargetIds],
          });
        }
        return delivery;
      }

      if (!preflightError && isCurrentSessionProcessing) {
        const voiceCall = await readInstalledVoiceCall();
        // 收成一个「可注入的会话 id」而不是布尔量：后面 payload 直接用它，
        // 类型自然收窄，不必在调用点写非空断言。
        const voiceInjectSessionId = !attachments?.length
          && voiceCall.phase === 'live'
          && effectiveSessionId
          && voiceCall.sessionId === effectiveSessionId
          ? effectiveSessionId
          : undefined;
        if (voiceInjectSessionId !== undefined) {
          try {
            const injection = await typedInvokeDomain(VoiceSchemas.INJECT_USER_TEXT, {
              action: 'injectUserText',
              payload: {
                neoSessionId: voiceInjectSessionId,
                text: content,
              },
            });
            if (injection.success && injection.data.outcome === 'injected') {
              logger.info('sendMessage - routed busy text into live voice call');
              return { outcome: 'sent' as const };
            }
            logger.info('sendMessage - voice text injection fell back to foreground input delivery', {
              reason: injection.success
                ? injection.data.outcome === 'fallback' ? injection.data.reason : injection.data.outcome
                : injection.error.code,
            });
          } catch (error) {
            // The typed path must have a durable escape hatch even if the voice
            // bridge itself is unavailable during teardown.
            logger.warn('sendMessage - voice text injection failed; using foreground input delivery', {
              message: error instanceof Error ? error.message : String(error),
            });
          }
        } else {
          logger.info('sendMessage - session processing, delivering runtime input to foreground brain', {
            isCurrentSessionProcessing,
          });
        }
        return deliverToForegroundBrain(envelope.clientMessageId);
      }

      // Add user message with UUID
      const userMessage: Message = {
        id: envelope.clientMessageId ?? generateMessageId(),
        role: 'user',
        content,
        timestamp: Date.now(),
        attachments,
        metadata: toMessageMetadata(contextWithDesignContext),
      };
      logger.debug('Adding user message', { id: userMessage.id, attachmentsCount: attachments?.length || 0 });
      // 乐观上屏去重：协作空间 composer 在切会话前已把同 id 消息放上时间线（落地即
      // 进行中态），这里再 append 就是双份。失败气泡编辑重发走同一 id 替换，不新开一条。
      upsertOptimisticUserMessage(userMessage, addMessage);

      // 不再预创建 assistant placeholder
      // 后端会在每轮迭代开始时发送 turn_start 事件，前端据此创建消息
      // 这样可以确保：
      // 1. 每轮 Agent Loop 对应一条消息
      // 2. 工具调用后的新响应会创建新消息，而不是追加到旧消息

      // 按会话设置处理状态（允许多会话并发）
      if (effectiveSessionId) {
        usePendingStopStore.getState().clear(effectiveSessionId);
      }
      const previousTaskState = effectiveSessionId
        ? useTaskStore.getState().sessionStates[effectiveSessionId]
        : undefined;
      setSessionProcessing(effectiveSessionId!, true);
      useTaskStore.getState().updateSessionState(effectiveSessionId!, {
        status: 'running',
        startTime: Date.now(),
      });
      currentTurnMessageIdRef.current = null; // 重置 turn tracking
      const messagePayload: ConversationEnvelope = {
        ...envelope,
        // 设计画布冷启动引导已改为服务端按轮注入 systemPrompt/turnSystemContext
        // （context.executionIntent.designCanvasActive，见 canvasSessionReminder.ts），
        // 不再 prepend 进 content——content 会被原样持久化+渲染为用户气泡，此前的
        // renderer 侧 prepend 会把 <system-reminder> 全文泄漏进用户可见消息。
        clientMessageId: userMessage.id,
        context: contextWithDesignContext,
        sessionId: effectiveSessionId,
      };

      const replaySurface = getOfflineAutoReplaySurface(userMessage.id);
      let sendGeneration: InFlightAgentSendRecord | null = null;
      let shouldReplayLatchedStop = false;
      const replayLatchedStopIfNeeded = async () => {
        if (!shouldReplayLatchedStop || !effectiveSessionId) return;
        try {
          const outcome = await deliverAgentCancel({
            sessionId: effectiveSessionId,
            userMessageId: userMessage.id,
            setSessionProcessing,
          });
          if (outcome === 'already_settled' && hasActiveInFlightSendStop(effectiveSessionId)) {
            await deliverAgentCancel({
              sessionId: effectiveSessionId,
              userMessageId: userMessage.id,
              setSessionProcessing,
            });
          }
        } catch (cancelError) {
          logger.error('Failed to replay latched stop after send-message resolved', cancelError);
        }
      };
      try {
        if (preflightError) throw preflightError;
        // Send to main process
        // Note: Don't set isProcessing to false here, it will be set by agent_complete event
        logger.debug('Calling invoke agent:send-message');
        logger.debug('messagePayload', { type: typeof messagePayload, isObject: typeof messagePayload === 'object' });
        if (typeof messagePayload === 'object') {
          logger.debug('Attachments being sent', { attachments: attachments?.map(a => ({ name: a.name, category: a.category, hasData: !!a.data, dataLen: a.data?.length, path: a.path, hasPath: !!a.path })) });
        }
        if (effectiveSessionId) {
          sendGeneration = beginInFlightAgentSend(effectiveSessionId, userMessage.id);
        }
        await ipcService.invoke('agent:send-message', messagePayload);
        if (effectiveSessionId && sendGeneration) {
          shouldReplayLatchedStop = completeInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
        }
        clearResolvedSendFailure(effectiveSessionId, userMessage.id);
        logger.debug('invoke returned');
      } catch (error) {
        logger.error('Agent error', error);
        if (context?.mcpAppSource && effectiveSessionId) {
          const store = useSessionStore.getState();
          if (store.currentSessionId === effectiveSessionId) {
            store.setMessages(store.messages.filter((message) => message.id !== userMessage.id));
          }
          setSessionProcessing(effectiveSessionId, false);
          useTaskStore.getState().updateSessionState(effectiveSessionId, previousTaskState ?? { status: 'idle' });
          if (sendGeneration) clearInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
          return { outcome: 'failed' as const };
        }
        // 撞上上一轮的收尾窗口（agent_complete 已发、流还没关，run 仍占着 session）：
        // 这不是失败，排到下一轮。复用 userMessage.id 当 clientMessageId，上屏去重
        // 会认出它是同一条，不会重复显示。
        if (isSessionBusyRunConflict(error)) {
          if (effectiveSessionId) {
            setSessionProcessing(effectiveSessionId, false);
            useTaskStore.getState().updateSessionState(
              effectiveSessionId,
              previousTaskState ?? { status: 'idle' },
            );
            if (sendGeneration) clearInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
          }
          return deliverToForegroundBrain(userMessage.id);
        }
        // 冷启动窗口：durable 就绪前 host 一律回 503，等就绪后原样重发一次。
        // 重发失败要按「重发的那个错」收口，所以另起一个变量——不能改写 catch 参数
        // （no-ex-assign：被改写的 error 会让后面每一处引用都要回头确认它现在指谁）。
        let sendFailure: unknown = error;
        if (isDurableRunRolloutUnavailable(sendFailure) && await waitForDurableRunReady()) {
          try {
            if (effectiveSessionId) {
              sendGeneration = beginInFlightAgentSend(
                effectiveSessionId,
                userMessage.id,
                sendGeneration?.stopRequested ?? false,
              );
            }
            await ipcService.invoke('agent:send-message', messagePayload);
            if (effectiveSessionId && sendGeneration) {
              shouldReplayLatchedStop = completeInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
            }
            clearResolvedSendFailure(effectiveSessionId, userMessage.id);
            await replayLatchedStopIfNeeded();
            return { outcome: 'sent' as const };
          } catch (retryError) {
            logger.error('Agent retry after durable run rollout completed failed', retryError);
            sendFailure = retryError;
          }
        }
        if (options?.silentFailure === true) {
          if (effectiveSessionId) {
            setSessionProcessing(effectiveSessionId, false);
            // 恢复发送前的终态，避免本次乐观 running 状态阻塞队列层的下一次重试。
            useTaskStore.getState().updateSessionState(
              effectiveSessionId,
              previousTaskState ?? { status: 'idle' },
            );
            if (sendGeneration) clearInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
          }
          throw sendFailure;
        }
        // Surface A 自动重放失败：撤回乐观气泡，交回 composer 展示「连接恢复后仍未发出去」提示。
        if (replaySurface === 'composer') {
          if (useSessionStore.getState().currentSessionId === effectiveSessionId) {
            useSessionStore.getState().setMessages(useSessionStore.getState().messages.filter((m) => m.id !== userMessage.id));
          }
          if (effectiveSessionId) {
            setSessionProcessing(effectiveSessionId, false);
            useTaskStore.getState().updateSessionState(effectiveSessionId, previousTaskState ?? { status: 'idle' });
            if (sendGeneration) clearInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
          }
          return { outcome: 'failed' as const };
        }
        markOptimisticUserSendFailed(userMessage.id);
        const retryAnchor = buildSendFailureRetryAnchor(userMessage, effectiveSessionId);
        // 所有未进 host 运行期的被拒发送都打稳定标记供轮头/红色恢复条让位；
        // PROJECT_SOURCE_TRUST 保留专属码供气泡挂「确认并重发」入口。
        const trustFields = projectSourceTrustFieldsOf(sendFailure);
        const sendFailureCode = isProjectSourceTrustFailure(sendFailure)
          ? 'PROJECT_SOURCE_TRUST'
          : isSessionConflictFailure(sendFailure)
            ? 'RUN_SESSION_CONFLICT'
            : resolveOfflineSendFailureCode({
                error: sendFailure,
                attachments: userMessage.attachments,
                replaySurface,
                fallbackCode: SEND_REJECTED_FAILURE_CODE,
              });
        // 错误时创建一条错误消息
        const errorMessage: Message = {
          id: generateMessageId(),
          role: 'assistant',
          content: isOfflineSendFailureCode(sendFailureCode)
            ? ''
            : isDurableRunRolloutUnavailable(sendFailure)
              ? t.common.durableRunStartupTimeout
              : getAgentSendFailureMessage(sendFailure),
          timestamp: Date.now(),
          // 失败用户气泡留在时间线上；错误卡「重试」仍锚到失败那条并带原
          // clientMessageId。纯附件消息 content 为空，锚点不能按文本判。
          metadata: {
            ...retryAnchor,
            sendFailureCode,
            ...(trustFields?.kind ? { sendFailureKind: trustFields.kind } : {}),
            ...(trustFields?.folderName ? { sendFailureFolderName: trustFields.folderName } : {}),
          },
        };
        if (effectiveSessionId) {
          recordFailedSend(effectiveSessionId, userMessage, errorMessage);
          recordOfflineOutboxPendingRevisionIfNeeded(
            effectiveSessionId,
            userMessage.id,
            sendFailureCode,
            replaySurface === 'outbox',
          );
        }
        if (useSessionStore.getState().currentSessionId === effectiveSessionId) {
          const state = useSessionStore.getState();
          const cleaned = stripStaleOfflineErrorMessages(state.messages, userMessage.id);
          if (cleaned.length !== state.messages.length) state.setMessages(cleaned);
          addMessage(errorMessage);
        }
        // 按会话清除处理状态
        setSessionProcessing(effectiveSessionId!, false);
        // taskStore 也必须重置，否则会话永远卡在 'running'：
        // 后续消息全部进入"运行中排队"分支但没有 run 去消费，表现为永远不回复。
        // 文件夹已不存在不是运行错误：恢复发送前的状态，侧栏不打出错徽章、不计入未完成。
        useTaskStore.getState().updateSessionState(
          effectiveSessionId!,
          trustFields?.kind === 'source_missing'
            ? (previousTaskState ?? { status: 'idle' })
            : { status: 'error', error: String(sendFailure) },
        );
        if (effectiveSessionId && sendGeneration) {
          clearInFlightAgentSend(effectiveSessionId, sendGeneration.generation);
        }
        return { outcome: 'failed' as const };
      } finally {
        if (replaySurface === 'outbox') {
          finishOfflineAutoReplayAttempt(userMessage.id);
        }
      }
      await replayLatchedStopIfNeeded();
      return { outcome: 'sent' as const };
        });
    },
    [addMessage, setSessionProcessing, isProcessing, currentSessionId, t]
  );

  // Cancel the current operation
  const cancel = useCallback(async () => {
    const targetSessionId = currentSessionId;
    try {
      if (targetSessionId) {
        await deliverAgentCancel({
          sessionId: targetSessionId,
          setSessionProcessing,
        });
        return;
      }
      await invokeAgentCancel(undefined);
      setIsProcessing(false);
    } catch (error) {
      logger.error('Cancel error', error);
      if (targetSessionId) {
        useTaskStore.getState().updateSessionState(targetSessionId, { status: 'idle' });
      }
    }
  }, [setIsProcessing, setSessionProcessing, currentSessionId]);

  return {
    sendMessage,
    cancel,
  };
}
