import type { SteerOrQueueOutcome } from '@shared/contract/appService';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { getSwarmRunScopeKey, parseScopedSwarmAgentId, type SwarmRunScope } from '@shared/contract/swarm';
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

/** The rosters of the Teams the picked members belong to. Undefined when there are none, or one cannot be read. */
async function readTeamRosters(sessionId: string | undefined, picked: string[]): Promise<TeamMembers[] | undefined> {
  const scopes = new Map<string, SwarmRunScope>();
  for (const id of picked) {
    const scope = parseScopedSwarmAgentId(id)?.scope;
    if (scope && scope.sessionId === sessionId) scopes.set(getSwarmRunScopeKey(scope), scope);
  }
  try {
    const pages = await Promise.all([...scopes.values()].map((scope) => ipcService.invoke(IPC_CHANNELS.SWARM_GET_TEAM_RECORD, scope)));
    const rosters = pages.flatMap(({ members }) => members ? [members] : []);
    return rosters.length ? rosters : undefined;
  } catch (error) {
    logger.warn('Team roster unavailable, cannot tell who took over', { message: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/**
 * The host decides who takes over, and a finished member does not. Those who did show their new assignment in the
 * panel, so this only speaks up for the picked members the host left out.
 */
function reportMissedMembers(picked: string[], before: TeamMembers[], after: TeamMembers[]): void {
  const assigned = (rosters: TeamMembers[], id: string) => rosters.flat().find((member) => member.memberId === id)?.assigned ?? 0;
  const missed = picked.filter((id) => assigned(after, id) <= assigned(before, id));
  if (missed.length === 0) return;
  const { language } = useAppStore.getState();
  // The host gives a redirect to one Team. Names are numbered per Team, so nobody outside it is named.
  const team = after.find((roster) => roster.some(({ memberId }) => picked.includes(memberId) && !missed.includes(memberId))) ?? after[0];
  const names = rosterNames(team, language);
  const finished: string[] = [];
  const unavailable: string[] = [];
  let unresolved = false;
  for (const id of missed) {
    const member = team.find(({ memberId }) => memberId === id);
    const name = names.get(id) ?? member?.explicitName;
    if (name) (member && FINISHED_STATUSES.has(member.status) ? finished : unavailable).push(name);
    else unresolved = true;
  }
  toast.warning(missedMembersNotice(language, {
    finished, unavailable, unresolved, nobody: missed.length === picked.length, waiting: team.some((member) => member.assignable),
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

  const before = await readTeamRosters(steerEnvelope.sessionId, picked);
  try {
    const outcome = await ipcService.invokeDomain<SteerOrQueueOutcome>(
      IPC_DOMAINS.AGENT,
      'interrupt',
      steerEnvelope,
    );
    if (outcome.outcome === 'queued' && addedOptimisticMessage) {
      removeOptimisticMessage(clientMessageId);
    }
    const after = before && outcome.outcome === 'steered' ? await readTeamRosters(steerEnvelope.sessionId, picked) : undefined;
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
