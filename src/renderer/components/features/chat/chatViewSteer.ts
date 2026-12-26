import type { SteerOrQueueOutcome } from '@shared/contract/appService';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { parseScopedSwarmAgentId } from '@shared/contract/swarm';
import type { TeamRecordPage } from '@shared/contract/teamRecord';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { generateMessageId } from '@shared/utils/id';
import { getAgentSendFailureMessage } from '../../../hooks/agent/agentRuntimeFollowup';
import ipcService from '../../../services/ipcService';
import { useSessionStore } from '../../../stores/sessionStore';
import { useSwarmStore } from '../../../stores/swarmStore';
import { useTeamReadingStore } from '../../../stores/teamReadingStore';
import { useTurnExecutionStore } from '../../../stores/turnExecutionStore';
import { createLogger } from '../../../utils/logger';
import {
  markOptimisticUserSendFailed,
  replaceOptimisticUserMessage,
} from '../../../utils/optimisticUserSend';
import { withWaitingMembers } from '../../../utils/teamProgress';

const logger = createLogger('chatViewSteer');

type TeamMembers = NonNullable<TeamRecordPage['members']>;

function removeOptimisticMessage(messageId: string): void {
  const store = useSessionStore.getState();
  store.setMessages(store.messages.filter((message) => message.id !== messageId));
}

/** The roster of the Team the picked members belong to. Undefined when they are in none, or it cannot be read. */
async function readTeamMembers(sessionId: string | undefined, picked: string[]): Promise<TeamMembers | undefined> {
  const scope = picked.map((id) => parseScopedSwarmAgentId(id)?.scope).find((found) => found?.sessionId === sessionId);
  if (!scope) return undefined;
  try {
    return (await ipcService.invoke(IPC_CHANNELS.SWARM_GET_TEAM_RECORD, scope)).members;
  } catch (error) {
    logger.warn('Team roster unavailable, cannot tell who took over', { message: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/**
 * The host decides who takes over, and a finished member or an observer does not. Those who did show their new
 * assignment in the panel, so only the picked members the host left out are reported here.
 */
function reportMissedMembers(sessionId: string, messageId: string, picked: string[], before: TeamMembers, after: TeamMembers): void {
  const assigned = (roster: TeamMembers, id: string) => roster.find((member) => member.memberId === id)?.assigned ?? 0;
  const missed = picked.filter((id) => assigned(after, id) <= assigned(before, id));
  if (missed.length === 0) return;
  const known = withWaitingMembers(useSwarmStore.getState().agents, useTeamReadingStore.getState().waitingMembers);
  useTurnExecutionStore.getState().recordRoutingEvidence(sessionId, {
    kind: 'direct', mode: 'direct', timestamp: Date.now(), turnMessageId: messageId,
    targetAgentIds: [], targetAgentNames: [], deliveredTargetIds: [],
    missingTargetIds: missed,
    missingTargetNames: missed.map((id) => known.find((agent) => agent.id === id)?.name ?? id),
  });
}

export async function submitSteerEnvelope(
  envelope: ConversationEnvelope,
  currentSessionId: string | null,
  expectedTurnId?: string,
): Promise<SteerOrQueueOutcome | undefined> {
  const clientMessageId = envelope.clientMessageId ?? generateMessageId();
  const steerEnvelope: ConversationEnvelope = {
    ...envelope,
    clientMessageId,
    sessionId: envelope.sessionId ?? currentSessionId ?? undefined,
    expectedTurnId,
  };

  const sessionState = useSessionStore.getState();
  const inCurrentSession = steerEnvelope.sessionId === sessionState.currentSessionId;
  const routing = steerEnvelope.context?.routing;
  const picked = routing?.mode === 'direct' ? routing.targetAgentIds ?? [] : [];
  const optimisticUser = {
    id: clientMessageId,
    role: 'user' as const,
    content: steerEnvelope.content,
    attachments: steerEnvelope.attachments,
    timestamp: Date.now(),
    metadata: steerEnvelope.context?.runtimeInput
      ? { workbench: {
          runtimeInputMode: steerEnvelope.context.runtimeInput.mode,
          ...(picked.length > 0 ? { routingMode: 'direct' as const, targetAgentIds: picked } : {}),
        } }
      : undefined,
  };
  const replacedExisting = inCurrentSession && replaceOptimisticUserMessage(optimisticUser);
  const addedOptimisticMessage = inCurrentSession && !replacedExisting;
  if (addedOptimisticMessage) {
    useSessionStore.getState().addMessage(optimisticUser);
  }

  const before = await readTeamMembers(steerEnvelope.sessionId, picked);
  try {
    const outcome = await ipcService.invokeDomain<SteerOrQueueOutcome>(
      IPC_DOMAINS.AGENT,
      'interrupt',
      steerEnvelope,
    );
    if (outcome.outcome === 'queued' && addedOptimisticMessage) {
      removeOptimisticMessage(clientMessageId);
    }
    const after = before && outcome.outcome === 'steered' ? await readTeamMembers(steerEnvelope.sessionId, picked) : undefined;
    if (before && after && steerEnvelope.sessionId) {
      reportMissedMembers(steerEnvelope.sessionId, clientMessageId, picked, before, after);
    }
    return outcome;
  } catch (error) {
    if (addedOptimisticMessage) removeOptimisticMessage(clientMessageId);
    else if (replacedExisting) markOptimisticUserSendFailed(clientMessageId);
    useSessionStore.getState().addMessage({
      id: generateMessageId(),
      role: 'assistant',
      content: getAgentSendFailureMessage(error),
      timestamp: Date.now(),
    });
    return undefined;
  }
}
