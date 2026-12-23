import { IPC_CHANNELS, IPC_DOMAINS, type IpcEventHandlers, type IpcInvokeHandlers } from '@shared/ipc';
import type { SpeechTranscribeOptions, SpeechTranscribeResult } from '@shared/contract';
import { recordStreamingPerformanceCounter } from '../utils/streamingPerformanceMetrics';
import { createInflightDedupe } from '../utils/inflightDedupe';

function commandApi() {
  return window.codeAgentAPI || window.electronAPI;
}

function domainApi() {
  return window.codeAgentDomainAPI || window.domainAPI;
}

export function invoke<K extends keyof IpcInvokeHandlers>(
  channel: K,
  ...args: Parameters<IpcInvokeHandlers[K]>
): ReturnType<IpcInvokeHandlers[K]> {
  return commandApi()?.invoke(channel, ...args) as ReturnType<IpcInvokeHandlers[K]>;
}

/**
 * 逃生入口：调用尚未进 IpcInvokeHandlers 联合类型的合法通道（如 skill:* / command:*）。
 * channel/args 显式 string/unknown，把"通道注册表未覆盖"这一事实收口到一个具名边界，
 * 避免在各 store/组件里散落 `as any`。通道补进注册表后即可改回类型安全的 invoke。
 */
export function unsafeInvoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> | undefined {
  const raw = commandApi()?.invoke as
    | ((channel: string, ...args: unknown[]) => Promise<T>)
    | undefined;
  return raw?.(channel, ...args);
}

type SnapshotRequiredHandler = IpcEventHandlers[typeof IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED];

const snapshotRequiredHandlers = new Set<SnapshotRequiredHandler>();
const lastSnapshotRequestBySession = new Map<string, string>();

function notifySnapshotRequired(event: Parameters<SnapshotRequiredHandler>[0]): void {
  const key = `${event.streamEpoch}:${event.watermark}:${event.reason}`;
  const sessionKey = event.sessionId ?? '__global__';
  if (lastSnapshotRequestBySession.get(sessionKey) === key) return;
  lastSnapshotRequestBySession.set(sessionKey, key);
  if (lastSnapshotRequestBySession.size > 256) {
    const oldest = lastSnapshotRequestBySession.keys().next().value;
    if (oldest !== undefined) lastSnapshotRequestBySession.delete(oldest);
  }
  snapshotRequiredHandlers.forEach((handler) => {
    try {
      void Promise.resolve(handler(event)).catch((error) => {
        console.error('[ipcService] Failed to refresh agent stream snapshot', error);
      });
    } catch (error) {
      console.error('[ipcService] Failed to request agent stream snapshot', error);
    }
  });
}

// Each listener keeps its own duplicate ledger, but gaps are page-wide. A listener whose
// effect re-subscribes mid-run has missed nothing the page already received; reading
// its first frame as a gap forced a session reload into the live draft on every resubscribe.
// The record lives as long as some agent event listener does.
const deliveredSeqByStream = new Map<string, number>();
let agentEventListeners = 0;

const LIFECYCLE_AGENT_EVENTS: ReadonlySet<string> = new Set([
  'agent_complete',
  'agent_cancelled',
  'error',
  'turn_end',
  'task_complete',
  'subagent_run_end',
]);

function createSequencedAgentEventDispatcher(
  callback: IpcEventHandlers[typeof IPC_CHANNELS.AGENT_EVENT],
): IpcEventHandlers[typeof IPC_CHANNELS.AGENT_EVENT] {
  let activeStreamEpoch: string | undefined;
  const lastSeqBySession = new Map<string, number>();
  const lastPermissionSeqByRequest = new Map<string, number>();
  const lastTurnStartSeqBySession = new Map<string, number>();
  const deliveredLifecycleSeqs = new Set<string>();

  const rememberLifecycleSeq = (lifecycleKey: string): void => {
    deliveredLifecycleSeqs.add(lifecycleKey);
    if (deliveredLifecycleSeqs.size > 512) {
      const oldest = deliveredLifecycleSeqs.values().next().value;
      if (oldest !== undefined) {
        deliveredLifecycleSeqs.delete(oldest);
      }
    }
  };

  return (event) => {
    // stream_end 是渲染层本地哨兵：httpTransport 在 per-run 流结束时会合成它
    // （全仓唯一生产者，且不在 AgentEventType 契约联合里），宿主从不发、也不占
    // per-session 序列号。它若按「最后见到 +1」记进宿主序列账，宿主下一个广播
    // （run 收线后补播的 permission_request 等，N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO）
    // 会拿到同一个号而被当成重复丢掉——后台任务的审批卡在活页上永远不升级。
    // 消费方（lifecycle/permission queue/halo）只把它当终态信号，从不按 seq 排序。
    if ((event.type as string) === 'stream_end') {
      callback(event);
      return;
    }
    // task_start 是 run 流里宿主直发的首帧，不带 streamEpoch/seq，却携带本次发送的
    // clientMessageId——发送占位靠它确认「这一条已被受理」。只放行带身份的 task_start，
    // 且不碰序列账（activeStreamEpoch/lastSeqBySession）、不触发快照补拉；其余缺
    // epoch/seq 的事件照旧丢弃，已带 epoch/seq 的 task_start 走下面的正常序列路径。
    if ((event.type as string) === 'task_start' && !event.streamEpoch && event.seq === undefined) {
      const data: unknown = event.data;
      const record = data && typeof data === 'object' ? data as Record<string, unknown> : undefined;
      const taskSessionId = event.sessionId || record?.sessionId;
      if (typeof taskSessionId === 'string' && taskSessionId.length > 0
        && typeof record?.clientMessageId === 'string' && record.clientMessageId.length > 0) {
        callback(event);
        return;
      }
    }
    // Mirrored task_start arrives over /api/events before prePersistUserMessage commits the new user
    // row to SQLite. Do not fire a sequence_gap snapshot reload on task_start (which would read a stale
    // pre-persist DB snapshot with activeRun:true and light the finished previous reply); leave any gap
    // intact so the immediately following persisted user message / turn_start triggers the reload cleanly.
    if (
      (event.type as string) === 'task_start'
      && typeof event.streamEpoch === 'string' && event.streamEpoch.length > 0
      && typeof event.sessionId === 'string' && event.sessionId.length > 0
      && Number.isInteger(event.seq) && (event.seq as number) > 0
      && (activeStreamEpoch === undefined || activeStreamEpoch === event.streamEpoch)
    ) {
      activeStreamEpoch = event.streamEpoch;
      const prev = lastSeqBySession.get(event.sessionId);
      if (prev !== undefined && (event.seq as number) <= prev) {
        recordStreamingPerformanceCounter('stream.ipc.duplicate_dropped');
        return;
      }
      if ((prev === undefined && event.seq === 1) || (prev !== undefined && event.seq === prev + 1)) {
        lastSeqBySession.set(event.sessionId, event.seq as number);
      }
      callback(event);
      return;
    }
    // EventBridge 原样转发 background_task_ledger_changed：只有 type/data/timestamp/sessionId，
    // 没有 streamEpoch/seq。正常完成的终态只在这条推送上，listTasks 一直失败时它是停止键
    // 能收回的唯一事实。给它补进共享序号会和 /api/run 的批次交错，后面的真事件会被当成
    // 重复丢掉。不带序号的这一条直接交给消费方，不碰序列账、不触发快照。已带 epoch/seq
    // 的仍走下面的正常路径。
    // 契约里 taskId 必填（BackgroundTaskLedgerChangedData）；缺 taskId 的畸形副本照旧丢弃。
    if ((event.type as string) === 'background_task_ledger_changed' && !event.streamEpoch && event.seq === undefined) {
      const ledgerData: unknown = event.data;
      const taskId = ledgerData && typeof ledgerData === 'object' ? (ledgerData as Record<string, unknown>).taskId : undefined;
      if (typeof taskId === 'string' && taskId.length > 0) callback(event);
      return;
    }
    const { streamEpoch, sessionId, seq } = event;
    if (
      typeof streamEpoch !== 'string'
      || streamEpoch.length === 0
      || typeof sessionId !== 'string'
      || sessionId.length === 0
      || !Number.isInteger(seq)
      || seq <= 0
    ) {
      return;
    }
    if (activeStreamEpoch !== undefined && streamEpoch !== activeStreamEpoch) {
      lastSeqBySession.clear();
      lastPermissionSeqByRequest.clear();
      lastTurnStartSeqBySession.clear();
      deliveredLifecycleSeqs.clear();
      notifySnapshotRequired({
        transport: streamEpoch.startsWith('http:') ? 'http-sse' : 'native-ipc',
        streamEpoch,
        sessionId,
        watermark: seq,
        reason: 'epoch_changed',
      });
    }
    activeStreamEpoch = streamEpoch;

    // /api/run and /api/events share a host cursor but arrive independently.
    // A later global event (e.g. detached background task output on /api/events)
    // can overtake a live approval or the foreground turn's agent_complete on /api/run.
    const requestId = event.type === 'permission_request' ? event.data?.id : undefined;
    const permissionKey = typeof requestId === 'string' ? `${sessionId}:${requestId}` : undefined;
    const lifecycleKey = LIFECYCLE_AGENT_EVENTS.has(event.type) ? `${sessionId}:${seq}` : undefined;
    const lastSeq = lastSeqBySession.get(sessionId);
    const dedupeSeq = permissionKey ? lastPermissionSeqByRequest.get(permissionKey) : lastSeq;
    if (dedupeSeq !== undefined && seq <= dedupeSeq) {
      // This wake-up reads current host state by session, so arrival order and duplicates are harmless.
      // So does a surface event. A takeover signal says when it happened, and its consumer orders by that.
      if (event.type === 'schedule_draft_requested' || event.type === 'surface_execution' || event.type === 'cua_takeover') {
        callback(event);
        return;
      }
      if (lifecycleKey) {
        const lastTurnStartSeq = lastTurnStartSeqBySession.get(sessionId) ?? 0;
        if (!deliveredLifecycleSeqs.has(lifecycleKey) && seq >= lastTurnStartSeq) {
          rememberLifecycleSeq(lifecycleKey);
          callback(event);
          return;
        }
      }
      if (permissionKey) console.debug('[ipcService] Permission event dropped', {
        reason: 'permission_request_sequence_duplicate', requestId, seq, lastSeq: dedupeSeq,
      });
      recordStreamingPerformanceCounter('stream.ipc.duplicate_dropped');
      return;
    }
    const streamKey = `${streamEpoch}:${sessionId}`;
    const delivered = Math.max(lastSeq ?? 0, deliveredSeqByStream.get(streamKey) ?? 0);
    deliveredSeqByStream.set(streamKey, Math.max(delivered, seq));
    if (seq > delivered + 1) {
      notifySnapshotRequired({
        transport: streamEpoch.startsWith('http:') ? 'http-sse' : 'native-ipc',
        streamEpoch,
        sessionId,
        watermark: seq,
        reason: 'sequence_gap',
      });
    }
    if (permissionKey) {
      lastPermissionSeqByRequest.set(permissionKey, seq);
      if (lastPermissionSeqByRequest.size > 256) {
        const oldest = lastPermissionSeqByRequest.keys().next().value;
        if (oldest !== undefined) {
          lastPermissionSeqByRequest.delete(oldest);
          console.debug('[ipcService] Permission history evicted', { reason: 'permission_history_capacity' });
        }
      }
    }
    if (event.type === 'turn_start') {
      lastTurnStartSeqBySession.set(sessionId, seq);
    }
    if (lifecycleKey) {
      rememberLifecycleSeq(lifecycleKey);
    }
    lastSeqBySession.set(sessionId, Math.max(lastSeq ?? 0, seq));

    callback(event);
  };
}

export function on<K extends keyof IpcEventHandlers>(
  channel: K,
  callback: IpcEventHandlers[K]
): (() => void) | undefined {
  const api = commandApi();
  if (channel === IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED) {
    const snapshotCallback = callback as SnapshotRequiredHandler;
    snapshotRequiredHandlers.add(snapshotCallback);
    const unsubscribeBridge = api?.on(
      IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED,
      snapshotCallback,
    );
    return () => {
      snapshotRequiredHandlers.delete(snapshotCallback);
      unsubscribeBridge?.();
    };
  }
  if (!api) return undefined;

  if (channel !== IPC_CHANNELS.AGENT_EVENT) {
    const unsubscribe = api.on(channel, callback);
    return unsubscribe;
  }

  const agentEventCallback = callback as IpcEventHandlers[typeof IPC_CHANNELS.AGENT_EVENT];
  const sequencedCallback = createSequencedAgentEventDispatcher(agentEventCallback);
  const unsubscribe = api.on(IPC_CHANNELS.AGENT_EVENT, sequencedCallback);
  const batchCallback: IpcEventHandlers[typeof IPC_CHANNELS.AGENT_EVENT_BATCH] = (events) => {
    recordStreamingPerformanceCounter('stream.ipc.batch_received');
    recordStreamingPerformanceCounter('stream.ipc.batch_events', events.length);
    events.forEach((event) => sequencedCallback(event));
  };
  const unsubscribeBatch = api.on(IPC_CHANNELS.AGENT_EVENT_BATCH, batchCallback);
  agentEventListeners += 1;
  let subscribed = true;

  return () => {
    unsubscribe?.();
    unsubscribeBatch?.();
    if (!subscribed) return;
    subscribed = false;
    agentEventListeners -= 1;
    if (agentEventListeners === 0) deliveredSeqByStream.clear();
  };
}

export function off<K extends keyof IpcEventHandlers>(
  channel: K,
  callback: IpcEventHandlers[K]
): void {
  commandApi()?.off(channel, callback);
}

export function getPathForFile(file: File): string | Promise<string> | undefined {
  return commandApi()?.getPathForFile(file);
}

export function extractPdfText(filePath: string): Promise<{ text: string; pageCount: number }> | undefined {
  return commandApi()?.extractPdfText(filePath);
}

export function extractExcelText(filePath: string): Promise<{ text: string; sheetCount: number; rowCount: number }> | undefined {
  return commandApi()?.extractExcelText(filePath);
}

export function extractExcelJson(filePath: string) {
  return commandApi()?.extractExcelJson(filePath);
}

export function extractDocxHtml(filePath: string) {
  return commandApi()?.extractDocxHtml(filePath);
}

export function transcribeSpeech(
  audioData: string,
  mimeType: string,
  options?: SpeechTranscribeOptions,
): Promise<SpeechTranscribeResult> | undefined {
  const api = commandApi();
  return options === undefined
    ? api?.transcribeSpeech(audioData, mimeType)
    : api?.transcribeSpeech(audioData, mimeType, options);
}

export function isAvailable(): boolean {
  return !!commandApi();
}

/**
 * 域 IPC 失败时抛出的错误，**保留宿主给的 error.code**。
 *
 * 宿主侧对已知错误类（ConversationBranchError / SessionForkError 等）会把 code 原样放进
 * 信封（见 session.ipc.ts 的 catch）。此前这里只取 message 重新包 Error，code 在这一跳被丢掉，
 * 于是渲染层想区分「预期状态」和「真故障」只能去抠 message 字符串——按名字枚举，改个文案就失效。
 * 现在 code 跟着错误走，调用方按 code 判定即可。
 */
export class DomainInvokeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DomainInvokeError';
  }
}

async function invokeDomainRaw<T = unknown>(
  domain: string,
  action: string,
  payload?: unknown
): Promise<T> {
  const response = await domainApi()?.invoke<T>(domain, action, payload);
  if (!response?.success) {
    throw new DomainInvokeError(
      response?.error?.code || 'INTERNAL_ERROR',
      response?.error?.message || `${domain}:${action} failed`,
    );
  }
  return response.data as T;
}

/**
 * 只读类 action（get / list 前缀）才参与在途去重——这些幂等读在挂载期被多个
 * 组件并发触发（如 settings get 13 次），共享同一 Promise 安全且显著减少请求。
 * 写操作（set / create / update / delete 等）返回 null，绝不去重。
 */
const domainWriteGenerations = new Map<string, number>();

function dedupeKeyForDomainInvoke(domain: string, action: string, payload?: unknown): string | null {
  if (!/^(get|list)/.test(action)) {
    return null;
  }
  // Host drain settlements bypass renderer writes. A post-settlement list must
  // not reuse a snapshot taken before the next queued message started.
  if (domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list') return null;
  return `${domain}:${domainWriteGenerations.get(domain) ?? 0}:${action}:${payload === undefined ? '' : JSON.stringify(payload)}`;
}

const dedupedInvokeDomain = createInflightDedupe(invokeDomainRaw, dedupeKeyForDomainInvoke);

export async function invokeDomain<T = unknown>(
  domain: string,
  action: string,
  payload?: unknown
): Promise<T> {
  const result = await dedupedInvokeDomain(domain, action, payload) as T;
  // A pre-write read can still be in flight when a mutation succeeds. Subsequent
  // refreshes must start a new request rather than share that older snapshot.
  if (!/^(get|list)/.test(action)) {
    domainWriteGenerations.set(domain, (domainWriteGenerations.get(domain) ?? 0) + 1);
  }
  return result;
}

export const ipcService = {
  invoke,
  unsafeInvoke,
  invokeDomain,
  on,
  off,
  getPathForFile,
  get discardUploadedFiles() { return commandApi()?.discardUploadedFiles; },
  get uploadFolderBatch() { return commandApi()?.uploadFolderBatch; },
  extractPdfText,
  extractExcelText,
  extractExcelJson,
  extractDocxHtml,
  transcribeSpeech,
  isAvailable,
};

export default ipcService;
