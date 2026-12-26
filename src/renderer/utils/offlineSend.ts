// ============================================================================
// offlineSend — 离线发送识别、一次性自动重放保护与跨层信号
// ============================================================================
// Surface A（无气泡、草稿回滚）与 Surface B（失败气泡 + failedSendOutbox）
// 共用同一套「只因后台不可达而失败」判据和「恢复后自动重放一次」护栏。
// ============================================================================

import type { Message, MessageAttachment } from '@shared/contract';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { IPC_DOMAINS } from '@shared/ipc';
import { isImageAttachmentMissingData } from '@shared/utils/messageAttachments';
import { MAX_FILE_SIZE } from '../components/features/chat/ChatInput/utils';
import ipcService from '../services/ipcService';
import { clearFailedSend } from '../stores/failedSendOutbox';
import { useServerConnectionStore } from '../stores/serverConnectionStore';
import { useSessionStore } from '../stores/sessionStore';
import { captureOfflineSendRecovery } from './offlineSendOnline';
import { isWebMode } from './platform';
import { getServerReconnectingMessage } from './serverConnectionMonitor';

export const OFFLINE_SEND_PENDING_CODE = 'SEND_OFFLINE_PENDING';
export const OFFLINE_SEND_FAILED_CODE = 'SEND_OFFLINE_FAILED';
export const OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE = 'SEND_OFFLINE_ATTACHMENT_UNAVAILABLE';
/** 超过该窗口的离线挂起消息不再自动重放，避免久置/重开应用后静默执行过时指令。 */
export const OFFLINE_AUTO_REPLAY_MAX_AGE_MS = 10 * 60 * 1000;

export type OfflineAutoReplaySurface = 'composer' | 'outbox';

const NETWORK_TYPE_ERROR_RE = /failed to fetch|load failed|networkerror|fetch failed/i;

// 回环服务即使断网也能返回模型配置。只暂存普通附件，避免重放仅重建正文和附件时丢失目标、引用或指定角色。
export function shouldHoldOfflineWebAttachment(envelope: ConversationEnvelope): boolean {
  if (!envelope.attachments?.length || !isWebMode() || navigator.onLine !== false) return false;
  if (envelope.options || envelope.expectedTurnId) return false;
  if (envelope.searchEnabled === false || envelope.thinkingEnabled === false || envelope.effortLevel) return false;
  const context = envelope.context ?? {};
  return Object.entries(context).every(([key, value]) => {
    if (value == null || key === 'workingDirectory') return true;
    if (key === 'routing') return context.routing?.mode === 'auto' && !context.routing.targetAgentIds?.length;
    if (key === 'turnCapabilityScopeMode') return value === 'auto';
    return false;
  });
}

export function offlinePreflightError(): Error {
  return Object.assign(new Error('Network unavailable at send preflight'), { code: 'NETWORK_ERROR' });
}

function safeServerReconnectingMessage(): string | null {
  try {
    return getServerReconnectingMessage() || null;
  } catch {
    return null;
  }
}

/** 识别真正的「连不上 Neo 后台」传输故障（不含 HTTP 4xx/5xx 业务错误或普通 Error）。 */
export function isOfflineTransportError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; status?: unknown; message?: unknown };
  if (typeof record.status === 'number') return false;
  if (record.code === 'NETWORK_ERROR') return true;
  if (error instanceof Error) {
    const msg = error.message.trim();
    const reconnectingMessage = safeServerReconnectingMessage();
    if (msg && reconnectingMessage && msg === reconnectingMessage) return true;
    if (error instanceof TypeError && NETWORK_TYPE_ERROR_RE.test(msg)) return true;
  }
  return false;
}

// Surface A 预检返回 false 时记下「这一次是离线导致的」，供 useChatInputSubmit 区分离线与普通拦截。
const lastOfflineSendFailures = new Set<string>();
const LAST_OFFLINE_ANY_KEY = '__any__';

export function markLastSendOfflineFailure(clientMessageId?: string): void {
  lastOfflineSendFailures.add(clientMessageId || LAST_OFFLINE_ANY_KEY);
}

export function consumeLastSendOfflineFailure(clientMessageId?: string): boolean {
  if (clientMessageId && lastOfflineSendFailures.delete(clientMessageId)) {
    lastOfflineSendFailures.delete(LAST_OFFLINE_ANY_KEY);
    return true;
  }
  return lastOfflineSendFailures.delete(LAST_OFFLINE_ANY_KEY);
}

// 自动重放在途表：同页期间标记正在重放的 clientMessageId，既给卡片显示「正在发送…」，
// 也防止自动重放失败后再次自我武装成死循环。
const activeAutoReplays = new Map<string, OfflineAutoReplaySurface>();
const replayListeners = new Set<() => void>();

function notifyReplayListeners(): void {
  replayListeners.forEach((listener) => listener());
}

export function markOfflineAutoReplayAttempt(
  clientMessageId: string,
  surface: OfflineAutoReplaySurface,
): void {
  activeAutoReplays.set(clientMessageId, surface);
  notifyReplayListeners();
}

export function getOfflineAutoReplaySurface(
  clientMessageId: string,
): OfflineAutoReplaySurface | null {
  return activeAutoReplays.get(clientMessageId) ?? null;
}

export function finishOfflineAutoReplayAttempt(clientMessageId: string): void {
  if (activeAutoReplays.delete(clientMessageId)) {
    notifyReplayListeners();
  }
}

export function isOfflineAutoReplayingId(clientMessageId?: string): boolean {
  return Boolean(clientMessageId && activeAutoReplays.has(clientMessageId));
}

export function subscribeOfflineAutoReplaying(listener: () => void): () => void {
  replayListeners.add(listener);
  return () => {
    replayListeners.delete(listener);
  };
}

// Same-page recovery signals captured at failure. A reload starts with an empty map.
const outboxFailureRevisions = new Map<string, ReturnType<typeof captureOfflineSendRecovery>>();

function outboxKey(sessionId: string, clientMessageId: string): string {
  return `${sessionId}:${clientMessageId}`;
}

export function getOfflineOutboxFailureRevision(
  sessionId: string,
  clientMessageId: string,
) {
  return outboxFailureRevisions.get(outboxKey(sessionId, clientMessageId));
}

export function clearOfflineOutboxFailureRevision(
  sessionId: string,
  clientMessageId: string,
): void {
  outboxFailureRevisions.delete(outboxKey(sessionId, clientMessageId));
}

function hasSendFailureCode(message: Message): boolean {
  return typeof message.metadata?.sendFailureCode === 'string' && message.metadata.sendFailureCode.length > 0;
}

/** 发送成功（或同一条用户消息再次产出新错误卡）后移除同一 clientMessageId 遗留的发送失败提示卡（含离线卡与 SEND_REJECTED 等通用失败卡）。 */
export function stripStaleOfflineErrorMessages(messages: Message[], clientMessageId: string): Message[] {
  return messages.filter((message) => !(
    message.role === 'assistant'
    && message.metadata?.retryClientMessageId === clientMessageId
    && hasSendFailureCode(message)
  ));
}

/** 同一 clientMessageId 重发被接受后，同步清理 outbox、重放票据与时间线上遗留的发送失败提示卡。 */
export function clearResolvedSendFailure(sessionId: string | undefined, clientMessageId: string): void {
  if (sessionId) {
    clearFailedSend(sessionId, clientMessageId);
    clearOfflineOutboxFailureRevision(sessionId, clientMessageId);
    clearOfflineOutboxAutoSendTicket(sessionId, clientMessageId);
  }
  const store = useSessionStore.getState();
  if (!sessionId || store.currentSessionId === sessionId) {
    const cleaned = stripStaleOfflineErrorMessages(store.messages, clientMessageId);
    if (cleaned.length !== store.messages.length) {
      store.setMessages(cleaned);
    }
  }
}

function exceedsAttachmentLimit(attachment: MessageAttachment, size: number): boolean {
  // Match the uploader's path-backed PDF exception. Folders have their own upload limits.
  return attachment.category !== 'folder'
    && !(attachment.category === 'pdf' && attachment.path)
    && size > MAX_FILE_SIZE;
}

export function isOfflineAttachmentUnusable(attachment: MessageAttachment): boolean {
  return isImageAttachmentMissingData(attachment) || exceedsAttachmentLimit(attachment, attachment.size);
}

type OfflineAttachmentUsability = 'usable' | 'unusable' | 'offline';

export async function areOfflineAttachmentsUsable(
  attachments: MessageAttachment[],
): Promise<OfflineAttachmentUsability> {
  if (attachments.some(isOfflineAttachmentUnusable)) return 'unusable';
  const results = await Promise.all(attachments.map(async (attachment): Promise<OfflineAttachmentUsability> => {
    if (!attachment.path) return 'usable';
    try {
      const metadata = await ipcService.invokeDomain<{ size: number }>(
        IPC_DOMAINS.WORKSPACE, 'getFileMetadata', { filePath: attachment.path },
      );
      return metadata && !exceedsAttachmentLimit(attachment, metadata.size) ? 'usable' : 'unusable';
    } catch (error) {
      return isOfflineTransportError(error) ? 'offline' : 'unusable';
    }
  }));
  if (results.includes('unusable')) return 'unusable';
  if (results.includes('offline')) return 'offline';
  return 'usable';
}

/** 判定 sendMessage 失败时是否归入离线等待卡或自动重放失败卡。 */
export function resolveOfflineSendFailureCode(params: {
  error: unknown;
  attachments?: MessageAttachment[];
  replaySurface: OfflineAutoReplaySurface | null;
  fallbackCode: string;
}): string {
  const { error, attachments, replaySurface, fallbackCode } = params;
  if (error instanceof Error && 'code' in error && error.code === OFFLINE_SEND_PENDING_CODE) {
    return OFFLINE_SEND_PENDING_CODE;
  }
  if (replaySurface === 'outbox') return OFFLINE_SEND_FAILED_CODE;
  if (error instanceof Error && 'code' in error && error.code === OFFLINE_SEND_FAILED_CODE) {
    return OFFLINE_SEND_FAILED_CODE;
  }
  if (isOfflineTransportError(error)) {
    if (attachments?.some(isOfflineAttachmentUnusable)) return OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE;
    return OFFLINE_SEND_PENDING_CODE;
  }
  return fallbackCode;
}

export function isOfflineSendFailureCode(code: string): boolean {
  return code === OFFLINE_SEND_PENDING_CODE || code === OFFLINE_SEND_FAILED_CODE
    || code === OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE;
}

// Surface B 自动重放票据存 sessionStorage（与 Surface A 同口径：跨恢复刷新保留，
// 关掉标签页/退出重开后自然失效，并受 OFFLINE_AUTO_REPLAY_MAX_AGE_MS 兜底，避免数天后静默执行旧指令）。
const OUTBOX_AUTO_SEND_PREFIX = 'neo.offlineOutboxAutoSend.v1:';

function outboxAutoSendStorageKey(sessionId: string, clientMessageId: string): string {
  return `${OUTBOX_AUTO_SEND_PREFIX}${sessionId}:${clientMessageId}`;
}

function getSafeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function writeOfflineOutboxAutoSendTicket(sessionId: string, clientMessageId: string): void {
  const store = getSafeSessionStorage();
  if (!store) return;
  try {
    store.setItem(outboxAutoSendStorageKey(sessionId, clientMessageId), JSON.stringify({ at: Date.now() }));
  } catch {
    // Private mode / quota exceeded: degrade to manual retry only.
  }
}

export function clearOfflineOutboxAutoSendTicket(sessionId: string, clientMessageId: string): void {
  const store = getSafeSessionStorage();
  if (!store) return;
  try {
    store.removeItem(outboxAutoSendStorageKey(sessionId, clientMessageId));
  } catch {
    // Ignore storage errors on clear.
  }
}

export function isOfflineOutboxAutoSendEligible(
  sessionId: string,
  clientMessageId: string,
  now = Date.now(),
): boolean {
  const store = getSafeSessionStorage();
  if (!store) return false;
  try {
    const raw = store.getItem(outboxAutoSendStorageKey(sessionId, clientMessageId));
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { at?: unknown };
    if (typeof parsed.at !== 'number' || now - parsed.at > OFFLINE_AUTO_REPLAY_MAX_AGE_MS) {
      store.removeItem(outboxAutoSendStorageKey(sessionId, clientMessageId));
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 登记 Surface B 离线挂起气泡当刻的 eventStreamRevision 与本标签页重放票据。 */
export function recordOfflineOutboxPendingRevisionIfNeeded(
  sessionId: string | undefined,
  clientMessageId: string,
  sendFailureCode: string,
  preserveExistingRecovery = false,
): void {
  if (sessionId && sendFailureCode === OFFLINE_SEND_PENDING_CODE) {
    const key = outboxKey(sessionId, clientMessageId);
    if (!preserveExistingRecovery || !outboxFailureRevisions.has(key)) {
      outboxFailureRevisions.set(
        key,
        captureOfflineSendRecovery(useServerConnectionStore.getState().eventStreamRevision),
      );
    }
    writeOfflineOutboxAutoSendTicket(sessionId, clientMessageId);
  }
}
