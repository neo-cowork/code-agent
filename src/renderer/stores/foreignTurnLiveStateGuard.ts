import type { Message } from '@shared/contract';
import type { SessionStatusUpdateEvent } from '@shared/ipc';
import { isSessionTurnActiveNow } from '../hooks/useSessionTurnActive';
import {
  isRecord,
  isTurnNeutralMessage,
  normalizeTurnIdPayload,
  normalizeUserMessagePayload,
} from '../hooks/agent/effects/streamEventNormalizers';
import { streamInterruptionReasonFromContent } from '../utils/streamInterruptionPresentation';
import { isStreamRecoveryMessage } from '../utils/streamRecoveryMessage';
import { useAppStore } from './appStore';
import { useSessionStore } from './sessionStore';
import { useTerminalRunGuardStore } from './terminalRunGuardStore';

/**
 * 这些 agent 事件不构成「宿主已在跑可见新轮次」的证据：
 * - 终态由各自分支负责把运行态放下，抢先点亮会让刚结束的轮次又闪一下运行中；
 * - 台账推送只改任务行，不是回合还在跑；
 * - 接管信号和电脑/浏览器操作记录来自后台任务，前台一轮可能早已结束；
 * - task_start 早于用户消息落库与 turn_start，不含新轮次气泡或草稿，在同会话另一标签页上
 *   提前点亮会把上一轮已完成的回复误标成生成中。
 */
const LIVE_STATE_NEUTRAL_AGENT_EVENTS: ReadonlySet<string> = new Set([
  'agent_complete',
  'agent_cancelled',
  'subagent_run_end',
  'error',
  'input_redirected',
  'background_task_ledger_changed',
  'cua_takeover',
  'surface_execution',
  'task_start',
  'task_complete', 'turn_end', 'stream_end', 'combo_skill_suggestion', 'suggestions_update', 'schedule_draft_requested',
]);

const DEFERRED_RUNNING_RUNTIME_TTL_MS = 30_000;

interface DeferredRunningRuntimeSlot {
  sessionId: string;
  event: SessionStatusUpdateEvent;
  recordedAt: number;
}

let deferredRunningRuntimeSlot: DeferredRunningRuntimeSlot | null = null;

function isEmptyAssistantDraft(message: Message): boolean {
  if (message.role !== 'assistant') return false;
  return !message.content?.trim()
    && !message.reasoning?.trim()
    && !message.thinking?.trim()
    && !(message.toolCalls && message.toolCalls.length > 0)
    && !message.metadata?.agentError
    && !message.metadata?.envAssist;
}

function messagesEndWithCompletedAssistantTurn(messages: readonly Message[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const msg = messages[index];
    if (msg.visibility === 'rewound' || msg.role === 'tool') continue;
    if (msg.isMeta && !msg.metadata?.voiceDispatch) continue;
    if (msg.role === 'system') continue;
    // 空助手草稿不产生可见节点（useTurnProjection 跳过空草稿）；继续向前检查其前是否有新 user 边界。
    if (isEmptyAssistantDraft(msg)) continue;
    if (msg.role !== 'assistant') return false;
    if (
      isStreamRecoveryMessage(msg)
      || Boolean(msg.metadata?.streamInterruptionReason)
      || Boolean(streamInterruptionReasonFromContent(msg.content))
    ) {
      return false;
    }
    if (msg.toolCalls?.some((toolCall) => toolCall.result === undefined)) {
      return false;
    }
    return true;
  }
  return false;
}

function isMetaTurnStartEvent(event: { type: string; data?: unknown }): boolean {
  return event.type === 'turn_start' && normalizeTurnIdPayload(event.data).isMeta === true;
}

/**
 * 当前标签页正停在一个空闲会话上、且屏幕末尾仍是上一轮已完成的助手回复（非待继续停靠）时，
 * 另一连接刚起跑发来的裸 running 信号（尚无可见新用户消息或非空新回复节点）不得抢先点亮本页运行态——
 * 否则旧完成回复会被误标成流式生成中、输入栏在无在途新轮次时亮出停止按钮。
 */
export function openSessionAwaitingForeignNewTurn(
  sessionId: string,
  incomingUpdates?: { durableResume?: { mode?: string; canContinue?: boolean } },
): boolean {
  const sessionState = useSessionStore.getState();
  if (sessionState.currentSessionId !== sessionId) {
    return false;
  }
  if (isSessionTurnActiveNow(sessionId)) {
    return false;
  }
  const currentSession = sessionState.sessions.find((session) => session.id === sessionId);
  const resume = incomingUpdates?.durableResume ?? currentSession?.durableResume;
  if (resume?.mode === 'continue' && resume.canContinue) {
    return false;
  }
  return messagesEndWithCompletedAssistantTurn(sessionState.messages);
}

/** 单槽暂存当前打开会话在新轮次到达前的 running 状态，会话切换或超时即清，不跨会话累积。 */
export function rememberDeferredRunningRuntime(event: SessionStatusUpdateEvent): void {
  deferredRunningRuntimeSlot = {
    sessionId: event.sessionId,
    event,
    recordedAt: Date.now(),
  };
}

export function clearDeferredRunningRuntime(sessionId?: string): void {
  if (!deferredRunningRuntimeSlot) return;
  if (sessionId === undefined || deferredRunningRuntimeSlot.sessionId === sessionId) {
    deferredRunningRuntimeSlot = null;
  }
}

export function flushDeferredRunningRuntime(sessionId: string): void {
  const slot = deferredRunningRuntimeSlot;
  if (slot?.sessionId !== sessionId) return;
  deferredRunningRuntimeSlot = null;
  if (Date.now() - slot.recordedAt > DEFERRED_RUNNING_RUNTIME_TTL_MS) return;
  useSessionStore.getState().updateSessionRuntime(slot.event);
}

export type TurnSignalReason = 'reset' | (string & {});

export interface TurnCompletionSignal {
  type?: string;
  reason?: TurnSignalReason;
  status?: string;
  generating?: boolean;
  data?: unknown;
}

/**
 * Distinguishes reset/unstuck synchronization broadcasts from genuine turn
 * completion transitions (Alma PM-012).
 */
export function isResetBroadcast(event: TurnCompletionSignal | null | undefined): boolean {
  if (!event) return false;
  if (event.reason === 'reset') return true;
  return isRecord(event.data) && event.data.reason === 'reset';
}

/**
 * Consumers must gate completion-only side effects (retry cleanup, pin release,
 * placeholder teardown, terminal reconciliation) on this returning true.
 * Reset broadcasts still sync running flags so stale STOP indicators unstick.
 */
export function isTurnCompletionTransition(event: TurnCompletionSignal | null | undefined): boolean {
  if (!event) return false;
  if (isResetBroadcast(event)) return false;
  if (event.generating === true) return false;
  if (event.status === 'running') return false;
  if (event.type === 'turn_start' || event.type === 'task_start') return false;
  return true;
}

/** turn_start 或镜像到达的可见新用户消息，都是新 run 开始并解除终态粘滞的权威信号。 */
export function isNewTurnRearmAgentEvent(event: { type: string; data?: unknown }): boolean {
  if (event.type === 'turn_start') return true;
  return event.type === 'message'
    && !isTurnNeutralMessage(event.data)
    && normalizeUserMessagePayload(event.data) !== null;
}

export function shouldLightSessionFromAgentEvent(
  event: { type: string; data?: unknown },
  eventSessionId: string | null | undefined,
): eventSessionId is string {
  if (!eventSessionId) return false;
  const outsideTurnEvent = (
    event.type === 'permission_request'
    && isRecord(event.data)
    && event.data.outsideAgentTurn === true
  ) || (event.type === 'message' && isTurnNeutralMessage(event.data));
  if (outsideTurnEvent || LIVE_STATE_NEUTRAL_AGENT_EVENTS.has(event.type)) {
    return false;
  }
  if (useTerminalRunGuardStore.getState().hasTerminal(eventSessionId)) {
    return false;
  }
  if (useAppStore.getState().isSessionProcessing(eventSessionId)) {
    return false;
  }
  // 隐藏轮（historyVisibility:'meta'，如批准计划 hiddenPlanTurn / /loop）天然不落可见用户气泡与空草稿，
  // 收到 isMeta turn_start 时立即放行点亮运行态与停止键，保持与 origin/main 一致。
  if (!isMetaTurnStartEvent(event) && openSessionAwaitingForeignNewTurn(eventSessionId)) {
    return false;
  }
  return true;
}
