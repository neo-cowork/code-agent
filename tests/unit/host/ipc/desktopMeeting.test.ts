// Evidence class: hermetic-protocol（假原生桥）。验收③④：巡检只走被动探针 + /v1/read/，提醒后点「记这场会」用日程名做标题，绝不自动开录。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEETING_SESSION_LIMITS } from '../../../../src/shared/constants';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';

const h = vi.hoisted(() => ({
  posts: [] as string[],
  status: 3,
  events: [] as Array<{ id: string; title: string; startMs: number }>,
  started: [] as Array<string | undefined>,
  notified: [] as string[],
  capturing: false,
  bridgeAvailable: true,
  calendarReminder: true,
  configThrows: null as Error | null,
  calendarAccessThrows: null as Error | null,
  eventsThrows: null as Error | null,
  notifyThrows: null as Error | null,
  warn: vi.fn(),
  broadcast: vi.fn(),
}));

vi.mock('../../../../src/host/platform', () => ({
  broadcastToRenderer: h.broadcast,
}));

vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(), createLogger: () => ({ warn: h.warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../src/host/permissions/envAssist/probes/passiveProbes', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../../../src/host/permissions/envAssist/probes/passiveProbes')>();
  return {
    ...orig,
    calendarAccess: async (bridge: Parameters<typeof orig.calendarAccess>[0]) => {
      if (h.calendarAccessThrows) throw h.calendarAccessThrows;
      return orig.calendarAccess(bridge);
    },
  };
});
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  resolveShellBridgeClientFromEnv: () => (h.bridgeAvailable ? {
    post: async (path: string) => {
      h.posts.push(path);
      if (path === '/v1/passive/calendar') return { status: h.status };
      if (path === '/v1/read/calendar-events') {
        if (h.eventsThrows) throw h.eventsThrows;
        return { events: h.events };
      }
      throw new Error(`unexpected ${path}`);
    },
  } : null),
}));
vi.mock('../../../../src/host/services/desktop/desktopAudioCapture', () => ({
  getAudioCaptureStatus: (): import('../../../../src/shared/contract/audioCapture').AudioCaptureStatus => ({
    capturing: h.capturing,
    captureMode: 'microphone',
    vadReady: true,
    soxAvailable: true,
    systemAudioAvailable: false,
    asrEngine: 'local',
    powerMode: 'normal',
    totalSegments: 0,
    audioDir: '/tmp/mock-audio',
    queueLength: 0,
  }),
  getSqlitePath: () => '/dev/null',
}));
vi.mock('../../../../src/host/services/desktop/meetingSession', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/desktop/meetingSession')>();
  return {
    ...actual,
    // RC-09: 使用真实 MeetingSession（仅替换 SQLite 持久化层），确保 onStatusChange 真实接线受测
    createSqliteMeetingStore: () => ({
      save: (record: { state: string; title: string }) => {
        if (record.state === 'recording' && !h.started.includes(record.title)) {
          h.started.push(record.title);
        }
      },
      closeInterrupted: () => {},
      lastVoiceEndMs: () => null,
      list: () => [],
    }),
  };
});
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => {
      if (h.configThrows) throw h.configThrows;
      return { meeting: { calendarReminder: h.calendarReminder } };
    },
  }),
}));
vi.mock('../../../../src/host/services/infra/notificationService', () => ({
  notificationService: {
    notifyMeetingStarting: (d: { meetingTitle: string }) => {
      if (h.notifyThrows) return Promise.reject(h.notifyThrows);
      h.notified.push(d.meetingTitle);
    },
  },
}));

import { createMeetingIpc } from '../../../../src/host/ipc/desktopMeeting';

describe('desktopMeeting 会前提醒', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    h.warn.mockClear();
    h.broadcast.mockClear();
    Object.assign(h, {
      posts: [],
      status: 3,
      events: [],
      started: [],
      notified: [],
      capturing: false,
      bridgeAvailable: true,
      calendarReminder: true,
      configThrows: null,
      calendarAccessThrows: null,
      eventsThrows: null,
      notifyThrows: null,
    });
  });
  afterEach(() => { vi.useRealTimers(); Object.defineProperty(process, 'platform', platform); });

  it('快开始的会：系统通知 + 录制条；点「记这场会」用日程名做标题；巡检从不请求授权、从不开录', async () => {
    const startMeetingCapture = vi.fn(async () => {
      h.capturing = true;
      return { success: true };
    });
    const ipc = createMeetingIpc({
      startMeetingCapture,
      stopManualAudio: vi.fn(() => { h.capturing = false; }),
    });
    h.events = [{ id: 'ek-1', title: '产品评审', startMs: Date.now() + 60_000 }];
    await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    expect(h.notified).toEqual(['产品评审']); // 原始标题，文案由通知服务按 ui.language 拼（meetingReminderNotification）
    expect(((await ipc.handlers.getMeetingStatus()).data as { upcoming: { title: string } }).upcoming.title).toBe('产品评审');
    expect(startMeetingCapture).not.toHaveBeenCalled(); // 只提醒，绝不自动开录
    expect(h.posts.every((p) => p === '/v1/passive/calendar' || p === '/v1/read/calendar-events')).toBe(true);
    expect(h.warn).not.toHaveBeenCalled();

    await ipc.handlers.startMeeting({}, undefined);
    expect(h.started).toEqual(['产品评审']);
    expect(((await ipc.handlers.getMeetingStatus()).data as { upcoming: unknown }).upcoming).toBeNull();
  });

  it('不是完全访问：不读日程、不提醒，记录 not_granted（带原始状态）且同因节流', async () => {
    h.status = 4;
    createMeetingIpc({ startMeetingCapture: vi.fn(), stopManualAudio: vi.fn() });
    h.events = [{ id: 'ek-1', title: '周会', startMs: Date.now() + 60_000 }];
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    }
    expect(h.posts).toEqual(Array(5).fill('/v1/passive/calendar'));
    expect(h.notified).toEqual([]);
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledWith('[meeting-reminder] not_granted', { reason: 'not_granted', status: 'write_only' });
  });

  it('无原生桥（darwin）记录一次 no_bridge；非 darwin 保持静默', () => {
    h.bridgeAvailable = false;
    createMeetingIpc({ startMeetingCapture: vi.fn(), stopManualAudio: vi.fn() });
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledWith('[meeting-reminder] no_bridge', { reason: 'no_bridge', platform: 'darwin' });

    h.warn.mockClear();
    h.broadcast.mockClear();
    Object.defineProperty(process, 'platform', { value: 'linux' });
    createMeetingIpc({ startMeetingCapture: vi.fn(), stopManualAudio: vi.fn() });
    expect(h.warn).not.toHaveBeenCalled();
  });

  it('开关关闭保持静默；读取开关抛错记录 enabled_failed 且同因节流', async () => {
    h.calendarReminder = false;
    createMeetingIpc({ startMeetingCapture: vi.fn(), stopManualAudio: vi.fn() });
    await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    expect(h.warn).not.toHaveBeenCalled();

    h.configThrows = new Error('config_store_corrupt');
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    }
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledWith('[meeting-reminder] enabled_failed', { reason: 'enabled_failed', error: 'config_store_corrupt' });
  });

  it('granted 抛错、upcoming 抛错、notify 拒绝各自可区分，且窗口内不同原因立即记录', async () => {
    createMeetingIpc({ startMeetingCapture: vi.fn(), stopManualAudio: vi.fn() });

    h.calendarAccessThrows = new Error('calendar_probe_boom');
    await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    expect(h.warn).toHaveBeenCalledWith('[meeting-reminder] granted_failed', { reason: 'granted_failed', error: 'calendar_probe_boom' });

    h.calendarAccessThrows = null;
    h.eventsThrows = new Error('env_assist_bridge:bridge_http_503');
    await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    expect(h.warn).toHaveBeenCalledWith('[meeting-reminder] upcoming_failed', { reason: 'upcoming_failed', error: 'env_assist_bridge:bridge_http_503' });

    h.eventsThrows = null;
    h.events = [{ id: 'ek-notify-fail', title: '架构评审', startMs: Date.now() + 60_000 }];
    h.notifyThrows = new Error('notification_center_unavailable');
    await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    expect(h.warn).toHaveBeenCalledWith('[meeting-reminder] notify_failed', { reason: 'notify_failed', error: 'notification_center_unavailable' });
    expect(h.warn).toHaveBeenCalledTimes(3);
  });

  it('RC-09 + I1 + I5: 真实 MeetingSession 状态跃迁经 onStatusChange 广播递增版本号、跨实例 epoch 唯一且并发读版本一致', async () => {
    const ipc = createMeetingIpc({
      startMeetingCapture: vi.fn(async () => {
        h.capturing = true;
        return { success: true };
      }),
      stopManualAudio: vi.fn(() => { h.capturing = false; }),
    });
    h.events = [{ id: 'ek-push-1', title: '版本评审', startMs: Date.now() + 60_000 }];
    await vi.advanceTimersByTimeAsync(MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    await Promise.resolve();

    const started = await ipc.handlers.startMeeting({}, undefined);
    await Promise.resolve();
    const paused = await ipc.handlers.pauseMeeting();
    await Promise.resolve();
    // 并发读取与 stopMeeting 竞态：同一 (epoch, version) 不得携带冲突状态
    const [concurrentStatus, stopped] = await Promise.all([
      ipc.handlers.getMeetingStatus(),
      ipc.handlers.stopMeeting(),
    ]);
    await Promise.resolve();

    const pushed = h.broadcast.mock.calls
      .filter(([channel]) => channel === IPC_CHANNELS.MEETING_STATUS_CHANGED)
      .map(([, data]) => data as { epoch?: string; version?: number; upcoming?: { title: string } | null; current?: { state: string } | null; lastEnded?: { endReason: string } | null });

    expect(pushed.length).toBeGreaterThanOrEqual(4);
    expect(pushed[0].upcoming?.title).toBe('版本评审');
    expect(pushed.some((p) => p.current?.state === 'recording')).toBe(true);
    expect(pushed.some((p) => p.current?.state === 'paused')).toBe(true);
    expect(pushed.at(-1)?.current).toBeNull();
    expect(pushed.at(-1)?.lastEnded?.endReason).toBe('manual');

    for (let i = 1; i < pushed.length; i += 1) {
      expect(pushed[i].version!).toBeGreaterThan(pushed[i - 1].version!);
      expect(pushed[i].epoch).toBe(pushed[0].epoch);
    }

    const s1 = started.data as { epoch?: string; version?: number; current?: { state: string } | null };
    const s2 = paused.data as { epoch?: string; version?: number; current?: { state: string } | null };
    const s3 = stopped.data as { epoch?: string; version?: number; current?: { state: string } | null };
    const c1 = concurrentStatus.data as { epoch?: string; version?: number; current?: { state: string } | null };
    expect(s1.epoch).toBe(pushed[0].epoch);
    expect(s2.version!).toBeGreaterThan(s1.version!);
    expect(s3.version!).toBeGreaterThan(s2.version!);
    if (c1.version === s3.version) {
      expect(c1.current).toBeNull();
    }

    // 新建宿主实例产生不同 epoch，允许渲染端重建后重置水位
    const ipc2 = createMeetingIpc({ startMeetingCapture: vi.fn(async () => ({ success: true })), stopManualAudio: vi.fn() });
    const status2 = (await ipc2.handlers.getMeetingStatus()).data as { epoch?: string };
    expect(status2.epoch).toBeTruthy();
    expect(status2.epoch).not.toBe(s1.epoch);
  });

  it('N2: 不经 IPC handler 兜底的外部停录跃迁（onCaptureStoppedExternally）直接触发 MEETING_STATUS_CHANGED 广播', async () => {
    const ipc = createMeetingIpc({
      startMeetingCapture: vi.fn(async () => {
        h.capturing = true;
        return { success: true };
      }),
      stopManualAudio: vi.fn(() => { h.capturing = false; }),
    });
    await ipc.handlers.startMeeting({}, { title: '外部停录验证' });
    await Promise.resolve();
    const beforeCount = h.broadcast.mock.calls.filter(([ch]) => ch === IPC_CHANNELS.MEETING_STATUS_CHANGED).length;

    // 绕过所有 IPC handler，直接触发外部停录
    ipc.onCaptureStoppedExternally();
    await Promise.resolve();

    const pushed = h.broadcast.mock.calls
      .filter(([ch]) => ch === IPC_CHANNELS.MEETING_STATUS_CHANGED)
      .map(([, data]) => data as { version?: number; current?: unknown; lastEnded?: { endReason?: string } | null });

    expect(pushed.length).toBeGreaterThan(beforeCount);
    expect(pushed.at(-1)?.current).toBeNull();
    expect(pushed.at(-1)?.lastEnded?.endReason).toBe('manual');
    expect(pushed.at(-1)?.version ?? 0).toBeGreaterThan(pushed[beforeCount - 1]?.version ?? 0);
  });
});
