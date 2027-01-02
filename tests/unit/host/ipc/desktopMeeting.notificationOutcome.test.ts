// Evidence class: hermetic-protocol + fault-injection. Real notification service with isolated delivery.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MEETING_SESSION_LIMITS as limits } from '../../../../src/shared/constants';
import { createMeetingIpc } from '../../../../src/host/ipc/desktopMeeting';
import { notificationService } from '../../../../src/host/services/infra/notificationService';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';
import * as windowBridge from '../../../../src/host/platform/windowBridge';
import * as quitIntent from '../../../../src/host/services/daemon/quitIntent';
import * as policy from '../../../../src/host/services/infra/notificationPolicy';

const h = vi.hoisted(() => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  broadcast: vi.fn(),
  enabled: true,
  status: 3,
  posts: [] as string[],
  events: [] as Array<{ id: string; title: string; startMs: number; calendarName?: string }>,
}));

vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  broadcastToRenderer: h.broadcast,
}));
vi.mock('../../../../src/host/services/infra/logger', async (original) => ({
  ...await original<object>(), createLogger: () => h.log,
}));
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  resolveShellBridgeClientFromEnv: () => ({
    post: async (path: string) => {
      h.posts.push(path);
      if (path === '/v1/passive/calendar') return { status: h.status };
      if (path === '/v1/read/calendar-events') return { events: h.events };
      throw new Error(path);
    },
  }),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ meeting: { calendarReminder: h.enabled }, ui: { language: 'en' } }),
  }),
}));
vi.mock('../../../../src/host/services/desktop/meetingSession', () => ({
  createSqliteMeetingStore: () => ({}),
  MeetingSession: class {
    status() { return { current: null }; }
  },
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const title = 'Ultraviolet Finch Review';
const id = 'private-event-78423';
const calendarName = 'Vermilion Observatory Calendar';
const poll = limits.CALENDAR_POLL_MS;
const advance = (ms = poll) => vi.advanceTimersByTimeAsync(ms);
const infoFor = (reason: string) => h.log.info.mock.calls.filter(([message]) => message === `[meeting-reminder] ${reason}`);
const logs = () => Object.values(h.log).flatMap(spy => spy.mock.calls);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  notificationService.clearRecentNotifications();
  vi.clearAllMocks();
  h.enabled = true;
  h.status = 3;
  h.posts = [];
  h.events = [{ id, title, calendarName, startMs: Date.now() + poll + 12345 }];
  createMeetingIpc({ startMeetingCapture: vi.fn(), stopManualAudio: vi.fn() });
});

afterEach(() => {
  const output = JSON.stringify(logs());
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', platform);
  expect(output).not.toContain(title);
  expect(output).not.toContain(id);
  expect(output).not.toContain(calendarName);
  for (const event of h.events) expect(output).not.toContain(String(event.startMs));
});

it('①a throttles events_empty independently for one window', async () => {
  h.events = [];
  await advance(5 * poll);
  expect(h.posts).toEqual(Array(5).fill(['/v1/passive/calendar', '/v1/read/calendar-events']).flat());
  expect(infoFor('events_empty')).toHaveLength(1);
  expect(h.log.info).toHaveBeenCalledWith('[meeting-reminder] events_empty', { reason: 'events_empty' });
  h.status = 4;
  await advance();
  expect(h.log.warn).toHaveBeenCalledWith('[meeting-reminder] not_granted', { reason: 'not_granted', status: 'write_only' });
  h.status = 3;
  await advance(limits.CALENDAR_WARN_THROTTLE_MS - 6 * poll);
  expect(infoFor('events_empty')).toHaveLength(1);
  await advance();
  expect(infoFor('events_empty')).toHaveLength(2);
  expect(infoFor('events_empty')[1][1]).toEqual({ reason: 'events_empty' });
});

it('①b throttles notify_blocked_by_policy across distinct events', async () => {
  const decision = vi.spyOn(policy, 'evaluateNotificationPolicy').mockReturnValue({ allowed: false, reason: 'test denial' });
  await advance();
  expect(h.log.warn).toHaveBeenCalledTimes(1);
  expect(h.log.warn).toHaveBeenCalledWith('[meeting-reminder] notify_blocked_by_policy', { reason: 'notify_blocked_by_policy' });
  h.events.push({ id: id + '-second', title, startMs: Date.now() + poll + 23456 });
  await advance();
  expect(decision).toHaveBeenCalledTimes(2);
  expect(decision).toHaveBeenCalledWith('needs_input');
  expect(h.log.warn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(logs())).not.toContain('notify_handed_off');
  expect(notificationService.getRecentNotifications()).toEqual([]);
});

it('①c records a single dry-run handoff with unchanged title under real policy', async () => {
  await advance();
  expect(h.log.info).toHaveBeenCalledWith('[meeting-reminder] notify_handed_off', {
    reason: 'notify_handed_off', outcome: 'delivered',
  });
  expect(notificationService.getRecentNotifications()).toEqual([
    expect.objectContaining({ title: '"Ultraviolet Finch Review" is starting soon', delivery: 'dry_run' }),
  ]);
  await advance();
  expect(infoFor('notify_handed_off')).toHaveLength(1);
  expect(notificationService.getRecentNotifications()).toHaveLength(1);
});

it.each([
  { interactive: true, intent: 'none', warning: null },
  { interactive: false, intent: 'none', warning: 'no-window-not-background' },
  { interactive: false, intent: 'background', warning: 'notify-only-incomplete-payload' },
] as const)('①d protects dispatch logs with interactive=$interactive and intent=$intent', async ({ interactive, intent, warning }) => {
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '0');
  vi.spyOn(windowBridge, 'hasInteractiveUi').mockReturnValue(interactive);
  vi.spyOn(quitIntent, 'getDaemonQuitIntent').mockReturnValue(intent);
  const native = vi.fn();
  notificationService.setNativeNotificationSender(native);
  try {
    await advance();
    expect(native).not.toHaveBeenCalled();
    const notificationCalls = h.broadcast.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.NOTIFICATION_SHOW);
    const meetingStatusCalls = h.broadcast.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.MEETING_STATUS_CHANGED);
    expect(notificationCalls).toHaveLength(1);
    expect(meetingStatusCalls).toHaveLength(1);
    expect(h.broadcast).toHaveBeenCalledTimes(2);
    expect(h.broadcast).toHaveBeenCalledWith(
      IPC_CHANNELS.MEETING_STATUS_CHANGED,
      expect.objectContaining({
        upcoming: expect.objectContaining({ title: 'Ultraviolet Finch Review' }),
        epoch: expect.any(String),
        version: 1,
      }),
    );
    expect(h.broadcast).toHaveBeenCalledWith(IPC_CHANNELS.NOTIFICATION_SHOW, expect.objectContaining({
      title: '"Ultraviolet Finch Review" is starting soon',
      body: 'Want to record it? Open Neo and click "Record this meeting" above the input box. Ask attendees for consent first.',
      urgent: true,
    }));
    const trace = { notificationId: notificationService.getRecentNotifications()[0].id, intent: 'needs_input', type: 'plugin', via: 'immediate' };
    expect(h.log.info).toHaveBeenCalledWith('Notification dispatched to renderer', expect.objectContaining(trace));
    if (warning) {
      expect(h.log.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ ...trace, reason: warning }));
    } else {
      expect(h.log.warn).not.toHaveBeenCalled();
    }
  } finally {
    notificationService.setNativeNotificationSender(null);
  }
});

it('reports not-delivered when system notifications are disabled', async () => {
  notificationService.setEnabled(false);
  try {
    await advance();
    expect(infoFor('notify_handed_off')).toEqual([
      ['[meeting-reminder] notify_handed_off', { reason: 'notify_handed_off', outcome: 'not-delivered' }],
    ]);
    expect(notificationService.getRecentNotifications()).toEqual([]);
  } finally {
    notificationService.setEnabled(true);
  }
});

it('①f keeps the disabled poll silent', async () => {
  h.enabled = false;
  await advance();
  expect(logs()).toEqual([]);
  expect(h.posts).toEqual([]);
  expect(notificationService.getRecentNotifications()).toEqual([]);
});
