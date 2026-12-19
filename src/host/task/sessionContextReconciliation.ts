import type { Message } from '../../shared/contract';
import { applyInferenceBoundary } from '../context/inferenceHistory';

function isInferenceHistoryMessage(message: Message): boolean {
  return !message.isMeta && message.visibility !== 'rewound';
}

/**
 * Merge rows persisted by another entry point into live inference history.
 * The newest shared stable message id is the compaction/truncation boundary:
 * rows before it are already represented in the live transcript and must not
 * be resurrected; only the ordered suffix after it can be new input.
 */
function mergePersistedInferenceSuffix(
  liveInput: Message[],
  persistedInput: Message[],
): Message[] | null {
  const persistedMessages = persistedInput.filter(isInferenceHistoryMessage);
  if (persistedMessages.length === 0) return null;
  if (liveInput.length === 0) return persistedMessages;
  const liveMessages = liveInput.filter(isInferenceHistoryMessage);
  if (liveMessages.length === 0) return null;

  const persistedPositions = new Map<string, number>();
  persistedMessages.forEach((message, index) => persistedPositions.set(message.id, index));
  let newestSharedPosition = -1;
  for (const message of liveMessages) {
    const position = persistedPositions.get(message.id);
    if (position !== undefined && position > newestSharedPosition) newestSharedPosition = position;
  }
  if (newestSharedPosition === -1) return null;

  const liveIds = new Set(liveMessages.map((message) => message.id));
  const additions = persistedMessages.slice(newestSharedPosition + 1)
    .filter((message) => !liveIds.has(message.id));
  if (additions.length === 0) return null;
  return [...liveInput, ...additions];
}

interface InferenceHistoryStore {
  getMessages(): Message[];
  setMessages(messages: Message[]): void;
  isProcessing(): boolean;
}

export interface SessionContextHydrationState {
  status?: string;
  hasActivePrimaryRun: boolean;
  orchestrator?: InferenceHistoryStore;
}

export function canHydrateSessionContext(
  state: SessionContextHydrationState,
  options?: { treatQueuedAsIdle?: boolean },
): boolean {
  // treatQueuedAsIdle（loadSession 视角）：排队中的 run 还没开跑、没有活历史可毁，
  // 打开会话照旧灌历史，排队任务随后照常用到它；预启动预约方（neoTag）不带此选项，维持拒绝。
  if (state.status === 'running' || state.status === 'paused' || state.status === 'cancelling'
    || (state.status === 'queued' && !options?.treatQueuedAsIdle)
    || state.hasActivePrimaryRun) {
    return false;
  }
  // cron/automation 会话不在 sessionStates：resident orchestrator 正在跑同样算活跑（与 foregroundWake 的 isProcessing 门同信号）。
  return state.orchestrator?.isProcessing() !== true;
}

export function reconcileSessionContextIfIdle(
  state: SessionContextHydrationState,
  messages: Message[],
): boolean {
  if (!canHydrateSessionContext(state)) return false;
  if (!state.orchestrator) return false;
  const merged = mergePersistedInferenceSuffix(state.orchestrator.getMessages(), messages);
  if (!merged) return true;
  // Rows persisted elsewhere can carry a compaction boundary the resident history has not
  // seen: honour it the way a cold load does, and leave everything else it keeps alone.
  state.orchestrator.setMessages(applyInferenceBoundary(merged));
  return true;
}
