import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, AUTOMATION_BUNDLE_IDS } from '../../../src/shared/constants/envAssist';

interface ScriptPlan {
  delayMs?: number;
  stdout?: string;
  error?: Error;
  onSettle?: () => void;
}

const osSeam = vi.hoisted(() => ({
  calendar: { status: 3 as number, raw: 3 as number, answer: true as boolean | null },
  calendars: [{ id: 'c-work', title: 'Work', writable: true }],
  automation: {
    'com.apple.mail': 0 as 0 | -1743 | -1744 | -600,
    'com.apple.reminders': 0 as 0 | -1743 | -1744 | -600,
  } as Record<string, 0 | -1743 | -1744 | -600>,
  scripts: {
    Mail: { stdout: 'Work\nPersonal' } as ScriptPlan,
    Reminders: { stdout: 'Work\nHome' } as ScriptPlan,
  } as Record<'Mail' | 'Reminders', ScriptPlan>,
  observedExec: [] as Array<{ app: string; timeout: number | undefined }>,
  passiveCalls: [] as string[],
}));

function execFileStub(
  cmd: string,
  args: string[],
  optionsOrCb: { timeout?: number } | ((err: unknown, res?: { stdout: string; stderr: string }) => void),
  maybeCb?: (err: unknown, res?: { stdout: string; stderr: string }) => void,
) {
  const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!;
  const options = typeof optionsOrCb === 'function' ? {} : optionsOrCb;
  if (cmd !== 'osascript') {
    cb(null, { stdout: '', stderr: '' });
    return {};
  }
  const joined = args.join('\n');
  const app: 'Mail' | 'Reminders' = joined.includes('tell application "Mail"') ? 'Mail' : 'Reminders';
  const timeout = options.timeout;
  osSeam.observedExec.push({ app, timeout });
  const plan = osSeam.scripts[app];
  const delayMs = plan.delayMs ?? 0;

  if (timeout !== undefined && delayMs >= timeout) {
    setTimeout(() => {
      plan.onSettle?.();
      cb(
        Object.assign(new Error(`Command failed: osascript ${args.join(' ')}`), {
          killed: true,
          signal: 'SIGTERM',
        }),
      );
    }, timeout);
    return {};
  }

  const settle = () => {
    plan.onSettle?.();
    if (plan.error) cb(plan.error);
    else cb(null, { stdout: plan.stdout ?? '', stderr: '' });
  };
  if (delayMs > 0) setTimeout(settle, delayMs);
  else settle();
  return {};
}

vi.mock('child_process', async (orig) => ({
  ...(await orig<typeof import('child_process')>()),
  execFile: execFileStub,
}));

vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => ({
    post: async (path: string, body?: Record<string, unknown>) => {
      if (path === '/v1/passive/calendar') {
        osSeam.passiveCalls.push('calendar');
        return osSeam.calendar;
      }
      if (path === '/v1/read/calendars') {
        return { calendars: osSeam.calendars };
      }
      if (path === '/v1/passive/automation') {
        const target = String(body?.targetBundleId ?? '');
        osSeam.passiveCalls.push(`automation:${target}`);
        return { code: osSeam.automation[target] ?? -600 };
      }
      throw new Error(`Unexpected bridge path: ${path}`);
    },
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

import { calendarConnector, resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { mailConnector, resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';

function appleEventsDenied(app: 'Mail' | 'Reminders'): Error {
  const stderr = `0:5: execution error: ${app} got an error: Not authorized to send Apple events to ${app}. (-1743)`;
  return Object.assign(new Error(`Command failed: osascript -e ...\n${stderr}`), { code: 1, stderr });
}

const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  osSeam.calendar = { status: 3, raw: 3, answer: true };
  osSeam.calendars = [{ id: 'c-work', title: 'Work', writable: true }];
  osSeam.automation = {
    [AUTOMATION_BUNDLE_IDS.mail]: 0,
    [AUTOMATION_BUNDLE_IDS.reminders]: 0,
  };
  osSeam.scripts = {
    Mail: { stdout: 'Work\nPersonal' },
    Reminders: { stdout: 'Work\nHome' },
  };
  osSeam.observedExec = [];
  osSeam.passiveCalls = [];
  resetCalendarConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
});

afterEach(() => {
  vi.useRealTimers();
  if (platformDesc) Object.defineProperty(process, 'platform', platformDesc);
  resetCalendarConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
});

describe('native connector passive refresh and Reminders dialog budget', () => {
  it('invalidates stale ready cache on passive revoke (granted -> denied) and reset (granted -> undecided) while preserving a still-granted control', async () => {
    await calendarConnector.execute('probe_access', {});
    await mailConnector.execute('probe_access', {});
    await remindersConnector.execute('probe_access', {});

    expect(await calendarConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(await mailConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(await remindersConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    osSeam.observedExec = [];
    // Same-process revoke on Calendar + Mail; Reminders stays granted as control.
    osSeam.calendar = { status: 2, raw: 2, answer: false };
    osSeam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;

    expect(await calendarConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'unchecked',
      detailCode: 'calendar_denied',
      settingsPane: 'calendars',
    });
    expect(await mailConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });
    expect(await remindersConnector.getStatus()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
    // Passive status refresh never spawns osascript.
    expect(osSeam.observedExec).toEqual([]);

    // Same-process reset on Calendar + Reminders while Mail is re-granted and probed ready as control.
    osSeam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;
    await mailConnector.execute('probe_access', {});
    expect(await mailConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    osSeam.observedExec = [];
    osSeam.calendar = { status: 0, raw: 0, answer: null };
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;

    const resetCal = await calendarConnector.getStatus();
    const resetRem = await remindersConnector.getStatus();
    const controlMail = await mailConnector.getStatus();

    expect(resetCal).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'calendar_undecided' });
    expect(resetCal.settingsPane).toBeUndefined();
    expect(resetRem).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    expect(resetRem.errorCode).toBeUndefined();
    expect(controlMail).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(osSeam.observedExec).toEqual([]);
  });

  it('withholds cached ready while the target app has quit (-600 not_running) after an earlier successful check for Mail and Reminders, keeping a confirmed-grant control and never spawning osascript on refresh', async () => {
    await mailConnector.execute('probe_access', {});
    await remindersConnector.execute('probe_access', {});
    expect(await mailConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(await remindersConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    // Mail's target has quit: the passive bridge can only answer -600, so a revoke or reset while it was closed is
    // invisible. Reminders keeps its grant confirmed by the system (control).
    osSeam.observedExec = [];
    osSeam.passiveCalls = [];
    osSeam.automation[AUTOMATION_BUNDLE_IDS.mail] = -600;
    const quitMail = await mailConnector.getStatus();
    const controlReminders = await remindersConnector.getStatus();

    expect(quitMail).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    expect(quitMail.checkedAt).toBeUndefined();
    expect(quitMail.errorCode).toBeUndefined();
    expect(quitMail.noAccessibleItems).toBeUndefined();
    expect(quitMail.actions).toEqual(['repair_permissions', 'disconnect', 'remove']);
    expect(controlReminders).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(osSeam.passiveCalls).toEqual([
      `automation:${AUTOMATION_BUNDLE_IDS.mail}`,
      `automation:${AUTOMATION_BUNDLE_IDS.reminders}`,
    ]);
    // Passive status refresh never spawns osascript.
    expect(osSeam.observedExec).toEqual([]);

    // On-demand consumers read the same withheld state; Check launches the app and answers the access question for real.
    expect(mailConnector.getCachedStatus!()).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    osSeam.scripts.Mail = {
      stdout: 'Work\nPersonal',
      onSettle: () => {
        osSeam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;
      },
    };
    await mailConnector.execute('probe_access', {});
    expect(await mailConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });

    // Reminders' target has quit; Mail keeps its grant confirmed by the system (control).
    osSeam.observedExec = [];
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600;
    const controlMail = await mailConnector.getStatus();
    const quitReminders = await remindersConnector.getStatus();

    expect(quitReminders).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    expect(quitReminders.checkedAt).toBeUndefined();
    expect(controlMail).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(osSeam.observedExec).toEqual([]);

    // The target runs again and the system confirms the grant: the earlier real check stands again, still with no script.
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;
    expect(await remindersConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(osSeam.observedExec).toEqual([]);
  });

  it('keeps explicit denial and genuine timeout under -600 because a target that is not running carries no evidence against them', async () => {
    // Explicit denial on Mail survives the target quitting.
    osSeam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    expect(await mailConnector.getStatus()).toMatchObject({
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });
    osSeam.automation[AUTOMATION_BUNDLE_IDS.mail] = -600;
    expect(await mailConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });

    // The target quitting at the deadline leaves no evidence of an unanswered dialog, so the ordinary timeout survives.
    vi.useFakeTimers();
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    osSeam.scripts.Reminders = { delayMs: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS + 5_000,
      onSettle: () => { osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600; } };
    const timeoutPromise = remindersConnector.execute('probe_access', {}).then(
      () => null,
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    expect(await timeoutPromise).toMatchObject({ killed: true, signal: 'SIGTERM' });

    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600;
    expect(await remindersConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'timeout',
      errorCode: undefined,
    });

    // A never-checked connector is neither promoted nor touched by -600.
    resetMailConnectorReadiness();
    osSeam.observedExec = [];
    expect(await mailConnector.getStatus()).toMatchObject({ connected: false, readiness: 'unchecked', detailCode: 'unchecked' });
    expect(osSeam.observedExec).toEqual([]);
  });

  it('uses the 90s permission-dialog budget on first undecided Reminders check so delayed -1743 is not_authorized, while preserving genuine timeout', async () => {
    vi.useFakeTimers();

    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    osSeam.scripts.Reminders = {
      delayMs: 20_000,
      error: appleEventsDenied('Reminders'),
      onSettle: () => {
        osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1743;
      },
    };

    const probePromise = remindersConnector.execute('probe_access', {}).then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const err = await probePromise;
    expect(err).toBeInstanceOf(Error);
    expect(osSeam.observedExec).toEqual([{ app: 'Reminders', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }]);

    const deniedStatus = await remindersConnector.getStatus();
    expect(deniedStatus).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'automation_not_authorized',
      errorCode: 'not_authorized',
    });

    // Genuine timeout control: the target is no longer running at the deadline.
    resetRemindersConnectorReadiness();
    osSeam.observedExec = [];
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    osSeam.scripts.Reminders = { delayMs: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS + 5_000,
      onSettle: () => { osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -600; } };

    const timeoutPromise = remindersConnector.execute('probe_access', {}).then(
      () => null,
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
    const timeoutErr = await timeoutPromise;
    expect(timeoutErr).toMatchObject({ killed: true, signal: 'SIGTERM' });
    expect(osSeam.observedExec).toEqual([{ app: 'Reminders', timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }]);

    const timeoutStatus = await remindersConnector.getStatus();
    expect(timeoutStatus).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'timeout',
      errorCode: undefined,
    });

    // When the app is next running and still undecided, passive refresh retains the genuine timeout.
    osSeam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1744;
    expect(await remindersConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'timeout',
      errorCode: undefined,
    });
  });

  it('retains truthful platform_unsupported status on non-darwin platforms without invoking passive probes or osascript', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    osSeam.passiveCalls = [];
    osSeam.observedExec = [];

    expect(await calendarConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'unavailable',
      detailCode: 'platform_unsupported',
    });
    expect(await mailConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'unavailable',
      detailCode: 'platform_unsupported',
    });
    expect(await remindersConnector.getStatus()).toMatchObject({
      connected: false,
      readiness: 'unavailable',
      detailCode: 'platform_unsupported',
    });
    expect(osSeam.passiveCalls).toEqual([]);
    expect(osSeam.observedExec).toEqual([]);
  });
});
