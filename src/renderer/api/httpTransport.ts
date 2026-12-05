// ============================================================================
// HTTP Transport - 通过 HTTP API 与后端通信
// ============================================================================
//
// 在浏览器或 Tauri WebView 中运行时，将 codeAgentAPI/codeAgentDomainAPI 的调用
// 转发到 HTTP API 端点。使用 EventSource (SSE) 处理流式事件。
//
// ============================================================================

import type {
  ElectronAPI as CommandBridgeAPI,
  DomainAPI,
  IPCResponse,
  IpcInvokeHandlers,
  IpcEventHandlers,
} from '../../shared/ipc';
import { IPC_CHANNELS } from '../../shared/ipc';
import { CLIENT_INSTANCE_ID_HEADER, CLIENT_INSTANCE_ID_QUERY } from '../../shared/ipc/clientInstance';
import { getRendererInstanceId } from './rendererInstanceId';
import { createBackgroundRunAdmissions } from './backgroundRunAdmissions';
import { RENDERER_POLLING } from '../../shared/constants';
import { createFolderBatchUpload } from './folderBatchUpload';
import { createPermissionSnapshotRetention } from './permissionSnapshotRetention';
import { createSSEEventDelivery } from './sseEventDelivery';
import { getLocalBridgeClient } from '../services/localBridge';
import { useLocalBridgeStore } from '../stores/localBridgeStore';
import { localToolAbortRegistry } from './localToolAbortRegistry';
import { recordTransportFailure } from './transportFailures';
import {
  getServerReconnectingMessage,
  reportServerUnreachable,
} from '../utils/serverConnectionMonitor';
import { getServerConnectionStatus, useServerConnectionStore } from '../stores/serverConnectionStore';
import { logPermissionClickExit } from '../services/permissionClickLog';
import { useAppStore } from '../stores/appStore';
import { domainFailureMessage, httpFailureMessage, readProjectSourceTrustHttpFields, readRetryAfterSeconds, UploadFailureError, uploadFailureMessage } from '../utils/httpFailureMessage';

type EventCallback = (...args: unknown[]) => void;

// 后端不可达时，前端多个 poller 会持续打到 /api 触发 catch → 每次 console.warn
// 会把控制台/日志刷爆（实测可达百万行）。按「通道 + 错误类型」节流：同一 key 在
// THROTTLE 窗口内只打一条，并在恢复时汇报期间被抑制的次数。
const lastTransportErrorLogAt = new Map<string, number>();
const suppressedTransportErrors = new Map<string, number>();

function logTransportErrorThrottled(key: string, ...args: unknown[]): void {
  const now = Date.now();
  const last = lastTransportErrorLogAt.get(key) ?? 0;
  const suppressed = suppressedTransportErrors.get(key) ?? 0;
  if (now - last < RENDERER_POLLING.TRANSPORT_ERROR_LOG_THROTTLE) {
    suppressedTransportErrors.set(key, suppressed + 1);
    return;
  }
  lastTransportErrorLogAt.set(key, now);
  if (suppressed > 0) {
    suppressedTransportErrors.set(key, 0);
    console.warn(...args, `(+${suppressed} 条同类错误已折叠)`);
  } else {
    console.warn(...args);
  }
}

const AUTH_RELOAD_ATTEMPT_KEY = 'code-agent:http-auth-token-reload-attempted';

type AuthTokenRecovery = {
  status: number;
  message: string;
  willReload: boolean;
};

type ServerSentEventPayload = {
  channel: string;
  args: unknown;
};

type WrappedHttpResponse = {
  success: boolean;
  data?: unknown;
  error?: unknown;
};

type ExtractPdfResult = Awaited<ReturnType<CommandBridgeAPI['extractPdfText']>>;
type ExtractExcelTextResult = Awaited<ReturnType<CommandBridgeAPI['extractExcelText']>>;
type ExtractExcelJsonResult = Awaited<ReturnType<CommandBridgeAPI['extractExcelJson']>>;
type ExtractDocxHtmlResult = Awaited<ReturnType<CommandBridgeAPI['extractDocxHtml']>>;
type TranscribeSpeechResult = Awaited<ReturnType<CommandBridgeAPI['transcribeSpeech']>>;

function isRecord(data: unknown): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null && !Array.isArray(data);
}

function parseJsonValue(raw: string): unknown | undefined {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function readJsonResponse(response: Response): Promise<unknown> {
  return response.json() as Promise<unknown>;
}

function getStringField(data: unknown, field: string): string | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  const value = data[field];
  return typeof value === 'string' ? value : undefined;
}

function getNumberField(data: unknown, field: string): number | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  const value = data[field];
  return typeof value === 'number' ? value : undefined;
}

function parseSSEPayload(raw: string): ServerSentEventPayload | null {
  const parsed = parseJsonValue(raw);
  if (!isRecord(parsed) || typeof parsed.channel !== 'string') {
    return null;
  }
  return {
    channel: parsed.channel,
    args: parsed.args,
  };
}

function isWrappedHttpResponse(value: unknown): value is WrappedHttpResponse {
  return isRecord(value) && typeof value.success === 'boolean';
}

function expectsIpcResultEnvelope(channel: string): boolean {
  return channel.startsWith('marketplace:') || channel.startsWith('capability-package:');
}

/**
 * 审批应答通道的「未送达」是业务信号，不是传输故障：宿主把迟到点击（最常见是
 * 手机已先答、island 里这条已不在）回报为 `{success:false, error:{code}}`，renderer
 * 靠它识别「别处已裁决」并拒绝记成本机决定。这里若像其他通道一样坍缩成 undefined，
 * 迟到点击就会被当成正常送达。送达路径不受影响（success:true 照常解包 data）。
 */
function preservesUndeliveredPermissionEnvelope(channel: string): boolean {
  return channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE;
}

/** 审批应答的传输故障必须上抛而非坍缩成 undefined（FB-419：卡消失、宿主等到超时否认）。 */
class PermissionSendFailure extends Error {}

/**
 * skill 装载 caution 门把「待确认」当业务信封原样回给调用方：HTTP 200 +
 * {success:false, code:'SKILL_CAUTION_CONFIRMATION_REQUIRED', cautionHits,
 * confirmationToken}（domain 兜底路由原样 sendJson，见 skill.ipc.ts 的 catch）。
 * renderer 靠这个信封弹确认页并携 token 重发——这里若像普通失败一样坍缩成
 * undefined 并记 transport failure，确认流在真机上永远打不开（PR #2361 UI
 * 验收实机撞到）。与审批未送达信封同类：业务信号，不是传输故障。
 */
function isSkillCautionConfirmationEnvelope(value: WrappedHttpResponse): boolean {
  return (value as { code?: unknown }).code === 'SKILL_CAUTION_CONFIRMATION_REQUIRED';
}

function normalizeIpcResultEnvelope(channel: string, value: unknown): unknown {
  if (!expectsIpcResultEnvelope(channel) || isWrappedHttpResponse(value)) {
    return value;
  }
  return { success: true, data: value };
}

function normalizeIpcTransportFailure(channel: string, status: number | null, message: string): unknown {
  if (!expectsIpcResultEnvelope(channel)) return undefined;
  const statusLabel = status === null ? '' : ` (${status})`;
  return {
    success: false,
    error: message || `插件通道请求失败${statusLabel}`,
  };
}

function normalizeUnknownRows(value: unknown): unknown[][] {
  return Array.isArray(value)
    ? value.filter((row): row is unknown[] => Array.isArray(row)).map((row) => [...row])
    : [];
}

function normalizeSheetRangeStart(value: unknown): { row: number; column: number } | undefined {
  if (!isRecord(value)) return undefined;
  const row = getNumberField(value, 'row');
  const column = getNumberField(value, 'column');
  if (
    row === undefined
    || column === undefined
    || !Number.isInteger(row)
    || !Number.isInteger(column)
    || row < 0
    || column < 0
    || (row === 0 && column === 0)
  ) {
    return undefined;
  }
  return { row, column };
}

function normalizePdfResult(value: unknown): ExtractPdfResult {
  return {
    text: getStringField(value, 'text') ?? '',
    pageCount: getNumberField(value, 'pageCount') ?? 0,
  };
}

function normalizeExcelTextResult(value: unknown): ExtractExcelTextResult {
  return {
    text: getStringField(value, 'text') ?? '',
    sheetCount: getNumberField(value, 'sheetCount') ?? 0,
    rowCount: getNumberField(value, 'rowCount') ?? 0,
  };
}

function normalizeExcelJsonResult(value: unknown): ExtractExcelJsonResult {
  if (!isRecord(value) || !Array.isArray(value.sheets)) {
    return null;
  }

  const sheets = value.sheets
    .filter((sheet): sheet is Record<string, unknown> => isRecord(sheet))
    .map((sheet) => {
      const rows = normalizeUnknownRows(sheet.rows);
      const rangeStart = normalizeSheetRangeStart(sheet.rangeStart);
      return {
        name: getStringField(sheet, 'name') ?? '',
        headers: Array.isArray(sheet.headers)
          ? sheet.headers.filter((item): item is string => typeof item === 'string')
          : [],
        rows,
        rowCount: getNumberField(sheet, 'rowCount') ?? rows.length,
        ...(rangeStart ? { rangeStart } : {}),
        ...(typeof sheet.headerless === 'boolean' ? { headerless: sheet.headerless } : {}),
      };
    });

  return {
    sheets,
    sheetCount: getNumberField(value, 'sheetCount') ?? sheets.length,
  };
}

function normalizeDocxHtmlResult(value: unknown): ExtractDocxHtmlResult {
  if (!isRecord(value)) {
    return null;
  }

  const paragraphs = Array.isArray(value.paragraphs)
    ? value.paragraphs
        .filter((paragraph): paragraph is Record<string, unknown> => isRecord(paragraph))
        .map((paragraph) => ({
          index: getNumberField(paragraph, 'index') ?? 0,
          type: getStringField(paragraph, 'type') ?? 'paragraph',
          text: getStringField(paragraph, 'text') ?? '',
          level: getNumberField(paragraph, 'level'),
          textFingerprint: getStringField(paragraph, 'textFingerprint') ?? '',
          previousTextFingerprint: getStringField(paragraph, 'previousTextFingerprint'),
          nextTextFingerprint: getStringField(paragraph, 'nextTextFingerprint'),
        }))
    : [];

  return {
    html: getStringField(value, 'html') ?? '',
    paragraphs,
    text: getStringField(value, 'text') ?? '',
    wordCount: getNumberField(value, 'wordCount') ?? 0,
  };
}

function normalizeTranscribeResult(value: unknown): TranscribeSpeechResult {
  if (!isRecord(value)) {
    return { success: false, error: 'HTTP transport: transcribe not available' };
  }

  return {
    success: value.success === true,
    text: getStringField(value, 'text'),
    error: getStringField(value, 'error'),
    code: getStringField(value, 'code'),
    recoverable: typeof value.recoverable === 'boolean' ? value.recoverable : undefined,
    hallucination: typeof value.hallucination === 'boolean' ? value.hallucination : undefined,
    engine: getStringField(value, 'engine') as TranscribeSpeechResult['engine'],
    language: getStringField(value, 'language'),
    model: getStringField(value, 'model'),
    durationMs: getNumberField(value, 'durationMs'),
    audioPath: getStringField(value, 'audioPath'),
  };
}

function extractUploadedPath(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const directPath = getStringField(value, 'path');
  if (directPath) {
    return directPath;
  }
  return isRecord(value.data) ? getStringField(value.data, 'path') : undefined;
}

function getInjectedAuthToken(): string | undefined {
  return (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ as string | undefined;
}

function getReloadStorage(): Storage | null {
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

// One automatic reload per tab. Unrelated successful requests must not re-arm
// this guard while a particular read is still failing; the error UI offers Retry.
function scheduleAuthTokenReloadOnce(): boolean {
  const storage = getReloadStorage();
  if (storage?.getItem(AUTH_RELOAD_ATTEMPT_KEY) === '1') {
    return false;
  }
  storage?.setItem(AUTH_RELOAD_ATTEMPT_KEY, '1');

  const reload = window.location?.reload;
  if (typeof reload !== 'function') {
    return false;
  }

  window.setTimeout(() => {
    if (typeof window === 'undefined') return;
    window.location.reload();
  }, 250);
  return true;
}

function parseHttpErrorMessage(errorBody: string): string {
  if (!errorBody) return '';
  const parsed = parseJsonValue(errorBody);
  if (isRecord(parsed)) {
    if (typeof parsed.error === 'string') return parsed.error;
    if (isRecord(parsed.error)) {
      if (typeof parsed.error.message === 'string') return parsed.error.message;
      if (typeof parsed.error.code === 'string') return parsed.error.code;
    }
    if (typeof parsed.message === 'string') return parsed.message;
  }
  return errorBody;
}

function parseHttpErrorCode(errorBody: string): string | undefined {
  const parsed = parseJsonValue(errorBody);
  if (!isRecord(parsed)) return undefined;
  if (typeof parsed.code === 'string') return parsed.code;
  return isRecord(parsed.error) && typeof parsed.error.code === 'string'
    ? parsed.error.code
    : undefined;
}

/**
 * 附件正文抽取失败（pdf/excel 通道共用）：非 2xx、fetch 异常或 200 但正文
 * 解不出来都落成它，code 是给上层与测试的稳定判别位。不许像旧实现一样吞成
 * 空对象成功——损坏文件会因此伪装成空正文附件混进 composer。
 */
class AttachmentExtractError extends Error {
  readonly code = 'ATTACHMENT_EXTRACT_FAILED';
}

function toAttachmentExtractError(error: unknown, label: string): Error {
  if (error instanceof UploadFailureError || error instanceof AttachmentExtractError) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new AttachmentExtractError(`${label} failed: ${detail}`, { cause: error });
}

/**
 * 附件抽取通道共用请求：非 2xx / fetch 异常 / 200 但正文解不出 → 抛错
 * （auth 过期走 UploadFailureError，其余 ATTACHMENT_EXTRACT_FAILED）。
 */
async function callExtractApi<T>(
  baseUrl: string, endpoint: string, filePath: string, label: string,
  normalize: (value: unknown) => T,
): Promise<T> {
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ filePath }),
    });
    if (res.ok) {
      const result = normalize(await readJsonResponse(res));
      if (!result) {
        throw new AttachmentExtractError(`${label} failed: unparsable response body`);
      }
      return result;
    }
    const errorBody = await res.text();
    const errorMessage = parseHttpErrorMessage(errorBody);
    const authError = getRecoverableAuthTokenError(res.status, errorMessage);
    if (authError) {
      throw new UploadFailureError(authError.message);
    }
    throw new AttachmentExtractError(`${label} failed (HTTP ${res.status})${errorMessage ? `: ${errorMessage}` : ''}`);
  } catch (error) {
    throw toAttachmentExtractError(error, label);
  }
}

function getRecoverableAuthTokenError(status: number, errorMessage: string): AuthTokenRecovery | null {
  if (status !== 401 && status !== 403) return null;
  const normalized = errorMessage.toLowerCase();
  if (!normalized.includes('auth token') && !normalized.includes('authorization')) {
    return null;
  }

  const willReload = scheduleAuthTokenReloadOnce();
  const nextStep = willReload
    ? '页面会自动刷新一次，重新注入本地 token。'
    : '请手动刷新页面，重新注入本地 token。';
  return {
    status,
    willReload,
    message: `本地 Web 会话 token 已失效 (${status}: ${errorMessage || 'Invalid auth token'})。${nextStep}问题在本地页面和后端 token 不一致，与模型服务无关。`,
  };
}

/**
 * 基于 HTTP API 的 Code Agent API polyfill
 *
 * 将 IPC invoke 调用映射到 REST API 端点，
 * 将 IPC on/off 事件映射到 SSE EventSource。
 */
/**
 * 处理 tool_call_local 事件：调用本地 Bridge 执行工具，将结果 POST 回 webServer
 */
async function handleLocalToolCall(baseUrl: string, data: Record<string, unknown>): Promise<void> {
  const toolCallId = getStringField(data, 'toolCallId');
  const runId = getStringField(data, 'runId');
  if (!toolCallId || !runId) return;
  const controller = new AbortController();
  localToolAbortRegistry.register(toolCallId, runId, controller);

  try {
    const bridgeStore = useLocalBridgeStore.getState();
    if (bridgeStore.status !== 'connected') {
      console.warn('[HttpTransport] Bridge not connected, cannot execute local tool:', data.tool);
      await fetch(`${baseUrl}/api/tool-result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          toolCallId,
          success: false,
          error: 'Local Bridge is not connected. Please start the Bridge service on localhost:9527.',
        }),
      });
      return;
    }

    const sessionId = getStringField(data, 'sessionId');
    const workspace = getStringField(data, 'workspace');
    const cwd = getStringField(data, 'cwd');
    const traceContext = isRecord(data.traceContext) ? data.traceContext : undefined;
    if (!sessionId || !workspace || !cwd) {
      throw new Error('Local tool call is missing its immutable run context');
    }

    const client = getLocalBridgeClient();
    const result = await client.invokeTool(
      data.tool as string,
      data.params as Record<string, unknown>,
      { requestId: toolCallId, runId, sessionId, workspace, cwd, traceContext },
      controller.signal,
    );
    if (controller.signal.aborted) return;

    // POST result back to webServer
    await fetch(`${baseUrl}/api/tool-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({
        toolCallId,
        success: result.success,
        output: result.output,
        error: result.error,
        metadata: result.metadata,
      }),
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    console.error('[HttpTransport] Local tool execution failed:', err);
    await fetch(`${baseUrl}/api/tool-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({
        toolCallId,
        success: false,
        error: `Bridge invocation failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
      }),
    });
  } finally {
    localToolAbortRegistry.delete(toolCallId, controller);
  }
}

function handleLocalToolCancel(data: Record<string, unknown>): void {
  const toolCallId = getStringField(data, 'toolCallId');
  if (!toolCallId) return;
  localToolAbortRegistry.abortCall(toolCallId);
}

function interceptLocalBridgeEvent(
  baseUrl: string,
  event: string,
  data: Record<string, unknown>,
): string | undefined {
  const runId = getStringField(data, 'runId');
  if (event === 'tool_call_local') {
    console.debug('[HttpTransport] Intercepted tool_call_local:', data.tool, data.toolCallId);
    handleLocalToolCall(baseUrl, data).catch((error) => {
      console.error('[HttpTransport] handleLocalToolCall error:', error);
    });
  } else if (event === 'tool_cancel_local') {
    handleLocalToolCancel(data);
  }
  return runId;
}

/** Get auth headers for API requests. Token is injected into HTML by webServer. */
function getAuthHeaders(): Record<string, string> {
  const token = getInjectedAuthToken();
  if (token) {
    return { 'Authorization': `Bearer ${token}` };
  }
  return {};
}

export function createHttpCodeAgentAPI(baseUrl: string): CommandBridgeAPI {
  // 事件监听器管理
  const listeners = new Map<string, Set<EventCallback>>();
  const runAdmissions = createBackgroundRunAdmissions();
  let eventSource: EventSource | null = null;
  let sseRetryTimer: ReturnType<typeof setTimeout> | null = null;
  // ADR-010 #6: 跟踪 backend 分配的单调 event id；重连时作为 lastEventId 传回，
  // 让服务端 replay buffer 补发断线窗口内错过的事件。
  let lastSeenEventId = -1;
  let lastSeenStreamEpoch: string | undefined;
  const permissionSnapshots = createPermissionSnapshotRetention();
  const eventDelivery = createSSEEventDelivery(listeners);

  /**
   * 初始化 SSE 连接，接收后端推送事件
   */
  function ensureSSE(): void {
    if (eventSource && eventSource.readyState !== EventSource.CLOSED) return;

    const token = getInjectedAuthToken();
    const params = new URLSearchParams();
    params.set(CLIENT_INSTANCE_ID_QUERY, getRendererInstanceId());
    if (token) params.set('token', token);
    if (lastSeenEventId >= 0) params.set('lastEventId', String(lastSeenEventId));
    if (lastSeenStreamEpoch) params.set('streamEpoch', lastSeenStreamEpoch);
    const query = params.toString();
    const sseUrl = query ? `${baseUrl}/api/events?${query}` : `${baseUrl}/api/events`;
    eventSource = new EventSource(sseUrl);
    eventSource.onopen = () => useServerConnectionStore.getState().markEventStreamConnected();

    eventSource.onmessage = (event) => {
      // EventSource 从 `id:` 行解析出的 lastEventId 是字符串。broadcastSSE 用单调
      // 递增的整数写入，这里解析并只在递增时更新，防止乱序事件回退游标。
      const incomingId = Number.parseInt(event.lastEventId ?? '', 10);
      if (Number.isFinite(incomingId) && incomingId > lastSeenEventId) {
        lastSeenEventId = incomingId;
      }
      const eventData: unknown = event.data;
      if (typeof eventData !== 'string') {
        return;
      }
      const payload = parseSSEPayload(eventData);
      if (payload) {
        if (payload.channel === 'connected' && isRecord(payload.args)) {
          const streamEpoch = getStringField(payload.args, 'streamEpoch');
          const sessionId = getStringField(payload.args, 'sessionId');
          const watermark = getNumberField(payload.args, 'seq');
          if (streamEpoch && sessionId === '__sse__' && watermark !== undefined) {
            const epochChanged = lastSeenStreamEpoch !== undefined
              && lastSeenStreamEpoch !== streamEpoch;
            lastSeenStreamEpoch = streamEpoch;
            if (epochChanged || payload.args.requiresSnapshot === true) {
              lastSeenEventId = watermark;
              eventDelivery.clearUndeliveredQuestions();
              eventDelivery.dispatch(
                IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED,
                {
                  transport: 'http-sse',
                  streamEpoch,
                  watermark,
                  reason: epochChanged
                    ? 'epoch_changed'
                    : getStringField(payload.args, 'reason') ?? 'initial_snapshot',
                },
              );
            } else if (watermark > lastSeenEventId) {
              lastSeenEventId = watermark;
            }
          }
          return;
        }
        if (payload.channel === IPC_CHANNELS.AGENT_EVENT) permissionSnapshots.observe(payload.args);
        eventDelivery.dispatch(payload.channel, payload.args);
      }
    };

    eventSource.onerror = () => {
      // 网络层断流（服务死亡/重启）：交给连接监视器探测；短抖动不出横幅。
      reportServerUnreachable();
      eventSource?.close();
      eventSource = null;
      // 自动重连（5s 后）
      if (sseRetryTimer) clearTimeout(sseRetryTimer);
      sseRetryTimer = setTimeout(() => {
        if (listeners.size > 0) ensureSSE();
      }, 5000);
    };
  }

  /**
   * 将 IPC channel 映射到 HTTP 端点
   * channel 格式: "domain:action" -> "/api/domain/action"
   */
  function channelToEndpoint(channel: string): { method: string; path: string } {
    // 特殊映射表（需要特殊处理的 channel）
    const specialRoutes: Record<string, { method: string; path: string }> = {
      'agent:send-message': { method: 'POST', path: '/api/run' },
      'agent:cancel': { method: 'POST', path: '/api/cancel' },
      [IPC_CHANNELS.AGENT_LIST_PENDING_PERMISSIONS]: { method: 'GET', path: '/api/agent/list-pending-permissions' },
      'settings:get': { method: 'GET', path: '/api/settings' },
      'settings:set': { method: 'PUT', path: '/api/settings' },
      'session:list': { method: 'GET', path: '/api/sessions' },
      'session:create': { method: 'POST', path: '/api/sessions' },
      'session:load': { method: 'GET', path: '/api/sessions/:id' },
      'session:delete': { method: 'DELETE', path: '/api/sessions/:id' },
      'session:get-messages': { method: 'GET', path: '/api/sessions/:id/messages' },
      'session:archive': { method: 'POST', path: '/api/sessions/:id/archive' },
      'session:unarchive': { method: 'POST', path: '/api/sessions/:id/unarchive' },
      // 后台任务：web 路由是 GET /background/tasks（非通用 /background/get-tasks）
      'background:get-tasks': { method: 'GET', path: '/api/background/tasks' },
    };

    if (specialRoutes[channel]) {
      return specialRoutes[channel];
    }

    // 通用映射: "domain:action" -> GET /api/domain/action
    const parts = channel.split(':');
    const path = `/api/${parts.join('/')}`;
    return { method: 'POST', path };
  }

  const api: CommandBridgeAPI = {
    invoke: (async <K extends keyof IpcInvokeHandlers>(
      channel: K & string,
      ...args: Parameters<IpcInvokeHandlers[K]>
    ): Promise<ReturnType<IpcInvokeHandlers[K]>> => {
      const { method, path } = channelToEndpoint(channel);
      if (preservesUndeliveredPermissionEnvelope(channel)) permissionSnapshots.forget(args[0]);

      // 替换路径参数（如 :id）
      let finalPath = path;
      let bodyArgs = [...args];

      if (path.includes(':id') && args.length > 0) {
        finalPath = path.replace(':id', String(args[0]));
        bodyArgs = args.slice(1) as typeof bodyArgs;
      }

      // agent:send-message 特殊处理 — SSE 流式响应
      if (channel === 'agent:send-message') {
        const arg = args[0] as Record<string, unknown> | string;
        const prompt = typeof arg === 'string' ? arg : (arg as { content: string }).content;
        const sessionId = typeof arg === 'object' && arg !== null ? (arg as { sessionId?: string }).sessionId : undefined;
        const attachments = typeof arg === 'object' && arg !== null ? (arg as { attachments?: unknown[] }).attachments : undefined;
        const searchEnabled = typeof arg === 'object' && arg !== null ? (arg as { searchEnabled?: unknown }).searchEnabled : undefined;
        const thinkingEnabled = typeof arg === 'object' && arg !== null ? (arg as { thinkingEnabled?: unknown }).thinkingEnabled : undefined;
        const effortLevel = typeof arg === 'object' && arg !== null ? (arg as { effortLevel?: unknown }).effortLevel : undefined;
        const options = typeof arg === 'object' && arg !== null ? (arg as { options?: unknown }).options : undefined;
        const goal = isRecord(options) && isRecord(options.goal) ? options.goal : undefined;
        const context = typeof arg === 'object' && arg !== null ? (arg as { context?: unknown }).context : undefined;
        const clientMessageId = typeof arg === 'object' && arg !== null ? (arg as { clientMessageId?: string }).clientMessageId : undefined;
        let response: Response;
        try {
          response = await runAdmissions.send(`${baseUrl}/api/run`, {
            [CLIENT_INSTANCE_ID_HEADER]: getRendererInstanceId(),
            ...getAuthHeaders(),
          }, {
            prompt,
            ...(clientMessageId ? { clientMessageId } : {}),
            ...(sessionId ? { sessionId } : {}),
            ...(attachments?.length ? { attachments } : {}),
            ...(typeof searchEnabled === 'boolean' ? { searchEnabled } : {}),
            ...(typeof thinkingEnabled === 'boolean' ? { thinkingEnabled } : {}),
            ...(typeof effortLevel === 'string' ? { effortLevel } : {}),
            ...(options ? { options } : {}),
            ...(goal ? { goal } : {}),
            ...(context ? { context } : {}),
          });
        } catch (err) {
          // 网络层失败（无 HTTP 响应）：服务可能已死，交给连接监视器；
          // 横幅已在（!= ok）时把 WebKit 的裸 `TypeError: Load failed` 换成人话。
          reportServerUnreachable();
          const networkError = getServerConnectionStatus() !== 'ok'
            ? new Error(getServerReconnectingMessage(), { cause: err })
            : err;
          if (networkError instanceof Error && !('code' in networkError)) {
            Object.assign(networkError, { code: 'NETWORK_ERROR' });
          }
          throw networkError;
        }

        // 非 2xx 响应：读取错误体并抛出，避免当 SSE 流解析
        if (!response.ok) {
          const errorBody = await response.text();
          const errorMessage = parseHttpErrorMessage(errorBody);
          const errorCode = parseHttpErrorCode(errorBody);
          const authError = getRecoverableAuthTokenError(response.status, errorMessage);
          if (authError) {
            console.warn('[HttpTransport] local auth token expired:', authError.message);
            throw Object.assign(
              new Error(httpFailureMessage({ status: response.status, code: errorCode, language: useAppStore.getState().language })),
              { status: response.status, code: errorCode ?? 'LOCAL_AUTH_TOKEN_EXPIRED', rawErrorBody: errorBody },
            );
          }
          // 带上 status：调用方要能区分「这个 session 正忙」（409，可排队重发）
          // 和真正的失败。只留一句人话字符串的话，上层只能去正则匹配错误文案。
          // message 只按 status/code 出一句话；原始响应体挂 rawErrorBody 留诊断，不进 message。
          const trustFields = readProjectSourceTrustHttpFields(errorBody);
          throw Object.assign(
            new Error(httpFailureMessage({ status: response.status, code: errorCode, language: useAppStore.getState().language })),
            { status: response.status, ...(errorCode ? { code: errorCode } : {}), ...trustFields, rawErrorBody: errorMessage || errorBody },
          );
        }

        // 读取 SSE 流并分发事件到 listeners
      if (response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let streamSessionId = sessionId;
          let streamRunId: string | undefined;
          let streamEpoch: string | undefined;
          let streamSeq = 0;

          const processStream = async () => {
            let currentEvent = '';  // 移到 while 外面，防止跨 chunk 时 event/data 分属不同 read() 导致丢失
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) {
                  // 流结束前处理 buffer 中残留的数据（最后一行可能没有尾部换行）
                  if (buffer.trim()) {
                    const remainingLines = buffer.split('\n');
                    for (const line of remainingLines) {
                      if (line.startsWith('event: ')) {
                        currentEvent = line.slice(7).trim();
                      } else if (line.startsWith('data: ') && currentEvent) {
                        const data = parseJsonValue(line.slice(6));
                        if (data !== undefined) {
                          const currentSessionId = getStringField(data, 'sessionId');
                          const currentStreamEpoch = getStringField(data, 'streamEpoch');
                          const currentSeq = getNumberField(data, 'seq');
                          if (currentSessionId) streamSessionId = currentSessionId;
                          if (currentStreamEpoch) streamEpoch = currentStreamEpoch;
                          if (currentSeq !== undefined) streamSeq = currentSeq;
                          if (isRecord(data)) {
                            streamRunId = interceptLocalBridgeEvent(baseUrl, currentEvent, data)
                              ?? streamRunId;
                          }
                          const cbs = listeners.get('agent:event');
                          if (cbs) {
                            cbs.forEach((cb) => cb({
                              type: currentEvent,
                              data,
                              streamEpoch: currentStreamEpoch,
                              sessionId: currentSessionId,
                              seq: currentSeq,
                            }));
                          }
                        }
                        currentEvent = '';
                      }
                    }
                  }
                  // 流结束兜底：确保 agent_complete 被派发（防止后端异常退出时状态卡住）
                  const completeCbs = listeners.get('agent:event');
                  if (completeCbs) {
                    streamSeq += 1;
                    completeCbs.forEach((cb) => cb({
                      type: 'stream_end',
                      data: streamSessionId ? { sessionId: streamSessionId } : {},
                      streamEpoch,
                      sessionId: streamSessionId,
                      seq: streamSeq,
                    }));
                  }
                  break;
                }

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                  if (line.startsWith('event: ')) {
                    currentEvent = line.slice(7).trim();
                  } else if (line.startsWith('data: ') && currentEvent) {
                    const data = parseJsonValue(line.slice(6));
                    if (data !== undefined) {
                      const currentSessionId = getStringField(data, 'sessionId');
                      const currentStreamEpoch = getStringField(data, 'streamEpoch');
                      const currentSeq = getNumberField(data, 'seq');
                      if (currentSessionId) streamSessionId = currentSessionId;
                      if (currentStreamEpoch) streamEpoch = currentStreamEpoch;
                      if (currentSeq !== undefined) streamSeq = currentSeq;

                      if (isRecord(data)) {
                        streamRunId = interceptLocalBridgeEvent(baseUrl, currentEvent, data)
                          ?? streamRunId;
                      }

                      // 将 SSE 事件转发到 agent:event listeners
                      const cbs = listeners.get('agent:event');
                      if (currentEvent !== 'stream_chunk' && currentEvent !== 'message_delta') {
                        console.debug('[HttpTransport] Dispatching SSE event:', currentEvent, currentSessionId ? `(session: ${currentSessionId})` : '');
                      }
                      if (cbs) {
                        cbs.forEach((cb) => cb({
                          type: currentEvent,
                          data,
                          streamEpoch: currentStreamEpoch,
                          sessionId: currentSessionId,
                          seq: currentSeq,
                        }));
                      }
                    }
                    currentEvent = '';
                  }
                }
              }
            } catch (err) {
              console.error('[HttpTransport] processStream error:', err);
              const errorCbs = listeners.get('agent:event');
              if (errorCbs) {
                streamSeq += 1;
                errorCbs.forEach((cb) => cb({
                  type: 'error',
                  data: { message: err instanceof Error ? err.message : 'Stream error' },
                  streamEpoch,
                  sessionId: streamSessionId,
                  seq: streamSeq,
                }));
              }
            } finally {
              if (streamRunId) {
                localToolAbortRegistry.abortRun(streamRunId);
              }
            }
          };

          // 不 await，让流在后台处理，但记录未捕获错误
          processStream().catch((err) => {
            console.error('[HttpTransport] Unhandled processStream error:', err);
          });
        }

        return undefined as ReturnType<IpcInvokeHandlers[K]>;
      }

      // 通用 HTTP 调用
      const fetchOptions: RequestInit = {
        method,
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      };

      if (method !== 'GET' && method !== 'HEAD' && bodyArgs.length > 0) {
        let bodyPayload: unknown = bodyArgs.length === 1 ? bodyArgs[0] : bodyArgs;
        // session:create 传入的是字符串 title，后端期望 {title} 对象
        if (channel === 'session:create' && typeof bodyPayload === 'string') {
          bodyPayload = { title: bodyPayload };
        }
        // 后台切换/清除（Tauri IPC 侧是单 string 参数，web 路由吃 {sessionId} 对象）：
        // 单 string 按同名对象包一层，否则 /background/move-to-* 会以 INVALID_BODY 400。
        if (
          (channel === 'background:move-to-background'
            || channel === 'background:move-to-foreground'
            || channel === 'background:dismiss-terminal')
          && typeof bodyPayload === 'string'
        ) {
          bodyPayload = channel === 'background:move-to-background'
            ? runAdmissions.handoffBody(bodyPayload)
            : { sessionId: bodyPayload };
        }
        fetchOptions.body = JSON.stringify(bodyPayload);
      } else if (method === 'GET' && bodyArgs.length > 0 && typeof bodyArgs[0] === 'object') {
        // GET 请求参数放到 query string
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(bodyArgs[0] as Record<string, unknown>)) {
          if (v !== undefined) params.set(k, String(v));
        }
        const qs = params.toString();
        if (qs) finalPath += `?${qs}`;
      }

      try {
        let response: Response;
        try {
          response = await fetch(`${baseUrl}${finalPath}`, fetchOptions);
        } catch (err) {
          // 网络层失败（fetch 拒绝、无 HTTP 响应）才触发连接监视器，随后照旧落入
          // 外层 catch 坍缩；HTTP 4xx/5xx 是服务活着时的业务错误，走 !response.ok
          // 分支，不触发监视器。
          reportServerUnreachable();
          throw err;
        }
        if (!response.ok) {
          const errorBody = await response.text();
          const errorMessage = parseHttpErrorMessage(errorBody);
          const authError = getRecoverableAuthTokenError(response.status, errorMessage);
          if (authError) {
            console.warn(`[HttpTransport] ${channel} local auth token expired:`, authError.message);
            throw new Error(authError.message);
          }
          logTransportErrorThrottled(
            `${channel}:${response.status}`,
            `[HttpTransport] ${channel} failed:`,
            response.status,
            errorMessage || errorBody,
          );
          // 诊断留 raw body；登记簿与上抛/返回给调用方的 message 只按 status/code 出一句话
          // （takeTransportFailure / describeSkillIpcError 会把 message 递给 UI）。
          // skill 信任门标记（'该目录未被信任'）在登记簿侧已由 raw 副本保住，见下方 record。
          recordTransportFailure(channel, response.status, errorMessage || errorBody);
          if (preservesUndeliveredPermissionEnvelope(channel)) {
            logPermissionClickExit({ requestId: args[0] as string, stage: 'transport-send-failure', sessionId: args[2] as string, error: `审批应答发送失败 (${response.status}): ${errorMessage || errorBody}` });
            throw new PermissionSendFailure(`审批应答发送失败：${httpFailureMessage({ status: response.status, code: parseHttpErrorCode(errorBody), language: useAppStore.getState().language })}`);
          }
          if (channel === IPC_CHANNELS.USER_QUESTION_RESPONSE) throw new Error('USER_QUESTION_RESPONSE_FAILED');
          return normalizeIpcTransportFailure(
            channel,
            response.status,
            httpFailureMessage({ status: response.status, code: parseHttpErrorCode(errorBody), language: useAppStore.getState().language }),
          ) as ReturnType<IpcInvokeHandlers[K]>;
        }

        const contentType = response.headers.get('content-type');
        if (contentType?.includes('application/json')) {
          const json = await readJsonResponse(response);
          // Marketplace and capability-package handlers define `{ success, data }`
          // as their business result. Preserve that envelope instead of treating it
          // as the web server's generic transport wrapper. A bare value is accepted
          // for compatibility and promoted to the same contract at this boundary.
          if (expectsIpcResultEnvelope(channel)) {
            return normalizeIpcResultEnvelope(channel, json) as ReturnType<IpcInvokeHandlers[K]>;
          }
          // 解包 IPCResponse 格式: webServer 返回 {success, data} 包装体
          // 前端 store 期望的是裸数据（Session[], AppSettings 等）
          if (isWrappedHttpResponse(json)) {
            if (json.success === false) {
              // 审批应答的失败信封原样透传（宿主侧已逐口留痕），见 helper 注释。
              if (preservesUndeliveredPermissionEnvelope(channel)) {
                return json as ReturnType<IpcInvokeHandlers[K]>;
              }
              // skill caution「待确认」信封同理原样透传（不是传输故障），见 helper 注释。
              if (isSkillCautionConfirmationEnvelope(json)) {
                return json as ReturnType<IpcInvokeHandlers[K]>;
              }
              if (channel === IPC_CHANNELS.USER_QUESTION_RESPONSE) throw new Error('USER_QUESTION_RESPONSE_FAILED');
              // 错误响应（如 NOT_FOUND）不应作为有效数据透传到前端
              console.warn(`[HttpTransport] ${channel} returned error:`, json.error);
              recordTransportFailure(channel, response.status, parseHttpErrorMessage(JSON.stringify(json.error ?? '')));
              return undefined as ReturnType<IpcInvokeHandlers[K]>;
            }
            if ('data' in json) {
              return json.data as ReturnType<IpcInvokeHandlers[K]>;
            }
          }
          return json as ReturnType<IpcInvokeHandlers[K]>;
        }

        if (channel === IPC_CHANNELS.USER_QUESTION_RESPONSE) throw new Error('USER_QUESTION_RESPONSE_FAILED');
        if (preservesUndeliveredPermissionEnvelope(channel)) {
          recordTransportFailure(channel, response.status, '审批应答收到非 JSON 响应');
          logPermissionClickExit({ requestId: args[0] as string, stage: 'transport-send-failure', sessionId: args[2] as string, error: `审批应答发送失败 (${response.status}): 非 JSON 响应` });
          throw new PermissionSendFailure(`审批应答发送失败 (${response.status}): 非 JSON 响应`);
        }
        return undefined as ReturnType<IpcInvokeHandlers[K]>;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof PermissionSendFailure || channel === IPC_CHANNELS.USER_QUESTION_RESPONSE) throw err;
        logTransportErrorThrottled(`${channel}:exception`, `[HttpTransport] ${channel} error:`, err);
        recordTransportFailure(channel, null, message);
        // 审批应答的其余传输异常（fetch 拒绝 / token 失效）同样上抛；其余通道照旧坍缩。
        if (preservesUndeliveredPermissionEnvelope(channel)) {
          logPermissionClickExit({ requestId: args[0] as string, stage: 'transport-send-failure', sessionId: args[2] as string, error: err });
          throw new PermissionSendFailure(message);
        }
        return normalizeIpcTransportFailure(channel, null, message) as ReturnType<IpcInvokeHandlers[K]>;
      }
    }) as CommandBridgeAPI['invoke'],

    on: (<K extends keyof IpcEventHandlers>(
      channel: K & string,
      callback: IpcEventHandlers[K]
    ): (() => void) => {
      const callbacks = listeners.get(channel) ?? new Set<EventCallback>();
      callbacks.add(callback as EventCallback);
      listeners.set(channel, callbacks);
      if (channel === IPC_CHANNELS.AGENT_EVENT) permissionSnapshots.replayTo(callback as EventCallback);
      if (channel === IPC_CHANNELS.USER_QUESTION_ASK) eventDelivery.deliverUndeliveredQuestions(callback as EventCallback);

      // 有监听器时确保 SSE 连接存在
      ensureSSE();

      // 返回取消订阅函数
      return () => {
        const set = listeners.get(channel);
        if (set) {
          set.delete(callback as EventCallback);
          if (set.size === 0) listeners.delete(channel);
        }

        // 所有监听器都移除后关闭 SSE
        if (listeners.size === 0) {
          eventSource?.close();
          eventSource = null;
        }
      };
    }) as CommandBridgeAPI['on'],

    off: (<K extends keyof IpcEventHandlers>(
      channel: K & string,
      callback: IpcEventHandlers[K]
    ): void => {
      const set = listeners.get(channel);
      if (set) {
        set.delete(callback as EventCallback);
        if (set.size === 0) listeners.delete(channel);
      }
    }) as CommandBridgeAPI['off'],

    discardUploadedFiles: async (paths) => (await import('./discardTempUpload')).createDiscardTempUpload(baseUrl, getAuthHeaders)(paths),
    uploadFolderBatch: createFolderBatchUpload(baseUrl, getAuthHeaders),

    getPathForFile: async (_file: File) => {
      const formData = new FormData();
      formData.append('file', _file);

      const relativePath = (_file as File & { relativePath?: string }).relativePath;
      if (relativePath) {
        formData.append('relativePath', relativePath);
      }

      const language = useAppStore.getState().language;
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/api/upload/temp`, {
          method: 'POST',
          headers: { ...getAuthHeaders() },
          body: formData,
        });
      } catch {
        throw new UploadFailureError(uploadFailureMessage({ status: 0, language }));
      }

      if (!res.ok) {
        const errorBody = await res.text();
        const errorMessage = parseHttpErrorMessage(errorBody);
        const authError = getRecoverableAuthTokenError(res.status, errorMessage);
        if (authError) {
          throw new UploadFailureError(authError.message);
        }
        throw new UploadFailureError(uploadFailureMessage({ status: res.status, retryAfterSeconds: readRetryAfterSeconds(res.headers.get('Retry-After'), errorBody), language }));
      }

      const uploadedPath = extractUploadedPath(await readJsonResponse(res));
      if (!uploadedPath) {
        throw new UploadFailureError(uploadFailureMessage({ status: 0, language }));
      }

      return uploadedPath;
    },

    extractPdfText: async (_filePath: string) =>
      callExtractApi(baseUrl, '/api/extract/pdf', _filePath, 'extract pdf', normalizePdfResult),

    extractExcelText: async (_filePath: string) =>
      callExtractApi(baseUrl, '/api/extract/excel', _filePath, 'extract excel', normalizeExcelTextResult),

    extractExcelJson: async (_filePath: string) =>
      callExtractApi(baseUrl, '/api/extract/excel-json', _filePath, 'extract excel-json', normalizeExcelJsonResult),

    extractDocxHtml: async (_filePath: string) => {
      try {
        const res = await fetch(`${baseUrl}/api/extract/docx-html`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ filePath: _filePath }),
        });
        if (res.ok) {
          return normalizeDocxHtmlResult(await readJsonResponse(res));
        }
        const errorBody = await res.text();
        getRecoverableAuthTokenError(res.status, parseHttpErrorMessage(errorBody));
      } catch { /* fallthrough */ }
      return null;
    },

    transcribeSpeech: async (_audioData: string, _mimeType: string, _options) => {
      try {
        const res = await fetch(`${baseUrl}/api/speech/transcribe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ audioData: _audioData, mimeType: _mimeType, ...(_options ?? {}) }),
        });
        if (res.ok) {
          return normalizeTranscribeResult(await readJsonResponse(res));
        }
        const errorBody = await res.text();
        getRecoverableAuthTokenError(res.status, parseHttpErrorMessage(errorBody));
      } catch { /* fallthrough */ }
      return { success: false, error: 'HTTP transport: transcribe not available' };
    },
  };

  return api;
}

/**
 * 基于 HTTP API 的 DomainAPI polyfill
 */
export function createHttpDomainAPI(baseUrl: string): DomainAPI {
  return {
    invoke: async <T = unknown>(
      domain: string,
      action: string,
      payload?: unknown
    ): Promise<IPCResponse<T>> => {
      // domain 可能带 'domain:' 前缀，统一去除
      const cleanDomain = domain.replace(/^domain:/, '');

      try {
        const agentRuntimeEndpoint: Record<string, string> = {
          interrupt: '/api/interrupt',
          continue: '/api/continue',
          pause: '/api/pause',
          resume: '/api/resume',
        };
        const directAgentPath = cleanDomain === 'agent' ? agentRuntimeEndpoint[action] : undefined;
        const endpoint = directAgentPath
          ? `${baseUrl}${directAgentPath}`
          : `${baseUrl}/api/domain/${cleanDomain}/${action}`;
        const body = directAgentPath
          ? payload
          : {
              action,
              payload,
              requestId: `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify(body),
        }).catch((err: unknown) => {
          reportServerUnreachable();
          throw new Error(getServerReconnectingMessage(), { cause: err });
        });

        if (res.ok) {
          return readJsonResponse(res) as Promise<IPCResponse<T>>;
        }

        const errorBody = await res.text();
        const authError = getRecoverableAuthTokenError(res.status, parseHttpErrorMessage(errorBody));
        if (authError) {
          return {
            success: false,
            error: {
              code: 'LOCAL_AUTH_TOKEN_EXPIRED',
              message: authError.message,
            },
          };
        }

        // 诊断留 raw body；信封 message 只留域协议的业务错误信封，其余按 status/code 出一句话——
        // invokeDomain 把它包成 DomainInvokeError.message，各处 toast / 气泡会原样显示。
        logTransportErrorThrottled(`domain:${cleanDomain}:${action}:${res.status}`, `[HttpTransport] domain ${cleanDomain}:${action} failed:`, res.status, errorBody);
        const message = domainFailureMessage({ status: res.status, body: errorBody, language: useAppStore.getState().language });
        // 会话被旧任务占着的 409 保留业务码：失败说明下要挂「放弃 / 重试」，靠 code 认。
        const envelopeCode = parseHttpErrorCode(errorBody);
        return { success: false, error: { code: envelopeCode === 'RUN_SESSION_CONFLICT' ? envelopeCode : `HTTP_${res.status}`, message } };
      } catch (err) {
        return {
          success: false,
          error: {
            code: 'NETWORK_ERROR',
            message: err instanceof Error ? err.message : 'Network error',
          },
        };
      }
    },
  };
}
