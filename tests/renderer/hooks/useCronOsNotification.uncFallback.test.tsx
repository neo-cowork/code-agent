// @vitest-environment jsdom
import React from 'react';
import { NotificationEnvStatusBar } from '../../../src/renderer/components/NotificationEnvStatusBar';
import { useMeetingSessionStore } from '../../../src/renderer/stores/meetingSessionStore';
import { MEETING_SESSION_LIMITS } from '../../../src/shared/constants';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_DOMAINS, type NotificationShowEvent } from '../../../src/shared/ipc';
import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { getOsNotificationPermissionSnapshot, postOsNotification } from '../../../src/renderer/utils/osNotification';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import {
  selectShowNotificationDeniedBanner,
  selectShowNotificationSettingsDot,
  useNotificationEnvFaultStore,
} from '../../../src/renderer/stores/notificationEnvFaultStore';
import { useMeetingReminderNoticeStore } from '../../../src/renderer/stores/meetingReminderNoticeStore';
import { cronCenterZh } from '../../../src/renderer/i18n/cronCenter';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useWorkbenchFocusStore } from '../../../src/renderer/stores/workbenchFocusStore';

const denialReason = 'UNUserNotificationCenter authorization request failed: UNErrorDomain 1 Notifications are not allowed';
const denial = { backend: 'unc', ok: false, reason: denialReason };
const denialReport = { mode: 'tauri', backend: 'unc', granted: false, dispatched: false, error: denialReason };
const successReport = { mode: 'tauri', backend: 'unc', dispatched: true };
const viewAction = { label: '查看', onClick: expect.any(Function) };
let uncResult: { backend: string; ok: boolean; reason?: string } = denial;
let show: ((event: NotificationShowEvent) => void) | undefined;

const invoke = vi.fn(async (command: string, _args?: Record<string, unknown>, _options?: unknown) => {
  if (command === 'post_system_notification') return uncResult;
  if (command === 'desktop_get_permission_status') return {
    schemaVersion: 1, checkedAtMs: Date.now(), platform: 'macos',
    permissions: [{ kind: 'notifications', label: 'Notifications', status: 'denied', required: false }],
    summary: { granted: 0, denied: 1, unknown: 0, unsupported: 0, wrongBundleId: 0, needsRestart: 0 },
  };
  if (command === 'desktop_open_system_settings') return true;
  if (command === 'plugin:event|listen') return 1;
  if (command === 'plugin:event|unlisten' || command === 'plugin:notification|register_listener'
    || command === 'plugin:notification|remove_listener') return;
  throw new Error(`Unexpected native invoke: ${command}`);
});

const domainInvoke = vi.fn(async (_domain: string, action: string, _payload?: unknown) => {
  if (action === 'reportClientDelivery') return { success: true, data: null };
  throw new Error(`Unexpected domain action: ${action}`);
});

const completion: NotificationShowEvent = {
  id: 'completion', title: '任务完成 - 周报', body: '周报已生成', sessionId: 'report-session',
};
const meeting: NotificationShowEvent = {
  id: 'meeting', title: '会议即将开始', body: '项目周会', sessionId: '', urgent: true,
};
const failure: NotificationShowEvent = {
  id: 'failure', title: '任务失败 - 周报', body: '周报生成失败', sessionId: 'report-session',
  urgent: true, failure: true, markSessionUnread: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  uncResult = denial;
  show = undefined;
  useMeetingSessionStore.setState({ status: null });
  useToastStore.setState({ toasts: [] });
  useMeetingReminderNoticeStore.getState().clear();
  useNotificationEnvFaultStore.getState().resetForTest();
  Object.assign(window, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: vi.fn() },
    codeAgentAPI: {
      on: (channel: string, callback: (event: NotificationShowEvent) => void) => {
        if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) show = callback;
        return () => {};
      },
    },
    domainAPI: { invoke: domainInvoke },
  });
  useAppStore.setState({
    language: 'zh', showSettings: false, showCronCenter: false, showCapabilityHub: false,
    cronCenterRunsRequested: false,
  });
  useSessionStore.setState({ currentSessionId: 'current-session' });
  useWorkbenchFocusStore.setState({ workbenchFocused: false });
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useMeetingReminderNoticeStore.getState().clear();
  useNotificationEnvFaultStore.getState().resetForTest();
  for (const key of ['__TAURI_INTERNALS__', '__TAURI_EVENT_PLUGIN_INTERNALS__', 'codeAgentAPI', 'domainAPI']) {
    Reflect.deleteProperty(window, key);
  }
});

async function resetDeniedNoticeBySuccessfulSend() {
  uncResult = { backend: 'unc', ok: true };
  await act(async () => { await postOsNotification({ title: '权限探针', body: '复位' }, { urgent: true }); });
  uncResult = denial;
  useToastStore.setState({ toasts: [] });
  useMeetingReminderNoticeStore.getState().clear();
  useNotificationEnvFaultStore.getState().resetForTest();
}

async function mount() {
  const onOpenSession = vi.fn();
  renderHook(() => useCronOsNotification(cronCenterZh.cronCenter, onOpenSession));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('plugin:event|listen',
    expect.objectContaining({ event: 'notification-clicked' }), undefined));
  await resetDeniedNoticeBySuccessfulSend();
  vi.useFakeTimers();
}

async function deliver(event: NotificationShowEvent, report: Record<string, unknown>) {
  const priorReportCount = domainInvoke.mock.calls.length;
  await act(async () => { show!(event); });
  expect(invoke).toHaveBeenCalledWith('post_system_notification', {
    id: event.id,
    title: event.title,
    body: event.body,
    ...(event.sessionId ? { sessionId: event.sessionId } : {}),
    ...(event.jobId ? { jobId: event.jobId } : {}),
    ...(event.failure ? { failure: true } : {}),
  });
  expect(domainInvoke.mock.calls.slice(priorReportCount)).toEqual([
    [IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery', report],
  ]);
}

function focusWindow() {
  vi.mocked(document.hasFocus).mockReturnValue(true);
  act(() => { window.dispatchEvent(new Event('focus')); });
}

describe('UNC authorization denial through useCronOsNotification', () => {
  it('(a) routes denial env fault to status bar + settings dot (never Toast) while keeping completion fallback', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'info', message: '任务完成 - 周报: 周报已生成', duration: 0, action: viewAction },
    ]);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('routes a real denial through the status bar action to the native notifications pane', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    await act(async () => { render(<NotificationEnvStatusBar />); });
    fireEvent.click(screen.getByRole('button', { name: '去开启' }));
    expect(invoke).toHaveBeenCalledWith('desktop_open_system_settings', { request: { kind: 'notifications' } });
    expect(screen.queryByTestId('notification-env-status-bar')).toBeNull();
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('(b) routes focused, visible meeting reminder into MeetingReminderSlot (separate from Toast)', async () => {
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await mount();
    await deliver(meeting, { ...denialReport, fallbackToast: true });
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(useMeetingReminderNoticeStore.getState().notice).toMatchObject({
      id: 'meeting',
      title: '会议即将开始',
      body: '项目周会',
      action: viewAction,
    });
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('(c) routes an unfocused meeting reminder to MeetingReminderSlot on return (never regular Toast)', async () => {
    await mount();
    await deliver(meeting, denialReport);
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);

    focusWindow();
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(useMeetingReminderNoticeStore.getState().notice).toMatchObject({
      id: 'meeting',
      title: '会议即将开始',
      body: '项目周会',
      action: viewAction,
    });
  });

  it('discards a background reminder after sleep even before suspended timers resume', async () => {
    await mount();
    await deliver(meeting, denialReport);
    vi.setSystemTime(Date.now() + 3 * 60 * 60 * 1000);
    focusWindow();
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('accepts a new reminder after an old empty snapshot, then honors a fresh empty snapshot', async () => {
    await mount();
    const empty = { current: null, silenceMs: 0, silenceWarning: false, lastEnded: null, upcoming: null };
    useMeetingSessionStore.setState({ status: empty });
    await deliver(meeting, denialReport);
    focusWindow();
    expect(useMeetingReminderNoticeStore.getState().notice?.id).toBe(meeting.id);
    useMeetingSessionStore.setState({ status: { ...empty } });
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();
  });

  it('expires the visible reminder by the host calendar deadline', async () => {
    await mount();
    useMeetingSessionStore.setState({ status: {
      current: null, silenceMs: 0, silenceWarning: false, lastEnded: null,
      upcoming: { id: 'weekly', title: meeting.body, startAtMs: Date.now() + 1000 },
    } });
    await deliver(meeting, denialReport);
    vi.advanceTimersByTime(1000);
    focusWindow();
    expect(useMeetingReminderNoticeStore.getState().notice?.id).toBe(meeting.id);
    vi.advanceTimersByTime(MEETING_SESSION_LIMITS.CALENDAR_LEAD_MS);
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();
  });

  it.each(['start', 'dismiss'])('clears visible and queued reminders on meeting %s', async (action) => {
    await mount();
    const status = {
      current: null, silenceMs: 0, silenceWarning: false, lastEnded: null,
      upcoming: { id: 'weekly', title: meeting.body, startAtMs: Date.now() + 60_000 },
    };
    const next = action === 'dismiss' ? { ...status, upcoming: null } : {
      ...status,
      current: { id: 'recording', title: meeting.body, state: 'recording' as const, startedAtMs: Date.now(), endedAtMs: null, endReason: null },
    };
    useMeetingSessionStore.setState({ status });
    await deliver(meeting, denialReport);
    useMeetingSessionStore.setState({ status: next });
    focusWindow();
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();

    useMeetingSessionStore.setState({ status });
    await deliver(meeting, { ...denialReport, fallbackToast: true });
    expect(useMeetingReminderNoticeStore.getState().notice?.id).toBe(meeting.id);
    useMeetingSessionStore.setState({ status: next });
    expect(useMeetingReminderNoticeStore.getState().notice).toBeNull();
  });

  it('(d) shows a 3-second error toast immediately for a focused, visible task failure and marks env fault separately', async () => {
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await mount();
    await deliver(failure, { ...denialReport, toastShown: true });
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'error', message: '任务失败 - 周报: 周报生成失败', duration: 3_000, action: viewAction },
    ]);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('(d) shows a 3-second error toast for an unfocused task failure only on return', async () => {
    await mount();
    await deliver(failure, denialReport);
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);

    focusWindow();
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'error', message: '任务失败 - 周报: 周报生成失败', duration: 3_000, action: viewAction },
    ]);
  });

  it('(e) replaces the previous fallback toast with the latest one without stacking denied notices', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    const first = useToastStore.getState().toasts;
    expect(first).toHaveLength(1);

    await deliver({ ...completion, id: 'next-completion', body: '新版周报已生成' }, {
      ...denialReport, fallbackToast: true,
    });
    const latest = useToastStore.getState().toasts;
    expect(latest).toMatchObject([{ message: '任务完成 - 周报: 新版周报已生成' }]);
    expect(latest[0].id).not.toBe(first[0].id);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('(f) keeps the fallback toast after 60 seconds until closed', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    const initial = useToastStore.getState().toasts;
    expect(initial).toHaveLength(1);

    vi.advanceTimersByTime(60_000);
    expect(useToastStore.getState().toasts).toEqual(initial);

    for (const t of initial) useToastStore.getState().removeToast(t.id);
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('(g) repeated denials keep env-fault status bar single and never push a denied Toast', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    await deliver({ ...completion, id: 'next-completion', body: '第二版周报已生成' }, {
      ...denialReport, fallbackToast: true,
    });
    expect(useToastStore.getState().toasts.filter((t) => t.type === 'error')).toHaveLength(0);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('(h) does not re-show the persistent status bar once dismissed, while keeping Settings red dot lit', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    useNotificationEnvFaultStore.getState().dismissBanner();

    await deliver({ ...completion, id: 'next-completion', body: '第二版周报已生成' }, {
      ...denialReport, fallbackToast: true,
    });
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'info', message: '任务完成 - 周报: 第二版周报已生成' },
    ]);
  });

  it('(i) clears env-fault state on a successful UNC send and allows one-time status bar again if later denied', async () => {
    await mount();
    await deliver(completion, { ...denialReport, fallbackToast: true });
    useNotificationEnvFaultStore.getState().dismissBanner();
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);

    uncResult = { backend: 'unc', ok: true };
    await deliver({ ...completion, id: 'recovered' }, successReport);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);

    uncResult = denial;
    await deliver({ ...completion, id: 'denied-again' }, { ...denialReport, fallbackToast: true });
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
  });

  it('(j) sets no env-fault state for a non-authorization failure reason', async () => {
    await mount();
    uncResult = { backend: 'unc', ok: false, reason: 'UNUserNotificationCenter authorization timed out' };
    await deliver(completion, {
      mode: 'tauri', backend: 'unc', error: 'UNUserNotificationCenter authorization timed out', fallbackToast: true,
    });
    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'info', message: '任务完成 - 周报: 周报已生成', duration: 0, action: viewAction },
    ]);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
    expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);
  });
});

describe('ordinary chat notifications', () => {
  const chat = { ...completion, chatNotice: { kind: 'completed', title: 'Weekly', duration: '1 min' } } as const;

  it('keeps native denials and missed failures out of the chat toast stack', async () => {
    await mount();
    await deliver(chat, denialReport);
    await deliver({ ...failure, chatNotice: { kind: 'failed' } }, denialReport);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
  });

  it('only shows successful results from other conversations in the composer', async () => {
    const { useTaskNoticeStore } = await import('../../../src/renderer/stores/taskNoticeStore');
    await mount();
    vi.mocked(document.hasFocus).mockReturnValue(true);
    invoke.mockClear();
    await act(async () => {
      show!({ ...chat, sessionId: 'current-session' });
      show!({ ...failure, chatNotice: { kind: 'failed' } });
      show!({ ...meeting, sessionId: 'current-session', chatNotice: { kind: 'decision' } });
    });
    expect(useTaskNoticeStore.getState().items).toEqual([]);
    await act(async () => { show!(chat); });
    expect(useTaskNoticeStore.getState().items).toMatchObject([{ sessionId: chat.sessionId, title: 'Weekly' }]);
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(invoke.mock.calls.some(([name]) => name === 'post_system_notification')).toBe(false);
    useTaskNoticeStore.getState().dismiss();
  });

  it('suppresses completed chatNotice banner and TaskNotice while the session has a running background task', async () => {
    const { useTaskNoticeStore } = await import('../../../src/renderer/stores/taskNoticeStore');
    const { useBackgroundTaskStore } = await import('../../../src/renderer/stores/backgroundTaskStore');
    useBackgroundTaskStore.setState({
      tasks: [{ id: 'bg-1', sessionId: chat.sessionId, status: 'running', createdAt: 100 } as never],
    });
    try {
      await mount();
      vi.mocked(document.hasFocus).mockReturnValue(true);
      invoke.mockClear();
      await act(async () => { show!(chat); });
      expect(useTaskNoticeStore.getState().items).toEqual([]);
      expect(invoke.mock.calls.some(([name]) => name === 'post_system_notification')).toBe(false);
    } finally {
      useBackgroundTaskStore.setState({ tasks: [] });
      useTaskNoticeStore.getState().dismiss();
    }
  });
});

describe('notification triage across repeated meetings', () => {
  it.each(['「项目周会」快开始了', '"Weekly team meeting" is starting soon'])('keeps only the latest reminder for %s', async title => {
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await mount();
    for (const id of ['first', 'latest']) {
      await deliver({ ...meeting, id, title }, { ...denialReport, fallbackToast: true });
      expect(useMeetingReminderNoticeStore.getState().notice).toMatchObject({ id, title });
      expect(useToastStore.getState().toasts).toEqual([]);
      expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    }
  });

  it('ignores an older permission grant after a new denial while storage is unavailable', async () => {
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await mount();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await deliver(meeting, { ...denialReport, fallbackToast: true });
    useNotificationEnvFaultStore.getState().dismissBanner();
    const status = { schemaVersion: 1, checkedAtMs: Date.now(), platform: 'macos',
      permissions: [{ kind: 'notifications', label: 'Notifications', status: 'granted', required: false }],
      summary: { granted: 1, denied: 0, unknown: 0, unsupported: 0, wrongBundleId: 0, needsRestart: 0 },
    };
    let resolve!: (value: typeof status) => void;
    invoke.mockImplementationOnce(() => new Promise<typeof status>(done => { resolve = done; }));
    const older = getOsNotificationPermissionSnapshot();
    await deliver({ ...meeting, id: 'newer' }, { ...denialReport, fallbackToast: true });
    resolve(status);
    expect((await older).permission).toBe('granted');
    expect(useNotificationEnvFaultStore.getState()).toMatchObject({ denied: true, bannerDismissed: true });
  });

  it('flushes an away meeting only once on return', async () => {
    await mount();
    await deliver(meeting, denialReport);
    focusWindow();
    const notice = useMeetingReminderNoticeStore.getState().notice;
    expect(notice?.id).toBe(meeting.id);
    focusWindow();
    expect(useMeetingReminderNoticeStore.getState().notice).toBe(notice);
  });
});
