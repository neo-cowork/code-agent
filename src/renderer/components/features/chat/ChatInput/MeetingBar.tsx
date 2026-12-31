// ============================================================================
// MeetingBar —「记这场会」录制条（N-MEETING-SESSION）：输入框上方，L3 上下文层，组件自闸。
// 记录中：计时 · 暂停 · 结束；静音到提醒线变提醒文案；自动结束后告诉用户为什么结束。
// 同步策略：经 meetingSessionStore 引用计数控制器共享单条 Host 推送订阅与收敛轮询，
// 多实例挂载无重复订阅/轮询且卸载不误清 composerNoticeStore 槽位；
// lastEnded/error/dismiss 严格按当前会话隔离。
// ============================================================================

import React, { useEffect, useState } from 'react';
import { CircleStop, Mic, Pause, Play } from 'lucide-react';
import { MEETING_SESSION_LIMITS } from '@shared/constants';
import {
  registerMeetingBarSession,
  releaseMeetingBarSlotClaim,
  retainMeetingSync,
  selectVisibleLastEnded,
  selectVisibleMeetingError,
  setMeetingBarSlotClaim,
  unregisterMeetingBarSession,
  useMeetingSessionStore,
} from '../../../../stores/meetingSessionStore';
import { useAppStore } from '../../../../stores/appStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { useI18n } from '../../../../hooks/useI18n';

const MIN = 60_000;

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(total % 60)}` : `${pad(m)}:${pad(total % 60)}`;
}

function isDocumentCurrentlyVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState !== 'hidden';
}

const barButton = 'flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-white/10 disabled:opacity-50';

export interface MeetingBarProps {
  /** 可选覆盖当前会话 ID（缺省从 sessionStore 读取，供单测精准验证会话隔离） */
  sessionId?: string | null;
}

export const MeetingBar: React.FC<MeetingBarProps> = ({ sessionId }) => {
  const { t } = useI18n();
  const text = t.meetingBar;
  const storeSessionId = useSessionStore((s) => s.currentSessionId);
  const effectiveSessionId = sessionId !== undefined ? sessionId : storeSessionId;
  const [instanceId] = useState(() => Symbol('meeting-bar'));

  const status = useMeetingSessionStore((s) => s.status);
  const busy = useMeetingSessionStore((s) => s.busy);
  const error = useMeetingSessionStore((s) => s.error);
  const errorSessionId = useMeetingSessionStore((s) => s.errorSessionId);
  const dismissedEndedId = useMeetingSessionStore((s) => s.dismissedEndedId);
  const endedSessionById = useMeetingSessionStore((s) => s.endedSessionById);
  const activeSessionId = useMeetingSessionStore((s) => s.activeSessionId);
  const start = useMeetingSessionStore((s) => s.start);
  const pause = useMeetingSessionStore((s) => s.pause);
  const resume = useMeetingSessionStore((s) => s.resume);
  const stop = useMeetingSessionStore((s) => s.stop);
  const dismiss = useMeetingSessionStore((s) => s.dismiss);
  const dismissUpcoming = useMeetingSessionStore((s) => s.dismissUpcoming);

  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const openMeetingPage = useAppStore((s) => s.openMeetingPage);
  const current = status?.current ?? null;
  const active = Boolean(current);

  const [now, setNow] = useState(() => Date.now());
  const [isVisible, setIsVisible] = useState(isDocumentCurrentlyVisible);

  // 同步当前会话 ID，双实例卸载其一时自动恢复存活实例的 activeSessionId
  useEffect(() => {
    registerMeetingBarSession(instanceId, effectiveSessionId);
  }, [effectiveSessionId, instanceId]);

  // 引用计数加入共享 Host 推送订阅与收敛轮询（多实例不重复订阅/双倍轮询，全卸载必清理）
  useEffect(() => retainMeetingSync(), []);

  // 仅用于暂停/恢复本地 1s 计时显示
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      const nextVisible = document.visibilityState !== 'hidden';
      setIsVisible(nextVisible);
      if (nextVisible && useMeetingSessionStore.getState().status?.current) {
        setNow(Date.now());
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // 录制计时每秒刷新（仅进行中且前台可见时运行）
  useEffect(() => {
    if (!active || !isVisible) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [active, isVisible]);

  const visibleError = selectVisibleMeetingError(
    { error, errorSessionId, activeSessionId },
    effectiveSessionId,
  );
  const visibleEnded = selectVisibleLastEnded(
    { status, dismissedEndedId, endedSessionById, activeSessionId },
    effectiveSessionId,
  );
  const endedVisible = Boolean(visibleEnded);
  const slotOccupied = Boolean(visibleError) || active || endedVisible;

  // 多实例安全槽位汇总：任一挂载实例占用即保持 true，卸载本实例只释放本实例声明
  useEffect(() => {
    setMeetingBarSlotClaim(instanceId, slotOccupied);
  }, [instanceId, slotOccupied]);

  useEffect(() => () => {
    releaseMeetingBarSlotClaim(instanceId);
    unregisterMeetingBarSession(instanceId);
  }, [instanceId]);

  if (visibleError) {
    return (
      <div className="px-3 pb-2" data-testid="meeting-error">
        <div className="flex items-center gap-2 whitespace-nowrap rounded-lg border border-badge-warning/30 bg-badge-warning/10 px-3 py-1.5 text-xs text-badge-warning">
          <Mic size={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{text.startFailed}</span>
          <button type="button" className={barButton} onClick={() => { dismiss(effectiveSessionId); openSettingsTab('openchronicle'); }}>{text.openSettings}</button>
          <button type="button" className={barButton} onClick={() => dismiss(effectiveSessionId)}>{text.dismiss}</button>
        </div>
      </div>
    );
  }

  if (!current && status?.upcoming) {
    return (
      <div className="px-3 pb-2" data-testid="meeting-upcoming">
        <div className="flex items-center gap-2 whitespace-nowrap rounded-lg border border-badge-info/30 bg-badge-info/10 px-3 py-1.5 text-xs text-badge-info">
          <Mic size={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {text.upcoming.replace('{title}', status.upcoming.title)} · {text.upcomingConsent}
          </span>
          <button type="button" className={barButton} disabled={busy} onClick={() => void start(effectiveSessionId)}>{text.upcomingStart}</button>
          <button type="button" className={barButton} disabled={busy} onClick={() => void dismissUpcoming(effectiveSessionId)}>{text.dismiss}</button>
        </div>
      </div>
    );
  }

  if (!current) {
    // 手动结束也提示：散会后从这里进会议页看纪要（N-MEETING-PAGE）
    if (!visibleEnded?.endReason) return null;
    const msg = text.ended[visibleEnded.endReason]
      .replace('{minutes}', String(MEETING_SESSION_LIMITS.SILENCE_END_MS / MIN))
      .replace('{hours}', String(MEETING_SESSION_LIMITS.MAX_DURATION_MS / (60 * MIN)));
    return (
      <div className="px-3 pb-2" data-testid="meeting-ended">
        <div className="flex items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-600/40 bg-zinc-800/60 px-3 py-1.5 text-xs text-zinc-300">
          <Mic size={13} className="shrink-0 text-zinc-400" />
          <span className="min-w-0 flex-1 truncate">{visibleEnded.title} · {msg}</span>
          <button type="button" className={barButton} data-testid="meeting-bar-open-page" onClick={() => { dismiss(effectiveSessionId); openMeetingPage(visibleEnded.id); }}>{t.library.meetings.openPage}</button>
          <button type="button" className={barButton} onClick={() => dismiss(effectiveSessionId)}>{text.dismiss}</button>
        </div>
      </div>
    );
  }

  const paused = current.state === 'paused';
  const warn = !paused && status?.silenceWarning;
  const silenceMin = Math.floor((status?.silenceMs ?? 0) / MIN);
  const remainMin = Math.max(1, Math.ceil((MEETING_SESSION_LIMITS.SILENCE_END_MS - (status?.silenceMs ?? 0)) / MIN));
  return (
    <div className="px-3 pb-2" data-testid="meeting-bar">
      <div className={`flex items-center gap-2 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs ${warn ? 'border-badge-warning/30 bg-badge-warning/10 text-badge-warning' : 'border-badge-danger/30 bg-badge-danger/10 text-badge-danger'}`}>
        <span className={`h-2 w-2 shrink-0 rounded-full ${paused ? 'bg-zinc-400' : 'bg-badge-danger animate-pulse'}`} aria-hidden />
        <span className="shrink-0 font-medium">{paused ? text.paused : text.recording} {formatElapsed(now - current.startedAtMs)}</span>
        <span className="min-w-0 flex-1 truncate opacity-80">
          {warn ? text.silenceWarning.replace('{minutes}', String(silenceMin)).replace('{remain}', String(remainMin)) : current.title}
        </span>
        <button type="button" className={barButton} disabled={busy} onClick={() => void (paused ? resume(effectiveSessionId) : pause(effectiveSessionId))}>
          {paused ? <Play size={12} /> : <Pause size={12} />}
          {paused ? text.resume : text.pause}
        </button>
        <button type="button" className={barButton} disabled={busy} onClick={() => void stop(effectiveSessionId)}>
          <CircleStop size={12} />
          {text.stop}
        </button>
      </div>
    </div>
  );
};
