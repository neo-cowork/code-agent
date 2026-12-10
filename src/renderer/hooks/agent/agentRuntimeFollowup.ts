// sendMessage 运行态辅助：busy/cancelling 判定、发送失败文案、durable-run 冷启动等待、
// 会话绑定与 cancel 收敛（从 useAgentIPC 抽出，纯函数搬移，无逻辑改动）。
import { CANCELLATION_TIMEOUTS } from '@shared/constants';
import type { ConversationEnvelopeContext, RuntimeInputMode } from '@shared/contract/conversationEnvelope';
import { useAppStore } from '../../stores/appStore';
import { useTaskStore, type SessionStatus as TaskSessionStatus } from '../../stores/taskStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useTerminalRunGuardStore } from '../../stores/terminalRunGuardStore';
import { environmentProtocolUnsupportedMessage } from '../../i18n/executionEnvironment';
import { rejectedRequestMessage } from '../../i18n/agentRunErrors';
import { httpFailureMessage, isSessionConflictFailure } from '../../utils/httpFailureMessage';
import { getServerReconnectingMessage } from '../../utils/serverConnectionMonitor';
import { getApiBaseUrl } from '../../api/transport';

export function isRuntimeBusyStatus(status: TaskSessionStatus | undefined): boolean {
  return status === 'running'
    || status === 'paused'
    || status === 'queued';
}

export function isRuntimeCancellingStatus(status: TaskSessionStatus | undefined): boolean {
  return status === 'cancelling';
}

export function getLatestNonMetaUserMessageId(
  messages: readonly { id: string; role: string; isMeta?: boolean }[],
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && !message.isMeta) {
      return message.id;
    }
  }
  return null;
}

export function markLatestUserMessageRunCancelled(
  cancelledAt: number,
  expectedSessionId?: string,
  targetMessageId?: string | null,
): void {
  const sessionStore = useSessionStore.getState();
  if (expectedSessionId && sessionStore.currentSessionId !== expectedSessionId) {
    return;
  }
  const latestUserId = targetMessageId !== undefined
    ? targetMessageId
    : getLatestNonMetaUserMessageId(sessionStore.messages);
  if (!latestUserId) return;
  const latestUser = sessionStore.messages.find(
    (message) => message.id === latestUserId && message.role === 'user' && !message.isMeta,
  );
  if (!latestUser) return;

  sessionStore.updateMessage(latestUser.id, {
    metadata: {
      ...latestUser.metadata,
      workbench: {
        ...latestUser.metadata?.workbench,
        runCancellation: {
          status: 'cancelled',
          cancelledAt,
          reason: 'user_cancelled',
        },
      },
    },
  });
}

export function getAgentSendFailureMessage(error: unknown): string {
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : '';
  const message = raw.trim();
  // ADR-081 协议版本闸：宿主只回稳定码，用户可见句子由 i18n 给，不透传原始报错。
  const language = useAppStore.getState().language;
  const protocolMessage = environmentProtocolUnsupportedMessage(error, language);
  if (protocolMessage) return protocolMessage;
  const rawBody = typeof error === 'object' && error !== null
    ? (error as { rawErrorBody?: unknown }).rawErrorBody
    : undefined;
  // 400/422（含 PROMPT_REQUIRED / PROJECT_SOURCE_TRUST）：气泡只给下一步提示，原始响应体 warn 留痕。
  const rejected = rejectedRequestMessage(error, language);
  if (rejected) {
    console.warn('[AgentSend] request rejected by host:', raw, rawBody ?? '');
    return rejected;
  }
  // 域通道（/api/interrupt 等）非 2xx：transport 已按 status/code 把 message 换成人话
  // （domainFailureMessage），直接用；否则会落到下面的通用句，丢掉「旧任务占着会话」这类可操作提示。
  // （按 transport 的 HTTP_<status> 码判，不 import DomainInvokeError：很多测试整块 mock 掉 ipcService。）
  const domainCode = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof domainCode === 'string' && (/^HTTP_\d+$/.test(domainCode) || isSessionConflictFailure(error)) && message) {
    console.warn('[AgentSend] domain http failure:', domainCode);
    return message;
  }
  // HTTP 状态级失败（transport 带 status 的 Error）：一句话人话，不加 Error: 前缀、
  // 不透传 message（可能是 HTML 错误页或内部报错文本）。
  if (typeof error === 'object' && error !== null) {
    const { status, code } = error as { status?: unknown; code?: unknown };
    if (typeof status === 'number') {
      // transport 挂的 rawErrorBody（原始响应体/HTML）只进 warn 诊断，不进气泡。
      console.warn('[AgentSend] http failure:', raw, rawBody ?? '');
      return httpFailureMessage({
        status,
        code: typeof code === 'string' ? code : undefined,
        language,
      });
    }
  }
  // 网络层/未知无状态失败：原始报错只进 warn 留痕；若已是连接监视器的重连提示句则直接采用（无 Error: 前缀），
  // 否则统一落回当前语言的通用重试句。
  const cause = error instanceof Error ? error.cause : undefined;
  console.warn('[AgentSend] send failure:', message || String(error), cause ?? '');
  const reconnectingMessage = getServerReconnectingMessage();
  if (message && message === reconnectingMessage) {
    return reconnectingMessage;
  }
  return httpFailureMessage({ status: 0, language });
}

export function getRuntimeInputMode(context?: ConversationEnvelopeContext): RuntimeInputMode {
  return context?.runtimeInput?.mode === 'redirect' ? 'redirect' : 'supplement';
}

/**
 * 「这个 session 还有一轮没收干净」——host 的 RunSessionConflictError 经 HTTP 出来是 409。
 *
 * 它不是失败：模型上一轮已经答完了（用户也看到了），只是 agent_complete 到流关闭之间
 * 还有几秒收尾，run 仍占着 session。撞上这几秒的消息应该排队等下一轮，而不是给用户
 * 弹一条发送失败——真机 2026-08-01：回复答完 3 秒后发下一条就撞上。
 */
export function isSessionBusyRunConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ((error as { status?: unknown }).status === 409) return true;
  const message = error instanceof Error ? error.message : '';
  return message.includes('already has active run');
}

const DURABLE_RUN_ROLLOUT_UNAVAILABLE = 'DURABLE_RUN_ROLLOUT_UNAVAILABLE';
const DURABLE_RUN_READY_TIMEOUT_MS = 90_000;
const DURABLE_RUN_READY_POLL_INTERVAL_MS = 1_000;

type DurableRunHealth = { durableRunReady?: unknown };

function isDurableRunHealth(value: unknown): value is DurableRunHealth {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function waitFor(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function isDurableRunRolloutUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const httpError = error as { status?: unknown; code?: unknown };
  return httpError.status === 503 && httpError.code === DURABLE_RUN_ROLLOUT_UNAVAILABLE;
}

export async function waitForDurableRunReady(): Promise<boolean> {
  const deadline = Date.now() + DURABLE_RUN_READY_TIMEOUT_MS;
  const healthUrl = `${getApiBaseUrl().replace(/\/+$/, '')}/api/health`;

  while (true) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), remainingMs);
    try {
      const response = await fetch(healthUrl, { cache: 'no-store', signal: controller.signal });
      if (response.ok) {
        const health = await response.json() as unknown;
        if (isDurableRunHealth(health) && health.durableRunReady === true) {
          return true;
        }
      }
    } catch {
      // The run endpoint just reported its cold-start gate. Keep polling until the bounded deadline.
    } finally {
      clearTimeout(abortTimer);
    }

    const nextWaitMs = Math.min(DURABLE_RUN_READY_POLL_INTERVAL_MS, deadline - Date.now());
    if (nextWaitMs <= 0) return false;
    await waitFor(nextWaitMs);
  }
}

/**
 * Resolve the session a send should bind to.
 * Awaits in-flight createSession so messages land on the new session the user just requested,
 * not the pre-create currentSessionId (cancel-chain B4 race).
 */
export async function resolveEffectiveSessionIdForSend(input: {
  envelopeSessionId?: string | null;
  getCurrentSessionId: () => string | null;
  getPendingSessionCreate: () => Promise<{ id: string } | null> | null;
  createFallbackSession: () => Promise<{ id: string } | null>;
  now?: () => number;
}): Promise<string> {
  const pendingCreate = input.getPendingSessionCreate();
  if (pendingCreate) {
    const created = await pendingCreate;
    if (input.envelopeSessionId) {
      return input.envelopeSessionId;
    }
    if (created) {
      return created.id;
    }
  }

  // A failed in-flight create leaves currentSessionId pointing at the session
  // visible before the user clicked New. Never silently send there: create a
  // fallback target instead. With no pending create, the current session is valid.
  let effectiveSessionId = input.envelopeSessionId
    ?? (pendingCreate ? null : input.getCurrentSessionId());
  if (!effectiveSessionId) {
    const created = await input.createFallbackSession();
    if (created) {
      effectiveSessionId = created.id;
    } else {
      const tempId = `web-session-${(input.now ?? Date.now)()}`;
      effectiveSessionId = tempId;
    }
  }
  return effectiveSessionId;
}

export interface CancelSettlementResponse {
  message?: string;
  code?: string;
  runId?: string;
  sessionId?: string;
}

export function isNoActiveRunCancelResponse(
  result: CancelSettlementResponse | undefined,
): boolean {
  if (!result) return false;
  if (result.message === 'Cancelled' || result.message === 'cancel_requested') {
    return false;
  }
  // Reject explicit non-NO_ACTIVE_RUN codes such as RUN_STILL_ACTIVE or RUN_TARGET_REQUIRED.
  if (result.code !== undefined && result.code !== 'NO_ACTIVE_RUN') {
    return false;
  }
  // Match coded/uncoded web `/api/cancel` responses ('No active agent to cancel')
  // and uncoded IPC/mock no-run responses ('No active run').
  return result.code === 'NO_ACTIVE_RUN'
    || result.message === 'No active agent to cancel'
    || result.message === 'No active run';
}

export interface InFlightAgentSendRecord {
  readonly sessionId: string;
  readonly generation: number;
  readonly clientMessageId: string;
  stopRequested: boolean;
  stopRequestedAt: number | null;
  cancellingHold: boolean;
  settledBeforeSendResolved: boolean;
  resolvedAt: number | null;
  stopSettledAt: number | null;
}

const IN_FLIGHT_SEND_PENDING_HOLD_MAX_MS = CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT;
const IN_FLIGHT_SEND_POST_RESOLVE_SETTLE_MS = CANCELLATION_TIMEOUTS.ROUTE_SETTLE_POLL * 10;
const IN_FLIGHT_SEND_POST_CANCEL_GUARD_MS = CANCELLATION_TIMEOUTS.ROUTE_SETTLE_POLL * 5;
const MAX_TRACKED_IN_FLIGHT_GENERATIONS = 64;

let nextInFlightSendGeneration = 0;
const inFlightSendsBySession = new Map<string, InFlightAgentSendRecord>();
const inFlightSendsByGeneration = new Map<number, InFlightAgentSendRecord>();
const inFlightSendWakeupsBySession = new Map<string, Set<() => void>>();
let teardownSendStopGuards: (() => void) | null = null;
let suppressingSendStopSync = false;

function deleteTrackedSendRecord(record: InFlightAgentSendRecord): void {
  inFlightSendsByGeneration.delete(record.generation);
  if (inFlightSendsBySession.get(record.sessionId)?.generation === record.generation) {
    inFlightSendsBySession.delete(record.sessionId);
  }
}

function notifyInFlightSendWakeups(sessionId: string): void {
  const listeners = inFlightSendWakeupsBySession.get(sessionId);
  if (!listeners || listeners.size === 0) return;
  inFlightSendWakeupsBySession.delete(sessionId);
  for (const wake of listeners) {
    wake();
  }
}

function hasAssistantContentAfterClientMessage(sessionId: string, clientMessageId: string): boolean {
  const sessionState = useSessionStore.getState();
  if (sessionState.currentSessionId !== sessionId) return false;
  const anchorIndex = sessionState.messages.findIndex((msg) => msg.id === clientMessageId);
  if (anchorIndex < 0) return false;
  for (let index = anchorIndex + 1; index < sessionState.messages.length; index += 1) {
    const candidate = sessionState.messages[index];
    if (candidate.role === 'assistant' && !candidate.metadata?.sendFailureCode && candidate.content) {
      return true;
    }
  }
  return false;
}

function maybeTeardownSendStopGuards(): void {
  if (!teardownSendStopGuards) return;
  const now = Date.now();
  for (const record of inFlightSendsBySession.values()) {
    if (!record.stopRequested) continue;
    if (record.stopSettledAt === null) return;
    if (now - record.stopSettledAt < IN_FLIGHT_SEND_POST_CANCEL_GUARD_MS) return;
  }
  const teardown = teardownSendStopGuards;
  teardownSendStopGuards = null;
  teardown();
}

function stripAbortedSendAssistantDrafts(record: InFlightAgentSendRecord): void {
  const { sessionId, clientMessageId } = record;
  const sessionState = useSessionStore.getState();
  if (sessionState.currentSessionId !== sessionId) return;
  const { messages } = sessionState;
  if (messages.length === 0) return;
  const latestUserId = getLatestNonMetaUserMessageId(messages);
  if (latestUserId !== null && latestUserId !== clientMessageId) {
    if (record.resolvedAt !== null) {
      deleteTrackedSendRecord(record);
    }
    maybeTeardownSendStopGuards();
    return;
  }
  const anchorIndex = messages.findIndex((msg) => msg.id === clientMessageId);
  if (anchorIndex < 0) return;
  let hasAbortedDraft = false;
  for (let index = anchorIndex + 1; index < messages.length; index += 1) {
    const candidate = messages[index];
    if (candidate.role === 'assistant' && !candidate.metadata?.sendFailureCode) {
      hasAbortedDraft = true;
      break;
    }
  }
  if (!hasAbortedDraft) return;
  sessionState.setMessages(
    messages.filter(
      (candidate, index) => index <= anchorIndex
        || candidate.role !== 'assistant'
        || Boolean(candidate.metadata?.sendFailureCode),
    ),
  );
}

function ensureSendStopGuards(): void {
  if (teardownSendStopGuards) return;
  const unsubSession = useSessionStore.subscribe(() => {
    if (suppressingSendStopSync) return;
    suppressingSendStopSync = true;
    try {
      const now = Date.now();
      for (const [, record] of [...inFlightSendsBySession.entries()]) {
        if (!record.stopRequested) continue;
        if (record.stopSettledAt !== null && now - record.stopSettledAt >= IN_FLIGHT_SEND_POST_CANCEL_GUARD_MS) {
          if (record.resolvedAt !== null && !record.settledBeforeSendResolved) {
            deleteTrackedSendRecord(record);
          }
          continue;
        }
        stripAbortedSendAssistantDrafts(record);
      }
      maybeTeardownSendStopGuards();
    } finally {
      suppressingSendStopSync = false;
    }
  });

  const unsubTerminal = useTerminalRunGuardStore.subscribe(() => {
    if (suppressingSendStopSync) return;
    suppressingSendStopSync = true;
    try {
      const now = Date.now();
      for (const [sessionId, record] of [...inFlightSendsBySession.entries()]) {
        if (!record.stopRequested || record.stopSettledAt === null) continue;
        if (now - record.stopSettledAt >= IN_FLIGHT_SEND_POST_CANCEL_GUARD_MS) {
          if (record.resolvedAt !== null && !record.settledBeforeSendResolved) {
            deleteTrackedSendRecord(record);
          }
          continue;
        }
        const sessionState = useSessionStore.getState();
        if (sessionState.currentSessionId === sessionId && sessionState.messages.length > 0) {
          const latestUserId = getLatestNonMetaUserMessageId(sessionState.messages);
          if (latestUserId !== null && latestUserId !== record.clientMessageId) {
            if (record.resolvedAt !== null) {
              deleteTrackedSendRecord(record);
            }
            continue;
          }
        }
        const guard = useTerminalRunGuardStore.getState();
        if (!guard.hasTerminal(sessionId)) {
          guard.markTerminal(sessionId, record.stopSettledAt);
          guard.markRunEndObserved(sessionId);
        }
      }
      maybeTeardownSendStopGuards();
    } finally {
      suppressingSendStopSync = false;
    }
  });

  const unsubTask = useTaskStore.subscribe(() => {
    if (suppressingSendStopSync) return;
    suppressingSendStopSync = true;
    try {
      const now = Date.now();
      for (const [sessionId, record] of [...inFlightSendsBySession.entries()]) {
        if (!record.cancellingHold || !hasActiveInFlightSendStop(sessionId, now)) continue;
        if (!useAppStore.getState().isSessionProcessing(sessionId)) continue;
        const currentState = useTaskStore.getState().sessionStates[sessionId];
        const currentStatus = currentState?.status;
        if (currentStatus !== 'cancelling' && currentStatus !== 'cancelled' && currentStatus !== 'error') {
          useTaskStore.getState().updateSessionState(sessionId, {
            ...currentState,
            status: 'cancelling',
          });
        }
      }
    } finally {
      suppressingSendStopSync = false;
    }
  });

  teardownSendStopGuards = () => {
    unsubSession();
    unsubTerminal();
    unsubTask();
  };
}

export function beginInFlightAgentSend(
  sessionId: string,
  clientMessageId: string,
  inheritStopRequested = false,
): InFlightAgentSendRecord {
  nextInFlightSendGeneration += 1;
  const now = Date.now();
  const previous = inFlightSendsBySession.get(sessionId);
  if (previous && previous.resolvedAt !== null) {
    inFlightSendsByGeneration.delete(previous.generation);
  }
  const record: InFlightAgentSendRecord = {
    sessionId,
    generation: nextInFlightSendGeneration,
    clientMessageId,
    stopRequested: inheritStopRequested,
    stopRequestedAt: inheritStopRequested ? now : null,
    cancellingHold: inheritStopRequested,
    settledBeforeSendResolved: false,
    resolvedAt: null,
    stopSettledAt: null,
  };
  inFlightSendsBySession.set(sessionId, record);
  inFlightSendsByGeneration.set(record.generation, record);
  while (inFlightSendsByGeneration.size > MAX_TRACKED_IN_FLIGHT_GENERATIONS) {
    const oldestKey = inFlightSendsByGeneration.keys().next().value;
    if (oldestKey === undefined) break;
    inFlightSendsByGeneration.delete(oldestKey);
  }
  if (inheritStopRequested) {
    ensureSendStopGuards();
  } else {
    maybeTeardownSendStopGuards();
  }
  return record;
}

export function latchInFlightAgentSendStop(sessionId: string): InFlightAgentSendRecord | null {
  const record = inFlightSendsBySession.get(sessionId);
  if (!record) return null;
  if (record.stopRequested) {
    if (record.stopSettledAt === null) {
      record.cancellingHold = true;
    }
    return record;
  }
  const now = Date.now();
  const withinPostResolveSettle = record.resolvedAt !== null
    && record.stopSettledAt === null
    && now - record.resolvedAt < IN_FLIGHT_SEND_POST_RESOLVE_SETTLE_MS
    && useAppStore.getState().isSessionProcessing(sessionId)
    && !hasAssistantContentAfterClientMessage(sessionId, record.clientMessageId);
  if (record.resolvedAt === null || withinPostResolveSettle) {
    record.stopRequested = true;
    record.stopRequestedAt = now;
    record.cancellingHold = true;
    ensureSendStopGuards();
    stripAbortedSendAssistantDrafts(record);
    return record;
  }
  return null;
}

export function releaseInFlightAgentSendCancellingHold(sessionId: string, generation?: number): void {
  const record = generation !== undefined
    ? inFlightSendsByGeneration.get(generation)
    : inFlightSendsBySession.get(sessionId);
  if (record?.sessionId !== sessionId) return;
  record.cancellingHold = false;
}

export function isInFlightSendStopCancellationActive(sessionId: string, now = Date.now()): boolean {
  const record = inFlightSendsBySession.get(sessionId);
  if (!record?.cancellingHold || !hasActiveInFlightSendStop(sessionId, now)) {
    return false;
  }
  const currentStatus = useTaskStore.getState().sessionStates[sessionId]?.status;
  if (currentStatus === 'cancelled' || currentStatus === 'error') {
    return false;
  }
  if (record.resolvedAt !== null && !useAppStore.getState().isSessionProcessing(sessionId)) {
    return false;
  }
  return true;
}

export function hasActiveInFlightSendStop(sessionId: string, now = Date.now()): boolean {
  const record = inFlightSendsBySession.get(sessionId);
  if (!record?.stopRequested || record.stopSettledAt !== null) {
    return false;
  }
  if (record.resolvedAt === null) {
    const latchedAt = record.stopRequestedAt ?? now;
    return now - latchedAt < IN_FLIGHT_SEND_PENDING_HOLD_MAX_MS;
  }
  return now - record.resolvedAt < IN_FLIGHT_SEND_POST_RESOLVE_SETTLE_MS;
}

export function completeInFlightAgentSend(sessionId: string, generation: number): boolean {
  const record = inFlightSendsByGeneration.get(generation) ?? inFlightSendsBySession.get(sessionId);
  if (record?.generation !== generation || record.sessionId !== sessionId) {
    return false;
  }
  record.resolvedAt = Date.now();
  if (!record.stopRequested) {
    if (inFlightSendsBySession.get(sessionId)?.generation !== generation) {
      inFlightSendsByGeneration.delete(generation);
    }
    notifyInFlightSendWakeups(sessionId);
    return false;
  }
  if (record.settledBeforeSendResolved) {
    record.settledBeforeSendResolved = false;
    record.stopSettledAt = null;
    record.cancellingHold = true;
    inFlightSendsBySession.set(sessionId, record);
    ensureSendStopGuards();
  }
  notifyInFlightSendWakeups(sessionId);
  return record.stopSettledAt === null;
}

export function clearInFlightAgentSend(sessionId: string, generation?: number): void {
  const record = generation !== undefined
    ? inFlightSendsByGeneration.get(generation)
    : inFlightSendsBySession.get(sessionId);
  if (record?.sessionId !== sessionId) return;
  deleteTrackedSendRecord(record);
  notifyInFlightSendWakeups(sessionId);
  maybeTeardownSendStopGuards();
}

export function markInFlightAgentSendStopSettled(
  sessionId: string,
  generation?: number,
  settledAt = Date.now(),
): void {
  const record = generation !== undefined
    ? inFlightSendsByGeneration.get(generation)
    : inFlightSendsBySession.get(sessionId);
  if (!record?.stopRequested || record.sessionId !== sessionId) return;
  record.cancellingHold = false;
  record.settledBeforeSendResolved = record.resolvedAt === null;
  record.stopSettledAt = settledAt;
  ensureSendStopGuards();
  stripAbortedSendAssistantDrafts(record);
  if (record.settledBeforeSendResolved) {
    return;
  }
  const cleanupTimer = setTimeout(() => {
    const current = inFlightSendsByGeneration.get(record.generation);
    if (
      current?.stopSettledAt != null
      && current.resolvedAt !== null
      && !current.settledBeforeSendResolved
    ) {
      deleteTrackedSendRecord(current);
      maybeTeardownSendStopGuards();
    }
  }, IN_FLIGHT_SEND_POST_CANCEL_GUARD_MS);
  if (typeof cleanupTimer === 'object' && cleanupTimer !== null && 'unref' in cleanupTimer && typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }
}

export function waitForCancelRetryPoll(sessionId: string, fallbackMs = 250): Promise<void> {
  const delayMs = hasActiveInFlightSendStop(sessionId)
    ? CANCELLATION_TIMEOUTS.ROUTE_SETTLE_POLL
    : fallbackMs;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const bucket = inFlightSendWakeupsBySession.get(sessionId);
      bucket?.delete(finish);
      if (bucket?.size === 0) {
        inFlightSendWakeupsBySession.delete(sessionId);
      }
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    const bucket = inFlightSendWakeupsBySession.get(sessionId) ?? new Set<() => void>();
    bucket.add(finish);
    inFlightSendWakeupsBySession.set(sessionId, bucket);
  });
}

/**
 * Keep re-delivering a 202 cancel request (or retrying a no-active-run response
 * while an in-flight send generation has a latched stop intent) until either the
 * route confirms the run settled or a terminal SSE event converged renderer state.
 */
export async function requestCancelUntilSettled(input: {
  sessionId: string;
  runId?: string;
  onRunId?: (runId: string) => void;
  requestCancel: (selector: { runId?: string; sessionId?: string }) => Promise<CancelSettlementResponse | undefined>;
  isCancellationActive: () => boolean;
  wait: () => Promise<void>;
}): Promise<boolean> {
  const initialLatched = latchInFlightAgentSendStop(input.sessionId);
  let selector: { runId?: string; sessionId?: string } = {
    sessionId: input.sessionId,
    ...(input.runId ? { runId: input.runId } : {}),
  };

  while (true) {
    const result = await input.requestCancel(selector);
    if (isNoActiveRunCancelResponse(result)) {
      if (!input.isCancellationActive()) {
        return false;
      }
      if (initialLatched && inFlightSendsBySession.get(input.sessionId)?.generation !== initialLatched.generation) {
        return false;
      }
      if (!hasActiveInFlightSendStop(input.sessionId)) {
        return true;
      }
      const heldGeneration = initialLatched?.generation ?? inFlightSendsBySession.get(input.sessionId)?.generation;
      await input.wait();
      if (!input.isCancellationActive()) {
        return false;
      }
      if (heldGeneration !== undefined && inFlightSendsBySession.get(input.sessionId)?.generation !== heldGeneration) {
        return false;
      }
      continue;
    }

    if (result?.message !== 'cancel_requested') {
      return true;
    }

    // Retrying by session could cancel a follow-up run that starts after the
    // original one settles. A3 responses include runId so retries stay fenced.
    if (!result.runId) {
      return false;
    }
    input.onRunId?.(result.runId);
    selector = {
      runId: result.runId,
      sessionId: result.sessionId ?? input.sessionId,
    };

    await input.wait();
    if (!input.isCancellationActive()) {
      return false;
    }
  }
}
