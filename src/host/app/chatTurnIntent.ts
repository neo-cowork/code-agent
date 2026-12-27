import type { JevSystemOneCall } from '../../shared/constants/jevQuestions';
import { CHAT_QUESTIONS } from '../../shared/constants/jevTurnQuestions';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import { isBackgroundWakeMessage } from '../agent/runtime/backgroundWakeMessage';
import type { NativeConnectorIntentInput } from '../connectors/nativeConnectorIntent';
import { readTurnSignals } from '../model/jevTurnSignals';

export type ChatSignals = Partial<Record<keyof typeof CHAT_QUESTIONS, boolean>>;

export async function judgeChatTurn(
  prompt: string, history?: NativeConnectorIntentInput['priorMessages'], call?: JevSystemOneCall,
): Promise<ChatSignals> {
  if (prompt.trimStart().startsWith('/') || isBackgroundWakeMessage({ content: prompt })) return {};
  const current = extractUserRequest(prompt).trim();
  const prior = history?.findLast(m => m.role === 'user' && !m.isMeta && m.visibility !== 'rewound');
  const previous = prior && !prior.metadata?.relayedInput && !prior.metadata?.automation && !prior.metadata?.memoryTainted
    && (!prior.source || prior.source === 'user') && !isBackgroundWakeMessage(prior)
    ? extractUserRequest(prior.content).trim() : undefined;
  const result = await readTurnSignals('user', current, CHAT_QUESTIONS, call, previous);
  if (result.roleDesign) {
    return { ...result, schedule: false, create: false, inventory: false, calendar: false, reminders: false, mail: false, proactive: false };
  }
  if (result.oneReminder && result.reminders && !result.create) result.calendar = false;
  if (result.schedule === false && result.create === true) {
    delete result.create;
    delete result.schedule;
  }
  return result;
}

/** Resolve the draft, listing and delegation hints together. Creating an
 * automation needs both schemas, inspecting one never implies creation. */
export function scheduleHints(signals: ChatSignals | undefined, fallback: {
  schedule: () => boolean;
  inventory: () => boolean;
  create: () => boolean;
}) {
  const schedule = signals?.schedule ?? fallback.schedule();
  return {
    schedule,
    inventory: schedule || (signals?.inventory ?? fallback.inventory()),
    create: schedule && (signals?.create ?? fallback.create()),
  };
}
