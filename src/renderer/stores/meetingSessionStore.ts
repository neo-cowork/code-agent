// ============================================================================
// 「记这场会」状态（N-MEETING-SESSION）：+ 菜单开始，输入框上方录制条显示与操作
// 单一真源：
// - 分离 mutationEpoch / refreshSeq + 宿主 (epoch, version) + generation 世代号，严防旧响应倒灌；
// - 错误保留真实分类（兼容下划线错误码），仅在真正恢复/新操作/显式 dismiss 时清理；
// - start() 发起时锁定归属 sessionId，lastEnded / error / dismiss 按会话严格隔离；
// - 结构等值守卫防无谓重渲染；
// - 引用计数共享推送订阅、可见性/轮询控制器与 composerNoticeStore 槽位汇总（多实例安全）。
// ============================================================================

import { create } from 'zustand';
import { RENDERER_POLLING } from '@shared/constants';
import { IPC_CHANNELS } from '@shared/ipc';
import type {
  AudioCaptureMissingPrerequisiteCode,
  MeetingRecord,
  MeetingSessionStatus,
  MeetingUpcoming,
} from '@shared/contract/audioCapture';
import {
  dismissMeetingUpcoming,
  getMeetingStatus,
  isNativeDesktopAvailable,
  pauseMeeting,
  resumeMeeting,
  startMeeting,
  stopMeeting,
} from '../services/nativeDesktop';
import ipcService from '../services/ipcService';
import { useComposerNoticeStore } from './composerNoticeStore';
import { getApiBaseUrl, hasNativeBridge } from '../api/transport';
import { useServerConnectionStore } from './serverConnectionStore';

type MeetingErrorCategory =
  | 'prerequisite'
  | 'permission'
  | 'network'
  | 'timeout'
  | 'audio'
  | 'service'
  | 'unknown';

export type MeetingActionName = 'start' | 'pause' | 'resume' | 'stop' | 'dismissUpcoming';

export interface MeetingErrorInfo {
  code: string;
  category: MeetingErrorCategory;
  message: string;
}

const PREREQUISITE_CODES = new Set<string>([
  'recorder_missing',
  'system_audio_helper_missing',
  'transcription_engine_missing',
  'transcription_model_missing',
  'voice_detection_missing',
  'voice_detection_unsupported',
] satisfies AudioCaptureMissingPrerequisiteCode[]);

const MAX_TRACKED_MEETING_OWNERS = 32;
/** 桌面端缺失 IPC 推送总线时的降级兜底轮询间隔（远低于旧 30s 常驻频率） */
const IDLE_FALLBACK_POLL_MS = RENDERER_POLLING.MAX_BACKOFF * 4;

function normalizeErrorCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(trimmed)) {
    return trimmed.toLowerCase().replace(/-/g, '_');
  }
  return '';
}

function classifyMeetingError(err: unknown): MeetingErrorInfo {
  const rawMessage = err instanceof Error
    ? err.message.trim()
    : typeof err === 'string'
      ? err.trim()
      : '';
  const rawCode = typeof (err as { code?: unknown } | null)?.code === 'string'
    ? (err as { code: string }).code.trim()
    : '';
  const normalizedMsgCode = normalizeErrorCode(rawMessage);
  const normalizedErrCode = normalizeErrorCode(rawCode);
  // 下划线/连字符拆为空格，避免 JS \b 把 `_` 当单词字符导致 PERMISSION_DENIED 等漏分类
  const searchable = `${rawCode} ${rawMessage}`.toLowerCase().replace(/[_-]+/g, ' ');

  if (PREREQUISITE_CODES.has(rawMessage)) {
    return { code: rawMessage, category: 'prerequisite', message: rawMessage };
  }
  if (PREREQUISITE_CODES.has(rawCode)) {
    return { code: rawCode, category: 'prerequisite', message: rawMessage || rawCode };
  }
  if (
    err instanceof Error && err.name === 'AbortError'
    || /\b(timeout|timed out|etimedout|deadline)\b/.test(searchable)
  ) {
    return {
      code: normalizedErrCode || normalizedMsgCode || 'request_timeout',
      category: 'timeout',
      message: rawMessage || 'request_timeout',
    };
  }
  if (/\b(permission|denied|not authorized|unauthorized|forbidden|eacces|eperm|401|403)\b/.test(searchable)) {
    return {
      code: normalizedErrCode || normalizedMsgCode || 'permission_denied',
      category: 'permission',
      message: rawMessage || 'permission_denied',
    };
  }
  if (
    /\b(failed to fetch|network|econnrefused|econnreset|enotfound|offline|load failed|http error|502|503|504)\b/.test(searchable)
    || /request failed \(5\d\d\)/.test(searchable)
  ) {
    return {
      code: normalizedErrCode || normalizedMsgCode || 'network_error',
      category: 'network',
      message: rawMessage || 'network_error',
    };
  }
  if (/\b(audio|microphone|recorder|capture|sox|whisper|vad)\b/.test(searchable)) {
    return {
      code: normalizedErrCode || normalizedMsgCode || 'audio_error',
      category: 'audio',
      message: rawMessage || 'audio_error',
    };
  }
  if (normalizedErrCode || normalizedMsgCode) {
    const code = normalizedErrCode || normalizedMsgCode;
    return {
      code,
      category: 'service',
      message: rawMessage || code,
    };
  }
  const httpMatch = rawMessage.match(/\b([45]\d\d)\b/);
  if (httpMatch) {
    return {
      code: `http_${httpMatch[1]}`,
      category: 'service',
      message: rawMessage,
    };
  }
  return {
    code: 'unknown_error',
    category: 'unknown',
    message: rawMessage || 'unknown_error',
  };
}

function isMeetingRecordEqual(a: MeetingRecord | null | undefined, b: MeetingRecord | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id
    && a.title === b.title
    && a.startedAtMs === b.startedAtMs
    && a.endedAtMs === b.endedAtMs
    && a.state === b.state
    && a.endReason === b.endReason
  );
}

function isMeetingUpcomingEqual(
  a: MeetingUpcoming | null | undefined,
  b: MeetingUpcoming | null | undefined,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return true;
  if (!left || !right) return false;
  return left.id === right.id && left.title === right.title && left.startAtMs === right.startAtMs;
}

function isMeetingStatusEqual(
  a: MeetingSessionStatus | null,
  b: MeetingSessionStatus | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.silenceMs === b.silenceMs
    && a.silenceWarning === b.silenceWarning
    && isMeetingRecordEqual(a.current, b.current)
    && isMeetingRecordEqual(a.lastEnded, b.lastEnded)
    && isMeetingUpcomingEqual(a.upcoming, b.upcoming)
  );
}

function pruneSessionMap(
  record: Record<string, string | null>,
  addKey: string,
  addValue: string | null,
): Record<string, string | null> {
  const entries = Object.entries(record);
  const next: Record<string, string | null> = {};
  const start = entries.length >= MAX_TRACKED_MEETING_OWNERS
    ? entries.length - MAX_TRACKED_MEETING_OWNERS + 1
    : 0;
  for (let i = start; i < entries.length; i += 1) {
    const [k, v] = entries[i];
    next[k] = v;
  }
  next[addKey] = addValue;
  return next;
}

function shouldClearErrorOnStatus(
  prev: Pick<MeetingSessionState, 'status' | 'error' | 'errorDetail' | 'errorSessionId' | 'errorAction'>,
  nextStatus: MeetingSessionStatus,
  source: 'refresh' | 'push' | 'mutation',
): boolean {
  if (prev.error === null && prev.errorDetail === null && prev.errorSessionId === null) {
    return false;
  }
  if (source === 'mutation') return true;

  // 1. 按失败动作精准判定目标态是否已达成
  const action = prev.errorAction;
  if (action === 'start') {
    if (nextStatus.current?.state === 'recording') return true;
  } else if (action === 'resume') {
    if (nextStatus.current?.state === 'recording' || nextStatus.current === null) return true;
  } else if (action === 'pause') {
    if (nextStatus.current?.state === 'paused' || nextStatus.current === null) return true;
  } else if (action === 'stop') {
    if (nextStatus.current === null) return true;
  } else if (action === 'dismissUpcoming') {
    if (!nextStatus.upcoming) return true;
  } else {
    if (nextStatus.current?.state === 'recording') return true;
    if (prev.status?.current?.state === 'paused' && nextStatus.current === null) return true;
  }

  // 2. 瞬态网络/超时错：仅主动 refresh 连通恢复或状态发生实质跃迁时清错；同状态重复 push 绝不清错
  const category = prev.errorDetail?.category;
  if (category === 'network' || category === 'timeout') {
    if (source === 'refresh' || !isMeetingStatusEqual(prev.status, nextStatus)) {
      return true;
    }
  }
  return false;
}

export interface MeetingSessionState {
  status: MeetingSessionStatus | null;
  busy: boolean;
  /** 开始/继续失败码（前置缺失码或分类错误码） */
  error: string | null;
  /** 保留真实错误分类与原始信息 */
  errorDetail: MeetingErrorInfo | null;
  /** 产生 error 时所处会话 ID，避免切换会话串味 */
  errorSessionId: string | null | undefined;
  /** 产生 error 的具体动作，用于按目标态精准决定何时清错 */
  errorAction: MeetingActionName | null;
  /** 用户已看过的那场结束提示（避免每次刷新又弹一遍） */
  dismissedEndedId: string | null;
  /** 结束提示按会议 ID 绑定归属会话（sessionId），切换会话不残留 */
  endedSessionById: Record<string, string | null>;
  /** 当前活跃聊天会话 ID（由 MeetingBar 同步） */
  activeSessionId: string | null;
  setActiveSession: (sessionId: string | null) => void;
  applyPushedStatus: (status: MeetingSessionStatus) => void;
  refresh: () => Promise<void>;
  start: (originSessionId?: string | null) => Promise<void>;
  pause: (originSessionId?: string | null) => Promise<void>;
  resume: (originSessionId?: string | null) => Promise<void>;
  stop: (originSessionId?: string | null) => Promise<void>;
  dismiss: (targetSessionId?: string | null) => void;
  dismissUpcoming: (originSessionId?: string | null) => Promise<void>;
  classifyError: (err: unknown) => MeetingErrorInfo;
  reset: () => void;
}

export function selectVisibleMeetingError(
  state: Pick<MeetingSessionState, 'error' | 'errorSessionId' | 'activeSessionId'>,
  sessionId: string | null = state.activeSessionId,
): string | null {
  if (!state.error) return null;
  const owner = state.errorSessionId === undefined ? state.activeSessionId : state.errorSessionId;
  return owner === sessionId ? state.error : null;
}

export function selectVisibleLastEnded(
  state: Pick<MeetingSessionState, 'status' | 'dismissedEndedId' | 'endedSessionById' | 'activeSessionId'>,
  sessionId: string | null = state.activeSessionId,
): MeetingRecord | null {
  const ended = state.status?.lastEnded;
  if (!ended?.endReason || ended.id === state.dismissedEndedId) return null;
  if (ended.id in state.endedSessionById) {
    return state.endedSessionById[ended.id] === sessionId ? ended : null;
  }
  return state.activeSessionId === sessionId ? ended : null;
}

// ============================================================================
// 共享引用计数控制器（I6）：多 MeetingBar 实例复用单条 IPC 订阅、单份可见性/轮询
// 定时器以及统一的 composerNoticeStore 'meeting-status' 占用汇总，卸载任一实例绝不误清。
// ============================================================================

const slotClaims = new Map<symbol, boolean>();
const mountedInstanceSessions = new Map<symbol, string | null>();
let syncMountCount = 0;
let syncGeneration = 0;
let unsubscribeHostPush: (() => void) | undefined;
let hasSharedPushSubscription = false;
let removeVisibilityListener: (() => void) | null = null;
let unsubscribeActiveWatcher: (() => void) | null = null;
let sharedPollTimer: ReturnType<typeof setInterval> | null = null;
let lastPollIntervalMs: number | null = null;

function isDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState !== 'hidden';
}

function syncComposerSlotOccupancy(): void {
  let occupied = false;
  for (const claimed of slotClaims.values()) {
    if (claimed) {
      occupied = true;
      break;
    }
  }
  useComposerNoticeStore.getState().setSlotActive('meeting-status', occupied);
}

export function setMeetingBarSlotClaim(instanceId: symbol, occupied: boolean): void {
  if (slotClaims.get(instanceId) === occupied) return;
  slotClaims.set(instanceId, occupied);
  syncComposerSlotOccupancy();
}

export function releaseMeetingBarSlotClaim(instanceId: symbol): void {
  if (!slotClaims.delete(instanceId)) return;
  syncComposerSlotOccupancy();
}

export function registerMeetingBarSession(instanceId: symbol, sessionId: string | null): void {
  mountedInstanceSessions.delete(instanceId);
  mountedInstanceSessions.set(instanceId, sessionId);
  useMeetingSessionStore.getState().setActiveSession(sessionId);
}

export function unregisterMeetingBarSession(instanceId: symbol): void {
  if (!mountedInstanceSessions.delete(instanceId)) return;
  if (mountedInstanceSessions.size > 0) {
    let survivingSessionId: string | null = null;
    for (const sid of mountedInstanceSessions.values()) {
      survivingSessionId = sid;
    }
    useMeetingSessionStore.getState().setActiveSession(survivingSessionId);
  }
}

function clearSharedPollTimer(): void {
  if (sharedPollTimer !== null) {
    clearInterval(sharedPollTimer);
    sharedPollTimer = null;
    lastPollIntervalMs = null;
  }
}

let hasHydratedSnapshot = false;
let hasTornDownOnce = false;
let sameHostPushAllowed = true;
let refreshSeq = 0;
let recoveryGeneration = 0;
let pendingRecoveryMinTicket: number | null = null;
let unsubscribeStreamGapPush: (() => void) | undefined;
let unsubscribeServerReconnect: (() => void) | undefined;

/**
 * postDesktopAction 会议请求及无 domain bridge 时的桌面直连回退路径（nativeDesktop.ts:458, 488）始终发往当前页面同源宿主。
 * 因此 HTTP 模式下仅当配置 API 地址与当前页面同源时才消费 ipcService 会议推送；跨源配置下隔离异源推送，并回退同源轮询发现本宿主会议状态。
 */
function canUseSameHostMeetingPush(): boolean {
  if (typeof window === 'undefined') return true;
  if (hasNativeBridge()) return true;
  const configured = getApiBaseUrl().trim();
  if (!configured || configured === window.location?.origin) return true;
  try {
    return new URL(configured, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

function markRecoveryPending(): void {
  recoveryGeneration += 1;
  pendingRecoveryMinTicket = refreshSeq + 1;
}

function scheduleRecoveryRefresh(): void {
  markRecoveryPending();
  reconcileSharedPolling();
  if (syncMountCount > 0 && isDocumentVisible()) {
    void useMeetingSessionStore.getState().refresh();
  }
}

function reconcileSharedPolling(): void {
  if (syncMountCount <= 0 || !isDocumentVisible()) {
    clearSharedPollTimer();
    return;
  }
  const active = Boolean(useMeetingSessionStore.getState().status?.current);
  const nativeDesktop = isNativeDesktopAvailable();
  let targetIntervalMs: number | null = null;
  if (active || pendingRecoveryMinTicket !== null || (nativeDesktop && !hasHydratedSnapshot)) {
    // 活跃录音、待恢复缺口（序号受 pendingRecoveryMinTicket 保护，防缺口前在途旧响应提前清除）按 5s 重试
    targetIntervalMs = RENDERER_POLLING.MEETING_STATUS;
  } else if ((nativeDesktop || !sameHostPushAllowed) && !hasSharedPushSubscription) {
    // 原生桌面无推送，或跨源配置下纯 Web 隔离异源 SSE 后，按 120s（MAX_BACKOFF * 4）同源低频发现本宿主会议状态
    targetIntervalMs = IDLE_FALLBACK_POLL_MS;
  }
  if (targetIntervalMs === lastPollIntervalMs) return;
  clearSharedPollTimer();
  if (targetIntervalMs !== null) {
    lastPollIntervalMs = targetIntervalMs;
    sharedPollTimer = setInterval(() => {
      void useMeetingSessionStore.getState().refresh();
    }, targetIntervalMs);
  }
}

function teardownSharedSync(): void {
  syncGeneration += 1;
  clearSharedPollTimer();
  unsubscribeHostPush?.();
  unsubscribeHostPush = undefined;
  unsubscribeStreamGapPush?.();
  unsubscribeStreamGapPush = undefined;
  unsubscribeServerReconnect?.();
  unsubscribeServerReconnect = undefined;
  hasSharedPushSubscription = false;
  sameHostPushAllowed = true;
  removeVisibilityListener?.();
  removeVisibilityListener = null;
  unsubscribeActiveWatcher?.();
  unsubscribeActiveWatcher = null;
  syncMountCount = 0;
}

export function retainMeetingSync(): () => void {
  const mySyncGeneration = syncGeneration;
  syncMountCount += 1;
  if (syncMountCount === 1) {
    const isRemountAfterTeardown = hasTornDownOnce;
    sameHostPushAllowed = canUseSameHostMeetingPush();
    if (sameHostPushAllowed) {
      const unsub = ipcService.on(IPC_CHANNELS.MEETING_STATUS_CHANGED, (nextStatus) => {
        useMeetingSessionStore.getState().applyPushedStatus(nextStatus);
      });
      unsubscribeHostPush = unsub;
      hasSharedPushSubscription = typeof unsub === 'function';

      // SSE 重放缺口 / 宿主 streamEpoch 变更（排除首连 initial_snapshot，维持纯 Web 首载零轮询）：记录待恢复序号下限并在可见时补拉
      unsubscribeStreamGapPush = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, (payload) => {
        const reason = typeof payload === 'object' && payload !== null && 'reason' in payload
          ? (payload as { reason?: unknown }).reason
          : undefined;
        if (reason !== 'initial_snapshot') {
          scheduleRecoveryRefresh();
        }
      });

      // SSE 断线重连（eventStreamRevision >= 2 且递增；首连为 0 -> 1）：即使页面处于隐藏态也锁定新恢复序号下限，回前台必补拉
      unsubscribeServerReconnect = useServerConnectionStore.subscribe((state, prev) => {
        if (state.eventStreamRevision > prev.eventStreamRevision && state.eventStreamRevision >= 2) {
          scheduleRecoveryRefresh();
        }
      });
    } else {
      hasSharedPushSubscription = false;
    }

    if (typeof document !== 'undefined') {
      const handleVisibilityChange = () => {
        reconcileSharedPolling();
        if (isDocumentVisible()) {
          const store = useMeetingSessionStore.getState();
          if (
            isNativeDesktopAvailable()
            || !sameHostPushAllowed
            || pendingRecoveryMinTicket !== null
            || store.status?.current
          ) {
            void store.refresh();
          }
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      removeVisibilityListener = () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }

    let prevActive = Boolean(useMeetingSessionStore.getState().status?.current);
    unsubscribeActiveWatcher = useMeetingSessionStore.subscribe((state) => {
      const nextActive = Boolean(state.status?.current);
      if (nextActive !== prevActive) {
        prevActive = nextActive;
        reconcileSharedPolling();
      }
    });

    if (isRemountAfterTeardown || !sameHostPushAllowed) {
      markRecoveryPending();
    }
    if ((isNativeDesktopAvailable() || pendingRecoveryMinTicket !== null) && isDocumentVisible()) {
      void useMeetingSessionStore.getState().refresh();
    }
    reconcileSharedPolling();
  }

  let released = false;
  return () => {
    if (released || mySyncGeneration !== syncGeneration) return;
    released = true;
    syncMountCount = Math.max(0, syncMountCount - 1);
    if (syncMountCount === 0) {
      hasTornDownOnce = true;
      teardownSharedSync();
    }
  };
}

export const useMeetingSessionStore = create<MeetingSessionState>()((set, get) => {
  // 世代号（reset 递增）、变更纪元、读取序号、宿主 (epoch, version) 水位
  let storeGeneration = 0;
  let mutationEpoch = 0;
  let inFlightMutation = false;
  let appliedRefreshSeq = 0;
  let hostEpoch: string | null = null;
  let hostVersion = -1;
  let versionedProtocolSeen = false;
  let pendingStartSessionId: string | null | undefined;
  let pendingStartPreEndedId: string | null = null;
  const retiredEpochs = new Set<string>();
  const meetingOwnerById = new Map<string, string | null>();

  const rememberMeetingOwner = (id: string, sessionId: string | null, overwrite = false) => {
    if (!overwrite && meetingOwnerById.has(id)) return;
    if (!meetingOwnerById.has(id) && meetingOwnerById.size >= MAX_TRACKED_MEETING_OWNERS) {
      const oldest = meetingOwnerById.keys().next().value;
      if (oldest !== undefined) meetingOwnerById.delete(oldest);
    }
    meetingOwnerById.set(id, sessionId);
  };

  const commitStatus = (
    nextStatus: MeetingSessionStatus,
    options: {
      source: 'refresh' | 'push' | 'mutation';
      refreshTicket?: number;
      mutationRecoveryGen?: number;
      dismissEndedId?: string | null;
      ownerHint?: string | null;
      preStartLastEndedId?: string | null;
    },
  ) => {
    // 1. 纯只读准入校验：任一拦截条件命中直接返回，绝不污染 epoch / retiredEpochs / version 水位
    if (options.source === 'refresh') {
      if (options.refreshTicket !== undefined && options.refreshTicket < appliedRefreshSeq) return;
      if (
        pendingRecoveryMinTicket !== null
        && (options.refreshTicket === undefined || options.refreshTicket < pendingRecoveryMinTicket)
      ) {
        // 缺口/重连前发出的旧读取迟到：拒绝覆盖状态，且不得清除待恢复水位
        return;
      }
    }

    const incomingVersion = typeof nextStatus.version === 'number' ? nextStatus.version : null;
    if (incomingVersion === null && versionedProtocolSeen) {
      // 版本化协议生效后拒绝无 version 旧式快照倒灌
      return;
    }

    const incomingEpoch = typeof nextStatus.epoch === 'string' && nextStatus.epoch.length > 0
      ? nextStatus.epoch
      : null;
    // 一旦启用 epoch 协议，拒绝缺失 epoch 的残缺载荷污染 hostVersion
    if (hostEpoch !== null && incomingEpoch === null) {
      return;
    }
    if (incomingEpoch !== null && retiredEpochs.has(incomingEpoch)) {
      return;
    }
    const isEpochSwitch = incomingEpoch !== null && hostEpoch !== null && incomingEpoch !== hostEpoch;
    const baselineVersion = isEpochSwitch ? -1 : hostVersion;
    if (incomingVersion !== null && incomingVersion < baselineVersion) {
      return;
    }

    // 2. 全部准入校验通过，原子推进水位
    const canClearPendingRecovery =
      options.source !== 'mutation' || options.mutationRecoveryGen === recoveryGeneration;
    const needPollReconcile =
      !hasHydratedSnapshot || (canClearPendingRecovery && pendingRecoveryMinTicket !== null);
    hasHydratedSnapshot = true;
    if (incomingVersion !== null) {
      versionedProtocolSeen = true;
    }
    if (isEpochSwitch && hostEpoch !== null) {
      // 宿主重建产生新 epoch：退役旧 epoch 并重置版本水位，允许新实例从低版本号正常接管
      if (retiredEpochs.size >= 16) {
        const oldest = retiredEpochs.values().next().value;
        if (oldest !== undefined) retiredEpochs.delete(oldest);
      }
      retiredEpochs.add(hostEpoch);
      hostEpoch = incomingEpoch;
      hostVersion = -1;
    } else if (incomingEpoch !== null && hostEpoch === null) {
      hostEpoch = incomingEpoch;
    }

    if (options.source === 'refresh' && options.refreshTicket !== undefined) {
      appliedRefreshSeq = options.refreshTicket;
    } else {
      // 变更成功或宿主推送落地后，推进读取水位严格大于所有已发起的在途 refresh（避免 ticket === appliedRefreshSeq 穿透）
      appliedRefreshSeq = Math.max(appliedRefreshSeq, ++refreshSeq);
    }
    if (canClearPendingRecovery) {
      pendingRecoveryMinTicket = null;
    } else if (pendingRecoveryMinTicket !== null) {
      // 缺口前发起的旧 mutation 迟到：保留待恢复状态并同步抬高序号下限，确保后续补拉能通过准入
      pendingRecoveryMinTicket = refreshSeq + 1;
    }

    if (incomingVersion !== null && incomingVersion > hostVersion) {
      hostVersion = incomingVersion;
    }

    set((prev) => {
      const authoritativeOwner = options.source === 'mutation' && options.ownerHint !== undefined
        ? options.ownerHint
        : undefined;
      const preEndedBaseline = options.preStartLastEndedId !== undefined
        ? options.preStartLastEndedId
        : pendingStartPreEndedId;

      if (nextStatus.current?.id) {
        if (authoritativeOwner !== undefined) {
          rememberMeetingOwner(nextStatus.current.id, authoritativeOwner, true);
        } else {
          const owner = pendingStartSessionId !== undefined
            ? pendingStartSessionId
            : prev.activeSessionId;
          rememberMeetingOwner(nextStatus.current.id, owner, false);
        }
        if (pendingStartSessionId !== undefined) {
          pendingStartSessionId = undefined;
          pendingStartPreEndedId = null;
        }
      }

      let nextEndedSessionById = prev.endedSessionById;
      const endedId = nextStatus.lastEnded?.id;
      if (endedId) {
        const isPreExistingEnded = preEndedBaseline !== null && endedId === preEndedBaseline;
        if (authoritativeOwner !== undefined && !isPreExistingEnded) {
          rememberMeetingOwner(endedId, authoritativeOwner, true);
          if (prev.endedSessionById[endedId] !== authoritativeOwner) {
            nextEndedSessionById = pruneSessionMap(prev.endedSessionById, endedId, authoritativeOwner);
          }
          if (pendingStartSessionId !== undefined) {
            pendingStartSessionId = undefined;
            pendingStartPreEndedId = null;
          }
        } else if (!(endedId in prev.endedSessionById)) {
          let owner: string | null;
          if (meetingOwnerById.has(endedId)) {
            owner = meetingOwnerById.get(endedId) ?? null;
          } else if (pendingStartSessionId !== undefined && !isPreExistingEnded) {
            owner = pendingStartSessionId;
            rememberMeetingOwner(endedId, owner, false);
            pendingStartSessionId = undefined;
            pendingStartPreEndedId = null;
          } else {
            owner = prev.activeSessionId;
          }
          nextEndedSessionById = pruneSessionMap(prev.endedSessionById, endedId, owner);
        }
      }

      const nextDismissedEndedId = options.dismissEndedId !== undefined
        ? options.dismissEndedId
        : prev.dismissedEndedId;
      const statusUnchanged = isMeetingStatusEqual(prev.status, nextStatus);
      const clearError = shouldClearErrorOnStatus(prev, nextStatus, options.source);
      const endedMapChanged = nextEndedSessionById !== prev.endedSessionById;
      const dismissedChanged = nextDismissedEndedId !== prev.dismissedEndedId;

      if (statusUnchanged && !clearError && !endedMapChanged && !dismissedChanged) {
        return prev;
      }

      return {
        ...(statusUnchanged ? {} : { status: nextStatus }),
        ...(clearError ? { error: null, errorDetail: null, errorSessionId: null, errorAction: null } : {}),
        ...(endedMapChanged ? { endedSessionById: nextEndedSessionById } : {}),
        ...(dismissedChanged ? { dismissedEndedId: nextDismissedEndedId } : {}),
      };
    });
    if (needPollReconcile) {
      reconcileSharedPolling();
    }
  };

  const run = async (
    actionName: MeetingActionName,
    action: () => Promise<MeetingSessionStatus>,
    options?: {
      dismissEndedOnSuccess?: boolean;
      isStart?: boolean;
      originSessionId?: string | null;
    },
  ) => {
    if (get().busy) return;
    const gen = storeGeneration;
    const startedAtRecoveryGen = recoveryGeneration;
    mutationEpoch += 1;
    const myEpoch = mutationEpoch;
    inFlightMutation = true;
    const originSessionId = options?.originSessionId !== undefined
      ? options.originSessionId
      : get().activeSessionId;
    const preStartLastEndedId = options?.isStart
      ? (get().status?.lastEnded?.id ?? null)
      : undefined;
    if (options?.isStart) {
      pendingStartSessionId = originSessionId;
      pendingStartPreEndedId = preStartLastEndedId ?? null;
    }
    set({ busy: true, error: null, errorDetail: null, errorSessionId: null, errorAction: null });
    try {
      const nextStatus = await action();
      if (gen !== storeGeneration) return;
      const dismissId = options?.dismissEndedOnSuccess
        ? (nextStatus.lastEnded?.id ?? null)
        : undefined;
      if (options?.dismissEndedOnSuccess && dismissId) {
        // 即使 Host 推送先于 HTTP 返回落地，手动结束仍须标记 dismissedEndedId
        set((prev) => (prev.dismissedEndedId === dismissId ? prev : { dismissedEndedId: dismissId }));
      }
      commitStatus(nextStatus, {
        source: 'mutation',
        mutationRecoveryGen: startedAtRecoveryGen,
        dismissEndedId: dismissId,
        ownerHint: options?.isStart ? originSessionId : undefined,
        preStartLastEndedId,
      });
    } catch (err) {
      if (gen === storeGeneration && myEpoch === mutationEpoch) {
        const detail = classifyMeetingError(err);
        set({
          error: detail.code,
          errorDetail: detail,
          errorSessionId: originSessionId,
          errorAction: actionName,
        });
      }
    } finally {
      if (gen === storeGeneration) {
        if (options?.isStart && pendingStartSessionId === originSessionId) {
          pendingStartSessionId = undefined;
          pendingStartPreEndedId = null;
        }
        inFlightMutation = false;
        set({ busy: false });
        if (pendingRecoveryMinTicket !== null && syncMountCount > 0 && isDocumentVisible()) {
          void get().refresh();
        }
      }
    }
  };

  return {
    status: null,
    busy: false,
    error: null,
    errorDetail: null,
    errorSessionId: null,
    errorAction: null,
    dismissedEndedId: null,
    endedSessionById: {},
    activeSessionId: null,

    setActiveSession: (sessionId) => {
      set((prev) => {
        if (prev.activeSessionId === sessionId) return prev;
        let nextEndedSessionById = prev.endedSessionById;
        const unboundEndedId = prev.status?.lastEnded?.id;
        if (unboundEndedId && !(unboundEndedId in prev.endedSessionById)) {
          nextEndedSessionById = pruneSessionMap(prev.endedSessionById, unboundEndedId, prev.activeSessionId);
        }
        const nextErrorSessionId =
          prev.error !== null && prev.errorSessionId === undefined
            ? prev.activeSessionId
            : prev.errorSessionId;
        return {
          activeSessionId: sessionId,
          ...(nextEndedSessionById !== prev.endedSessionById ? { endedSessionById: nextEndedSessionById } : {}),
          ...(nextErrorSessionId !== prev.errorSessionId ? { errorSessionId: nextErrorSessionId } : {}),
        };
      });
    },

    applyPushedStatus: (pushed) => {
      commitStatus(pushed, { source: 'push' });
    },

    refresh: async () => {
      const gen = storeGeneration;
      const myMutationEpoch = mutationEpoch;
      const startedDuringMutation = inFlightMutation;
      const ticket = ++refreshSeq;
      const status = await getMeetingStatus();
      if (!status) return;
      if (gen !== storeGeneration) return;
      // 变更进行中或变更纪元已推进时，旧 refresh 不得写回状态或误清 error
      if (startedDuringMutation || inFlightMutation || myMutationEpoch < mutationEpoch) return;
      commitStatus(status, { source: 'refresh', refreshTicket: ticket });
    },

    start: (originSessionId) => run('start', () => startMeeting(), { isStart: true, originSessionId }),
    pause: (originSessionId) => run('pause', pauseMeeting, { originSessionId }),
    resume: (originSessionId) => run('resume', resumeMeeting, { originSessionId }),
    // 手动结束不用再提示「已结束」
    stop: (originSessionId) => run('stop', stopMeeting, { dismissEndedOnSuccess: true, originSessionId }),
    dismiss: (targetSessionId) => set((s) => {
      const sessionId = targetSessionId !== undefined ? targetSessionId : s.activeSessionId;
      const visibleError = selectVisibleMeetingError(s, sessionId);
      // 有错误条时 MeetingBar 只渲染错误条不渲染 ended 条；先仅清错误，绝不误吞未读结束条
      if (visibleError) {
        return { error: null, errorDetail: null, errorSessionId: null, errorAction: null };
      }
      const visibleEnded = selectVisibleLastEnded(s, sessionId);
      if (visibleEnded) {
        return { dismissedEndedId: visibleEnded.id };
      }
      return s;
    }),
    dismissUpcoming: (originSessionId) => run('dismissUpcoming', dismissMeetingUpcoming, { originSessionId }),
    classifyError: classifyMeetingError,
    reset: () => {
      storeGeneration += 1;
      mutationEpoch = 0;
      inFlightMutation = false;
      refreshSeq = 0;
      appliedRefreshSeq = 0;
      hostEpoch = null;
      hostVersion = -1;
      versionedProtocolSeen = false;
      pendingStartSessionId = undefined;
      pendingStartPreEndedId = null;
      retiredEpochs.clear();
      meetingOwnerById.clear();
      hasHydratedSnapshot = false;
      hasTornDownOnce = false;
      refreshSeq = 0;
      recoveryGeneration = 0;
      pendingRecoveryMinTicket = null;
      set({
        status: null,
        busy: false,
        error: null,
        errorDetail: null,
        errorSessionId: null,
        errorAction: null,
        dismissedEndedId: null,
        endedSessionById: {},
        activeSessionId: null,
      });
      if (syncMountCount === 0) {
        teardownSharedSync();
        slotClaims.clear();
        mountedInstanceSessions.clear();
        syncComposerSlotOccupancy();
      } else {
        // 仍有组件挂载时保留共享 IPC 订阅，仅重算轮询状态
        reconcileSharedPolling();
      }
    },
  };
});
