import type { SteerOrQueueOutcome } from '@shared/contract/appService';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { parseScopedSwarmAgentId } from '@shared/contract/swarm';
import type { TeamRecordPage } from '@shared/contract/teamRecord';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { generateMessageId } from '@shared/utils/id';
import { getAgentSendFailureMessage } from '../../../hooks/agent/agentRuntimeFollowup';
import ipcService from '../../../services/ipcService';
import { toast } from '../../../hooks/useToast';
import { missedMembersNotice } from '../../../i18n/teamDirection';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { createLogger } from '../../../utils/logger';
import {
  markOptimisticUserSendFailed,
  replaceOptimisticUserMessage,
} from '../../../utils/optimisticUserSend';
import { rosterNames } from '../../../utils/teamProgress';

const logger = createLogger('chatViewSteer');

type TeamMembers = NonNullable<TeamRecordPage['members']>;

const FINISHED_STATUSES = new Set(['completed', 'failed', 'cancelled']);
/** Long enough to read two sentences. */
const MISSED_MEMBERS_TOAST_MS = 10_000;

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
 * The host decides who takes over, and a finished member does not. Those who did show their new assignment in the
 * panel, so this only speaks up for the picked members the host left out.
 */
function reportMissedMembers(picked: string[], before: TeamMembers, after: TeamMembers): void {
  const find = (roster: TeamMembers, id: string) => roster.find((member) => member.memberId === id);
  const missed = picked.filter((id) => (find(after, id)?.assigned ?? 0) <= (find(before, id)?.assigned ?? 0));
  if (missed.length === 0) return;
  const { language } = useAppStore.getState();
  const names = rosterNames(after, language);
  const finished: string[] = [];
  const unavailable: string[] = [];
  for (const id of missed) {
    const member = find(after, id);
    const name = names.get(id) ?? member?.explicitName;
    if (name) (member && FINISHED_STATUSES.has(member.status) ? finished : unavailable).push(name);
  }
  toast.warning(missedMembersNotice(language, {
    finished, unavailable, nobody: missed.length === picked.length, waiting: after.some((member) => member.assignable),
  }), undefined, MISSED_MEMBERS_TOAST_MS);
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
      ? { workbench: { runtimeInputMode: steerEnvelope.context.runtimeInput.mode } }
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
    if (before && after) reportMissedMembers(picked, before, after);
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
